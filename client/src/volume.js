/**
 * v10 exact volume — client mirror of server/src/v10.js maths.
 * Volume is always an integer 0..100, steps are exactly 5, mute
 * remembers the level and volume-up unmutes. Keep in sync with server.
 */
export const VOLUME_STEP = 5;
export const normalizeVolume = (v, fallback = 50) => {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(100, Math.max(0, n));
};
export function normalizeVolumeState(state = {}) {
  const volume = normalizeVolume(state.volume, 50);
  const prev = state.prevVolume == null ? null : normalizeVolume(state.prevVolume, null);
  return {
    volume,
    muted: !!state.muted || volume === 0,
    prevVolume: prev && prev > 0 ? prev : (volume > 0 ? volume : 50),
  };
}
export function applyVolumeCommand(current = {}, cmd = {}) {
  const cur = normalizeVolumeState(current);
  switch (cmd.type) {
    case 'volume': {
      const volume = normalizeVolume(cmd.volume, cur.volume);
      return { volume, muted: volume === 0, prevVolume: volume > 0 ? volume : cur.prevVolume };
    }
    case 'volumeUp': {
      const base = cur.muted ? cur.prevVolume : cur.volume;
      const volume = Math.min(100, base + VOLUME_STEP);
      return { volume, muted: false, prevVolume: volume };
    }
    case 'volumeDown': {
      const base = cur.muted ? cur.prevVolume : cur.volume;
      const volume = Math.max(0, base - VOLUME_STEP);
      return { volume, muted: volume === 0, prevVolume: volume > 0 ? volume : base };
    }
    case 'mute':
      return { volume: cur.volume, muted: true, prevVolume: cur.volume > 0 ? cur.volume : cur.prevVolume };
    case 'unmute': {
      const volume = cur.volume > 0 ? cur.volume : cur.prevVolume;
      return { volume, muted: false, prevVolume: volume };
    }
    case 'toggleMute':
      return applyVolumeCommand(cur, { type: cur.muted ? 'unmute' : 'mute' });
    default:
      return cur;
  }
}
export const volumeLabel = (state) => {
  const s = normalizeVolumeState(state || {});
  return s.muted ? 'Muted' : `${s.volume}%`;
};
