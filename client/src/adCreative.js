/* v11.4.9 ad creative classification — pure helpers, unit-tested.
   Root cause of "YouTube ad link does not play": a pasted YouTube
   watch/share URL was stored as mediaType image/video and rendered
   as <img>/<video src="youtube.com/watch…">, which can never play.
   A YouTube link is its own creative type and must be embedded. */

export function youtubeVideoId(url) {
  const u = String(url || '').trim();
  if (!u) return '';
  const m = u.match(
    /(?:youtube\.com\/(?:watch\?(?:[^#]*&)?v=|embed\/|shorts\/|live\/|v\/)|youtu\.be\/|youtube-nocookie\.com\/embed\/)([A-Za-z0-9_-]{6,20})/i,
  );
  return m ? m[1] : '';
}

export function classifyAdMedia(url, declaredType) {
  const u = String(url || '').trim();
  const yt = youtubeVideoId(u);
  if (yt) return { mediaType: 'youtube', youtubeVideoId: yt };
  if (u.startsWith('data:video') || /\.(mp4|webm|mov|m4v|m3u8)(\?|#|$)/i.test(u)) {
    return { mediaType: 'video', youtubeVideoId: '' };
  }
  if (u.startsWith('data:image') || /\.(png|jpe?g|webp|gif|avif|svg)(\?|#|$)/i.test(u)) {
    return { mediaType: 'image', youtubeVideoId: '' };
  }
  if (declaredType === 'youtube') return { mediaType: 'image', youtubeVideoId: '' };
  return { mediaType: ['image', 'video'].includes(declaredType) ? declaredType : 'image', youtubeVideoId: '' };
}

export function youtubeEmbedUrl(id, origin) {
  const p = new URLSearchParams({
    autoplay: '1', mute: '1', controls: '0', rel: '0', playsinline: '1',
    enablejsapi: '1', modestbranding: '1', iv_load_policy: '3',
  });
  if (origin) p.set('origin', origin);
  return `https://www.youtube-nocookie.com/embed/${id}?${p.toString()}`;
}

/** How long an ad runs: bumper 6s; real media length when known
 *  (capped 60s skippable); image default 15s, image+audio follows
 *  the audio (capped 30s); unknown video/YouTube default 30s. */
export function adDurationSec({ format, mediaType, mediaDurationSec, audioDurationSec, hasAudio } = {}) {
  if (format === 'bumper') return 6;
  const media = Number(mediaDurationSec) || 0;
  if (mediaType === 'image') {
    const audio = Number(audioDurationSec) || 0;
    if (hasAudio && audio > 0) return Math.min(30, Math.max(5, Math.ceil(audio)));
    return 15;
  }
  if (media > 0) return Math.min(60, Math.max(5, Math.ceil(media)));
  return 30;
}

export function adSkipState({ format, elapsedSec = 0, skipAfterSec = 5 } = {}) {
  if (format === 'bumper') return { canSkip: false, skipInSec: null };
  const left = Math.max(0, Math.ceil(skipAfterSec - elapsedSec));
  return { canSkip: elapsedSec >= skipAfterSec, skipInSec: left };
}
