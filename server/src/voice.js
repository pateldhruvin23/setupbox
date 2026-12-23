'use strict';
/**
 * v7 — voice assistant intent parser (pure, unit-tested).
 * Understands natural English + common Hinglish phrases and returns a
 * structured intent; the UI layer executes it (remote command, guide
 * navigation, reminder, catch-up, spoken reply). Fuzzy name matching
 * for channels/shows lives here too so phone/desktop/remote agree.
 */

const normalizeText = (raw) => String(raw || '')
  .toLowerCase()
  .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[.!?,;:'"“”‘’]+/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

const NUMBER_WORDS = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15,
  twenty: 20, thirty: 30, forty: 40, fortyfive: 45, fifty: 50, sixty: 60,
  ek: 1, do: 2, teen: 3, char: 4, paanch: 5, chhe: 6, saat: 7,
  aath: 8, nau: 9, das: 10, pandrah: 15, bees: 20, tees: 30,
};

function parseClock(text) {
  // "at 8", "at 8:30", "at 8 pm", "8 baje", "tonight", "now"
  if (/\b(now|abhi|is waqt)\b/.test(text)) return { kind: 'now' };
  if (/\b(tonight|aaj raat|raat ko)\b/.test(text)) return { kind: 'tonight', hour: 20, minute: 0 };
  if (/\b(tomorrow|kal)\b/.test(text)) return { kind: 'tomorrow' };
  const m = text.match(/\b(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm|baje)?\b/);
  if (m && (text.includes('at ') || m[3] || text.includes(':'))) {
    let hour = Number(m[1]);
    const minute = Number(m[2] || 0);
    if (m[3] === 'pm' && hour < 12) hour += 12;
    if (m[3] === 'am' && hour === 12) hour = 0;
    if (hour >= 0 && hour <= 23 && minute <= 59) return { kind: 'time', hour, minute };
  }
  const word = text.match(/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s*(baje|o clock|oclock)?\b/);
  if (word && (text.includes('at ') || word[2])) {
    return { kind: 'time', hour: NUMBER_WORDS[word[1]], minute: 0 };
  }
  return null;
}

const cleanQuery = (q) => normalizeText(q)
  .replace(/^(the|a|an|please|plz|kripya)\s+/, '')
  .replace(/\s+(please|plz|channel|show|programme|program)$/, '')
  .trim();

/**
 * parseVoiceIntent(raw) -> { intent, query?, channelNumber?, quality?,
 *   minutes?, at?, raw, text }
 * Intents: play_channel, play_show, whats_on, channel_up, channel_down,
 * previous_channel, next_show, previous_show, volume_up, volume_down,
 * mute, unmute, pause, play, restart, guide, search, catch_up, remind,
 * sleep_timer, quality, help, unknown.
 */
function parseVoiceIntent(raw) {
  const text = normalizeText(raw);
  const base = { raw: String(raw || ''), text };
  if (!text) return { ...base, intent: 'unknown' };

  // Sleep timer first ("sleep timer 30 minutes", "30 minute me band karo")
  const sleep = text.match(/sleep(?:\s*timer)?\s*(?:for\s*)?(\d{1,3}|one|two|three|five|ten|fifteen|twenty|thirty|forty|sixty|das|pandrah|bees|tees)?\s*(min|minute|minutes)?/)
    || text.match(/(\d{1,3})\s*(?:min|minute|minutes)\s*(?:me|mein|baad)?\s*(?:band|off|sleep)/);
  if (/sleep/.test(text) || sleep?.[0]?.includes('band')) {
    const n = sleep?.[1] ? (NUMBER_WORDS[sleep[1]] || Number(sleep[1])) : 30;
    if (/sleep|band|off/.test(text)) {
      return { ...base, intent: 'sleep_timer', minutes: Math.max(1, Math.min(240, n || 30)) };
    }
  }
  if (/\b(sleep timer off|cancel sleep|sleep band karo)\b/.test(text)) {
    return { ...base, intent: 'sleep_timer', minutes: 0 };
  }

  // What's on queries
  if (/(what'?s on|what is on|kya chal raha|kya aa raha|abhi kya|whats playing|what is playing|tonight|aaj raat)/.test(text)
    || /^what.*\b(at|tonight|now)\b/.test(text)) {
    const at = parseClock(text) || { kind: 'now' };
    const q = cleanQuery(text
      .replace(/what s on|whats on|what is on|what s playing|whats playing|what is playing|kya chal raha hai|kya aa raha hai|abhi kya chal raha hai/g, '')
      .replace(/\b(now|tonight|today|at|am|pm|baje|par|pe|on)\b/g, '')
      .replace(/\d{1,2}(:\d{2})?/g, ''));
    return { ...base, intent: 'whats_on', at, query: q || null };
  }

  // Catch-up
  const catchUp = text.match(/(?:catch ?up|missed|reh gaya|chhoot gaya|dobara dikhao|phir se dikhao)(?:\s+(?:on|with|the))?\s*(.*)$/);
  if (catchUp && /catch|missed|reh gaya|chhoot|dobara|phir se/.test(text)) {
    return { ...base, intent: 'catch_up', query: cleanQuery(catchUp[1]) || null };
  }

  // Remind
  const remind = text.match(/(?:remind me(?:\s+for|\s+about)?|reminder(?:\s+for)?|yaad dilana|yaad dila do)\s*(.*)$/);
  if (remind && /remind|yaad dila/.test(text)) {
    return { ...base, intent: 'remind', query: cleanQuery(remind[1]) || null };
  }

  // Search
  const search = text.match(/^(?:search(?:\s+for)?|find|dhundho|khojo)\s+(.+)$/);
  if (search) return { ...base, intent: 'search', query: cleanQuery(search[1]) };

  // Guide
  if (/\b(guide|programme guide|program guide|epg|schedule dikhao|guide kholo|guide dikhao)\b/.test(text)
    && !/what/.test(text)) {
    return { ...base, intent: 'guide' };
  }

  // Quality
  const quality = text.match(/quality\s*(auto|360|480|720|1080)\s*p?/)
    || text.match(/^(360|480|720|1080)\s*p$/);
  if (quality) return { ...base, intent: 'quality', quality: quality[1] };

  // Volume / mute (EN + Hinglish)
  if (/(volume up|louder|awaaz badhao|awaz badhao|awaaz tez|sound badhao|volume badhao)/.test(text)) {
    return { ...base, intent: 'volume_up' };
  }
  if (/(volume down|quieter|softer|awaaz kam|awaz kam|awaaz dheere|sound kam|volume kam|awaaz ghatao)/.test(text)) {
    return { ...base, intent: 'volume_down' };
  }
  if (/\b(unmute|awaaz chalu|sound on)\b/.test(text)) return { ...base, intent: 'unmute' };
  if (/\b(mute|awaaz band|sound band|chup karo)\b/.test(text)) return { ...base, intent: 'mute' };

  // Channel navigation
  if (/(channel up|next channel|agla channel|channel badlo|channel change karo)/.test(text)) {
    return { ...base, intent: 'channel_up' };
  }
  if (/(channel down|pichla channel|peeche wala channel)/.test(text)) {
    return { ...base, intent: 'channel_down' };
  }
  if (/^(back|previous|go back|wapas|peeche)$/.test(text)
    || /(previous channel|last channel|wapas jao)/.test(text)) {
    return { ...base, intent: 'previous_channel' };
  }
  if (/(next show|agla show|next programme|next program)/.test(text)) {
    return { ...base, intent: 'next_show' };
  }
  if (/(previous show|last show|pichla show)/.test(text)) {
    return { ...base, intent: 'previous_show' };
  }

  // Restart / from start
  if (/(restart|watch from (the )?start|from the beginning|start (it )?again|replay|shuru se|dobara chalao|phir se chalao)/.test(text)) {
    return { ...base, intent: 'restart' };
  }

  // Pause / play (bare)
  if (/^(pause|stop|roko|rok do|band karo)$/.test(text) || /\bpause\b/.test(text)) {
    return { ...base, intent: 'pause' };
  }
  if (/^(play|resume|start|chalao|chalu karo)$/.test(text)) {
    return { ...base, intent: 'play' };
  }

  // Channel by number
  const num = text.match(/(?:channel|ch|number)\s*(\d{1,4})/) || text.match(/^(\d{1,4})$/);
  if (num) return { ...base, intent: 'play_channel', channelNumber: Number(num[1]) };

  if (/\b(help|madad|kya kar sakte)\b/.test(text)) return { ...base, intent: 'help' };

  // Play / watch / switch to <name>
  const playMatch = text.match(/^(?:please\s+)?(?:play|watch|put on|switch to|change to|go to|open|chalao|dikhao|lagao)\s+(.+)$/);
  if (playMatch) {
    const q = cleanQuery(playMatch[1].replace(/\s+(chalao|dikhao|lagao)$/, ''));
    if (q) return { ...base, intent: 'play', query: q };
  }
  const hinglishPlay = text.match(/^(.+?)\s+(chalao|dikhao|lagao|chalu karo)$/);
  if (hinglishPlay) {
    const q = cleanQuery(hinglishPlay[1]);
    if (q) return { ...base, intent: 'play', query: q };
  }

  // Bare name: treat as a play request if it looks like a title.
  if (text.split(' ').length <= 6) return { ...base, intent: 'play', query: cleanQuery(text) };
  return { ...base, intent: 'unknown' };
}

/* ---------------- fuzzy matching ---------------- */
const tokens = (s) => normalizeText(s).split(' ').filter((t) => t.length > 1);
function similarity(a, b) {
  const A = new Set(tokens(a));
  const B = new Set(tokens(b));
  if (!A.size || !B.size) return 0;
  let hit = 0;
  for (const t of A) {
    if (B.has(t)) hit += 1;
    else if ([...B].some((x) => x.startsWith(t) || t.startsWith(x))) hit += 0.7;
  }
  return hit / Math.max(A.size, B.size);
}
/**
 * Best match for query among items (nameOf extracts display name).
 * Returns { item, score } or null below the confidence floor.
 */
function fuzzyFind(query, items, nameOf = (x) => x?.name || x?.title || '') {
  const q = normalizeText(query);
  if (!q || !items?.length) return null;
  let best = null;
  for (const item of items) {
    const name = normalizeText(nameOf(item));
    if (!name) continue;
    let score = 0;
    if (name === q) score = 1;
    else if (name.startsWith(q) || q.startsWith(name)) score = 0.9;
    else if (name.includes(q) || q.includes(name)) score = 0.8;
    else score = similarity(q, name);
    if (!best || score > best.score) best = { item, score };
  }
  return best && best.score >= 0.34 ? best : null;
}

const VOICE_SUGGESTIONS = [
  "What's on now?",
  "What's on at 8?",
  'Play channel 102',
  'Next channel',
  'Awaaz kam karo',
  'Catch up',
  'Remind me for the news',
  'Sleep timer 30 minutes',
  'Open guide',
];

module.exports = { parseVoiceIntent, fuzzyFind, normalizeText, parseClock, VOICE_SUGGESTIONS };
