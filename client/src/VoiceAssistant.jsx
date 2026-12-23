import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { api, getSocket } from './api.js';
import { parseVoiceIntent, fuzzyFind, VOICE_SUGGESTIONS } from './voiceIntent.js';
import { removeProgress, haptic } from './mobilePrefs.js';

/**
 * v7 voice assistant: natural English + Hinglish commands with speech
 * recognition (where supported), typed fallback, suggestion chips,
 * listening animation, transcript and optional spoken replies.
 * Used on the Remote (controls the paired TV), and as a floating
 * assistant on mobile/desktop (personal playback when no TV paired).
 * The TV screen itself stays locked — voice comes from the phone.
 */

const MicIcon = ({ size = 20 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3z" />
    <path d="M5 11a7 7 0 0 0 14 0" /><path d="M12 18v3" /><path d="M9 21h6" />
  </svg>
);

const fmtTime = (iso) => (iso
  ? new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '');

function speak(text) {
  try {
    if (!('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = 'en-GB';
    utter.rate = 1.02;
    window.speechSynthesis.speak(utter);
  } catch { /* spoken replies are best-effort */ }
}

const personalWatch = (navigate, channelId, showId, extra = {}) => {
  try {
    localStorage.setItem('stb_phone_tv', JSON.stringify({ channelId, showId, ...extra }));
  } catch { /* ignore */ }
  navigate('/watch');
};

/**
 * Execute a parsed intent. deps:
 *  channels: EPG channels (with shows/programmes) or plain channels
 *  command(cmd): send a remote command to the paired TV (optional)
 *  hasTv: whether a TV is paired on this device
 *  navigate, setSleep(minutes), toggleGuide(), user
 * Returns a human reply string.
 */
export async function executeVoiceIntent(intent, deps) {
  const {
    channels = [], command, hasTv, navigate, setSleep, toggleGuide, user,
  } = deps;
  const tvCommand = (cmd, okMsg) => {
    if (!command || !hasTv) return null;
    command(cmd);
    return okMsg;
  };
  const allShows = channels.flatMap((c) => (c.shows || []).map((s) => ({ ...s, channel: c })));

  switch (intent.intent) {
    case 'channel_up': return tvCommand({ type: 'channelUp' }, 'Channel up')
      || 'Pair a TV on the Remote page first, then I can change channels.';
    case 'channel_down': return tvCommand({ type: 'channelDown' }, 'Channel down')
      || 'Pair a TV first to change channels.';
    case 'previous_channel': return tvCommand({ type: 'previousChannel' }, 'Back to the previous channel')
      || 'Pair a TV first.';
    case 'next_show': return tvCommand({ type: 'nextShow' }, 'Next show') || 'Pair a TV first.';
    case 'previous_show': return tvCommand({ type: 'previousShow' }, 'Previous show') || 'Pair a TV first.';
    case 'volume_up': return tvCommand({ type: 'volumeUp' }, 'Volume up') || 'Pair a TV first for volume.';
    case 'volume_down': return tvCommand({ type: 'volumeDown' }, 'Volume down') || 'Pair a TV first for volume.';
    case 'mute': return tvCommand({ type: 'mute' }, 'Muted') || 'Pair a TV first.';
    case 'unmute': return tvCommand({ type: 'unmute' }, 'Sound on') || 'Pair a TV first.';
    case 'pause': return tvCommand({ type: 'pause' }, 'Paused') || 'Pair a TV first.';
    case 'play': {
      if (!intent.query) return tvCommand({ type: 'play' }, 'Playing') || 'Pair a TV first, or say a channel name.';
      const chanHit = fuzzyFind(intent.query, channels, (c) => c.name);
      const showHit = fuzzyFind(intent.query, allShows, (s) => s.title);
      if (showHit && (!chanHit || showHit.score > chanHit.score + 0.15)) {
        const show = showHit.item;
        if (hasTv && command) {
          command({ type: 'selectShow', showId: show.id });
          return `Playing ${show.title} on ${show.channel.name}`;
        }
        personalWatch(navigate, show.channel.id, show.id);
        return `Playing ${show.title}`;
      }
      if (chanHit) {
        const channel = chanHit.item;
        if (hasTv && command) {
          command({ type: 'selectChannel', channelId: channel.id });
          return `Changed to ${channel.channelNumber ?? ''} ${channel.name}`.trim();
        }
        const nowShow = channel.schedule?.now?.show || channel.shows?.[0];
        if (nowShow) {
          personalWatch(navigate, channel.id, nowShow.id);
          return `Watching ${channel.name} — ${nowShow.title}`;
        }
        return `${channel.name} has no shows yet.`;
      }
      return `I couldn't find “${intent.query}”. Try “search ${intent.query}”.`;
    }
    case 'play_channel': {
      const channel = channels.find((c) => c.channelNumber === intent.channelNumber);
      if (!channel) return `No channel ${intent.channelNumber} in your line-up.`;
      if (hasTv && command) {
        command({ type: 'selectChannelNumber', channelNumber: intent.channelNumber });
        return `Channel ${intent.channelNumber} — ${channel.name}`;
      }
      const nowShow = channel.schedule?.now?.show || channel.shows?.[0];
      if (nowShow) personalWatch(navigate, channel.id, nowShow.id);
      return `Watching ${intent.channelNumber} ${channel.name}`;
    }
    case 'restart': return tvCommand({ type: 'restartShow' }, 'Watching from the start')
      || 'Pair a TV first, or use catch-up in the guide to watch from the start.';
    case 'quality': return tvCommand(
      { type: 'setQuality', quality: intent.quality },
      `Quality ${intent.quality === 'auto' ? 'Auto' : `${intent.quality}p`} requested`,
    ) || 'Pair a TV first for quality.';
    case 'guide': {
      if (toggleGuide) { toggleGuide(); return 'Guide open on the TV'; }
      navigate('/guide');
      return 'Opening the guide';
    }
    case 'search': {
      navigate(`/guide?q=${encodeURIComponent(intent.query || '')}`);
      return `Searching the guide for ${intent.query}`;
    }
    case 'sleep_timer': {
      if (setSleep) {
        setSleep(intent.minutes);
        return intent.minutes
          ? `Sleep timer set — TV pauses in ${intent.minutes} minutes`
          : 'Sleep timer off';
      }
      if (hasTv && command && intent.minutes) {
        window.setTimeout(() => command({ type: 'pause' }), intent.minutes * 60000);
        return `Sleep timer set for ${intent.minutes} minutes (keep this tab open)`;
      }
      return 'Open the Remote to set a sleep timer.';
    }
    case 'whats_on': {
      const at = intent.at || { kind: 'now' };
      const target = new Date();
      if (at.kind === 'time' || at.kind === 'tonight') {
        target.setHours(at.hour ?? 20, at.minute ?? 0, 0, 0);
        if (target < new Date() && at.kind === 'time') target.setDate(target.getDate() + 1);
      }
      if (at.kind === 'tomorrow') target.setDate(target.getDate() + 1);
      let pool = channels;
      if (intent.query) {
        const hit = fuzzyFind(intent.query, channels, (c) => c.name);
        if (hit) pool = [hit.item];
      }
      const lines = [];
      for (const channel of pool.slice(0, 6)) {
        const programmes = channel.programmes || [];
        const programme = programmes.find((p) => new Date(p.startsAt) <= target
          && new Date(p.endsAt) > target)
          || (at.kind === 'now' ? null : programmes.find((p) => new Date(p.startsAt) > target));
        const title = programme?.show?.title
          || (at.kind === 'now' ? channel.schedule?.now?.show?.title : null);
        if (title) {
          lines.push(`${channel.channelNumber ?? ''} ${channel.name}: ${title}${
            programme ? ` (${fmtTime(programme.startsAt)}–${fmtTime(programme.endsAt)})` : ''}`.trim());
        }
      }
      if (!lines.length) return 'Nothing is scheduled then. Open the guide to browse.';
      const when = at.kind === 'now' ? 'On now' : `On at ${fmtTime(target.toISOString())}`;
      return `${when} — ${lines.slice(0, 4).join(' · ')}`;
    }
    case 'catch_up': {
      if (!user) return 'Login first to use catch-up.';
      // Search today backwards through the 7-day catch-up window.
      for (let offset = 0; offset >= -7; offset -= 1) {
        // eslint-disable-next-line no-await-in-loop
        const data = await api(`/api/epg?dayOffset=${offset}`).catch(() => null);
        if (!data) break;
        const candidates = (data.channels || []).flatMap((c) => (c.programmes || [])
          .filter((p) => p.catchUpAvailable && p.status === 'past')
          .map((p) => ({ ...p, channel: c })));
        const hit = intent.query
          ? fuzzyFind(intent.query, candidates, (p) => p.show?.title || '')
          : (candidates.length ? { item: candidates[candidates.length - 1] } : null);
        if (hit) {
          const programme = hit.item;
          removeProgress(programme.showId);
          personalWatch(navigate, programme.channel.id, programme.showId, {
            catchUp: true, startsAt: programme.startsAt,
          });
          return `Catch-up: ${programme.show.title} from ${fmtTime(programme.startsAt)} on ${programme.channel.name}`;
        }
        if (!intent.query) break;
      }
      return intent.query
        ? `No catch-up found for “${intent.query}” in the last 7 days.`
        : 'Nothing to catch up on yet — past programmes appear in the guide.';
    }
    case 'remind': {
      if (!user) return 'Login first to set reminders.';
      if (!intent.query) return 'Remind you for what? Say “remind me for the news”.';
      const hit = fuzzyFind(intent.query, allShows, (s) => s.title)
        || (() => {
          const chanHit = fuzzyFind(intent.query, channels, (c) => c.name);
          const show = chanHit?.item?.schedule?.next?.show || chanHit?.item?.shows?.[0];
          return show ? { item: { ...show, channel: chanHit.item } } : null;
        })();
      if (!hit) return `I couldn't find “${intent.query}” to remind you about.`;
      await api('/api/reminders', {
        method: 'POST', body: { showId: hit.item.id, minutesBefore: 15 },
      });
      return `Reminder set: ${hit.item.title}, 15 minutes before it starts.`;
    }
    case 'help':
      return 'Try: “what’s on at 8”, “play music”, “channel 102”, “awaaz kam karo”, “catch up”, “remind me for news”, or “sleep timer 30 minutes”.';
    default:
      return `Sorry, I didn't understand “${intent.raw}”. Try “what's on now” or “play <channel>”.`;
  }
}

export function VoiceAssistantPanel({ deps, compact = false, autoFocus = false }) {
  const [listening, setListening] = useState(false);
  const [typed, setTyped] = useState('');
  const [heard, setHeard] = useState('');
  const [reply, setReply] = useState('');
  const [busy, setBusy] = useState(false);
  const [speakOn, setSpeakOn] = useState(() => {
    try { return localStorage.getItem('stb_voice_speak') === '1'; } catch { return false; }
  });
  const recRef = useRef(null);

  const run = useCallback(async (raw) => {
    const text = String(raw || '').trim();
    if (!text) return;
    setHeard(text);
    setBusy(true);
    try {
      const intent = parseVoiceIntent(text);
      const answer = await executeVoiceIntent(intent, deps);
      setReply(answer);
      if (speakOn) speak(answer);
    } catch (err) {
      setReply(err.message || 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  }, [deps, speakOn]);

  const startListening = () => {
    const Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Rec) {
      setReply('Voice input is not supported in this browser (Safari support is limited) — type a command below instead.');
      return;
    }
    const rec = new Rec();
    recRef.current = rec;
    rec.lang = 'en-IN'; // understands English + Hinglish phrases better
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    setListening(true);
    setReply('Listening…');
    haptic(16);
    rec.onresult = (e) => {
      const result = e.results[e.results.length - 1];
      const transcript = result[0].transcript;
      setHeard(transcript);
      if (result.isFinal) {
        setListening(false);
        run(transcript);
      }
    };
    rec.onerror = (e) => {
      setListening(false);
      if (e.error !== 'aborted') setReply(`Voice error: ${e.error}. You can type a command below.`);
    };
    rec.onend = () => setListening(false);
    try { rec.start(); } catch { setListening(false); }
  };
  const stopListening = () => {
    try { recRef.current?.stop(); } catch { /* ignore */ }
    setListening(false);
  };
  useEffect(() => () => {
    try { recRef.current?.abort(); } catch { /* ignore */ }
    try { window.speechSynthesis?.cancel(); } catch { /* ignore */ }
  }, []);

  return (
    <div className={`voice-assistant ${compact ? 'voice-assistant--compact' : ''}`}>
      <div className="voice-assistant-head">
        <button type="button"
          className={`voice-orb ${listening ? 'listening' : ''}`}
          aria-label={listening ? 'Stop listening' : 'Voice command'}
          aria-pressed={listening}
          onClick={listening ? stopListening : startListening}>
          <MicIcon size={22} />
          {listening && <span className="voice-wave" aria-hidden="true"><i /><i /><i /><i /></span>}
        </button>
        <div className="voice-assistant-text">
          <strong>{listening ? 'Listening…' : 'Voice assistant'}</strong>
          <small>English + Hinglish — “awaaz kam karo”, “what's on at 8”</small>
        </div>
        <label className="voice-speak-toggle">
          <input type="checkbox" checked={speakOn} onChange={(e) => {
            setSpeakOn(e.target.checked);
            try { localStorage.setItem('stb_voice_speak', e.target.checked ? '1' : '0'); } catch { /* ignore */ }
          }} />
          <span>Speak replies</span>
        </label>
      </div>
      <form className="voice-form" onSubmit={(e) => {
        e.preventDefault();
        if (typed.trim()) { run(typed); setTyped(''); }
      }}>
        <input aria-label="Type a voice command" autoFocus={autoFocus}
          placeholder="Try: what's on tonight · play music · catch up"
          value={typed} onChange={(e) => setTyped(e.target.value)} />
        <button className="btn btn-glass btn-sm" disabled={busy}>{busy ? '…' : 'Go'}</button>
      </form>
      <div className="voice-chips" aria-label="Suggested commands">
        {VOICE_SUGGESTIONS.slice(0, compact ? 4 : 6).map((s) => (
          <button key={s} type="button" onClick={() => run(s)}>{s}</button>
        ))}
      </div>
      {(heard || reply) && (
        <div className="voice-transcript" role="status" aria-live="polite">
          {heard && <p className="voice-heard">You: “{heard}”</p>}
          {reply && <p className="voice-reply">{reply}</p>}
        </div>
      )}
    </div>
  );
}

/** Floating assistant for mobile + desktop (hidden on TV/admin). */
export function VoiceAssistantFab({ user }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const [channels, setChannels] = useState([]);
  const tvId = (() => {
    try { return localStorage.getItem('stb_remote_tv') || ''; } catch { return ''; }
  })();

  useEffect(() => { setOpen(false); }, [pathname]);
  useEffect(() => {
    if (open && user && !channels.length) {
      api('/api/epg').then((d) => setChannels(d.channels || [])).catch(() => {});
    }
  }, [open, user, channels.length]);

  if (!user || pathname === '/tv' || pathname === '/watch' || pathname === '/admin'
    || pathname === '/remote') return null;

  const command = (cmd) => {
    if (tvId) getSocket().emit('remote:command', { tvId, command: cmd });
  };
  const deps = {
    channels, command, hasTv: !!tvId, navigate, user,
    setSleep: null, toggleGuide: null,
  };
  return (
    <>
      <button type="button" className="voice-fab" aria-label="Open voice assistant"
        aria-expanded={open} onClick={() => { setOpen(!open); haptic(12); }}>
        <MicIcon size={22} />
      </button>
      {open && (
        <div className="voice-sheet" role="dialog" aria-label="Voice assistant">
          <button type="button" className="voice-sheet-close" aria-label="Close voice assistant"
            onClick={() => setOpen(false)}>×</button>
          <VoiceAssistantPanel deps={deps} autoFocus />
          {!tvId && <p className="muted small">No TV paired on this device — I'll play here instead. Pair one on the Remote page to control the TV by voice.</p>}
        </div>
      )}
    </>
  );
}
