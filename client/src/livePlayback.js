/**
 * v7.1 — live vs catch-up playback rules for the mobile player.
 *
 * LIVE mode behaves like a real TV: you join the channel at the
 * broadcast position (server-authoritative schedule), you cannot
 * seek, change speed or restart, and playback is kept synced to
 * the live edge. CATCH-UP mode is personal on-demand viewing with
 * a working seek slider.
 *
 * Pure functions so the rules are unit-testable.
 */

export const MODE_LIVE = 'live';
export const MODE_CATCHUP = 'catchup';

/** Saved phone-TV state -> playback mode. Live is the default. */
export function modeFromSaved(saved) {
  if (!saved) return MODE_LIVE;
  if (saved.mode === MODE_CATCHUP || saved.catchUp) return MODE_CATCHUP;
  return MODE_LIVE;
}

export const isLiveMode = (mode) => mode !== MODE_CATCHUP;
/** Seeking (slider, double-tap, gestures, speed) is catch-up only. */
export const canSeek = (mode) => mode === MODE_CATCHUP;

/**
 * The programme currently broadcasting on a channel, from EPG data.
 * Prefers the annotated programmes list, falls back to schedule.now.
 */
export function liveProgrammeOf(channel) {
  if (!channel) return null;
  const fromList = (channel.programmes || []).find((p) => p.status === 'live');
  if (fromList) return fromList;
  const now = channel.schedule?.now;
  if (now?.startsAt && now?.endsAt) {
    return {
      id: now.programmeId || null,
      showId: now.show?.id || null,
      show: now.show || null,
      startsAt: now.startsAt,
      endsAt: now.endsAt,
      status: 'live',
    };
  }
  return null;
}

/**
 * Seconds into the programme at the live edge, using server time.
 * `serverNowMs` should already include any client/server clock skew.
 */
export function liveOffsetSec(programme, serverNowMs) {
  if (!programme?.startsAt) return 0;
  const start = new Date(programme.startsAt).getTime();
  const end = programme.endsAt ? new Date(programme.endsAt).getTime() : null;
  if (Number.isNaN(start)) return 0;
  let offset = Math.floor((serverNowMs - start) / 1000);
  if (offset < 0) offset = 0;
  if (end && !Number.isNaN(end)) {
    const total = Math.floor((end - start) / 1000);
    if (total > 0) offset = Math.min(offset, total);
  }
  return offset;
}

export function programmeDurationSec(programme) {
  if (!programme?.startsAt || !programme?.endsAt) return 0;
  const total = Math.floor(
    (new Date(programme.endsAt).getTime() - new Date(programme.startsAt).getTime()) / 1000,
  );
  return total > 0 ? total : 0;
}

/** Has the live programme ended (time to roll to the next one)? */
export function liveProgrammeEnded(programme, serverNowMs) {
  if (!programme?.endsAt) return false;
  return serverNowMs >= new Date(programme.endsAt).getTime();
}

/**
 * Drift correction decision. In live mode while playing, if the
 * player's position is more than `thresholdSec` away from the live
 * edge, seek back to the edge. Never corrects in catch-up, while
 * paused (resume re-syncs instead), or for embed sources we cannot
 * control.
 */
export function driftAction({
  mode, playing, actualPos, expectedPos, thresholdSec = 4, controllable = true,
}) {
  if (!isLiveMode(mode) || !playing || !controllable) return { type: 'none' };
  if (!Number.isFinite(actualPos) || !Number.isFinite(expectedPos)) return { type: 'none' };
  if (Math.abs(actualPos - expectedPos) <= thresholdSec) return { type: 'none' };
  return { type: 'seek', to: Math.max(0, Math.floor(expectedPos)) };
}

/**
 * Where a show should start when loaded in the mobile player.
 * Live: the broadcast offset (only if this show is the one on air).
 * Catch-up: the saved resume position, else 0.
 */
export function startPositionSec({ mode, programme, showId, resumePos = 0, serverNowMs }) {
  if (isLiveMode(mode)) {
    if (programme && showId && programme.showId === showId) {
      return liveOffsetSec(programme, serverNowMs);
    }
    return 0;
  }
  return Math.max(0, Math.floor(resumePos || 0));
}

/* ------------------------------------------------------------------ */
/* v8.0.2 — ONE live broadcast clock for TV, phone, mini and remote.  */
/* The server nowPlaying payload carries `live` (mode + programme +   */
/* offset) derived from the identical guide schedule the EPG serves,  */
/* plus `serverNow` for clock-skew correction. Every screen joins     */
/* through these helpers so they cannot diverge or restart from 0.    */
/* ------------------------------------------------------------------ */

/** Client->server clock skew (ms) from a payload's serverNow. */
export function serverSkewMs(serverNowIso, clientNowMs = Date.now()) {
  const t = serverNowIso ? new Date(serverNowIso).getTime() : NaN;
  return Number.isFinite(t) ? t - clientNowMs : 0;
}

/**
 * Normalised broadcast programme from a nowPlaying payload (TV /
 * remote) — or from an EPG channel. Returns null when nothing is
 * broadcasting. Shape matches liveProgrammeOf's programme.
 */
export function broadcastProgrammeOf(payload) {
  if (!payload) return null;
  const prog = payload.live?.programme;
  if (prog?.startsAt) {
    return {
      id: prog.programmeId || null,
      showId: prog.showId || null,
      startsAt: prog.startsAt,
      endsAt: prog.endsAt || null,
      status: payload.live.mode === 'ondemand' ? 'ondemand' : 'live',
      source: prog.source || payload.live.mode || 'live',
    };
  }
  return liveProgrammeOf(payload.channel || payload);
}

export const broadcastModeOf = (payload) => (
  payload?.live?.mode === 'ondemand' ? MODE_CATCHUP : MODE_LIVE
);

/**
 * Where the TV (or any live screen) must start `showId`: the live
 * broadcast offset when that show is on air, the on-demand elapsed
 * offset for an explicit pick, else 0. Never a restart of a live
 * programme just because the screen was (re)opened.
 */
export function broadcastStartSec({ payload, showId, serverNowMs }) {
  const prog = broadcastProgrammeOf(payload);
  if (!prog || !showId || prog.showId !== showId) return 0;
  return liveOffsetSec(prog, serverNowMs);
}

/**
 * Expected player position for drift correction. If the video itself
 * is shorter than its guide slot, the broadcast position wraps inside
 * the video instead of seeking past the end and looping glitches.
 */
export function expectedLivePosSec({ programme, serverNowMs, videoDurationSec = 0 }) {
  const offset = liveOffsetSec(programme, serverNowMs);
  const dur = Math.floor(Number(videoDurationSec) || 0);
  if (dur > 0 && offset >= dur) return offset % dur;
  return offset;
}
