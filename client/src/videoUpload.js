/* v11.4.9 device video upload client: chunked, resumable, pause/cancel.
 * Parts go browser -> R2 directly via presigned URLs (16MB parts).
 * Completed parts persist in localStorage keyed by file fingerprint so
 * a phone network drop / page reload resumes instead of restarting. */
import { api } from './api.js';

export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024 * 1024;
export const fingerprint = (file) => `${file.name}:${file.size}:${file.lastModified}`;
export function planParts(size, partSize) {
  const count = Math.ceil(size / partSize);
  return Array.from({ length: count }, (_, i) => ({
    partNumber: i + 1, start: i * partSize, end: Math.min(size, (i + 1) * partSize) }));
}
export const missingParts = (parts, done) => {
  const d = new Set((done || []).map((p) => Number(p.partNumber ?? p)));
  return parts.filter((p) => !d.has(p.partNumber));
};
export const fmtSize = (b) => (b >= 1073741824 ? `${(b / 1073741824).toFixed(2)}GB`
  : b >= 1048576 ? `${(b / 1048576).toFixed(1)}MB` : `${Math.ceil(b / 1024)}KB`);

const loadState = (fp) => { try { return JSON.parse(localStorage.getItem(`telnexa_upload_${fp}`) || 'null'); } catch { return null; } };
const saveState = (fp, s) => { try { localStorage.setItem(`telnexa_upload_${fp}`, JSON.stringify(s)); } catch { /* full */ } };
const clearState = (fp) => { try { localStorage.removeItem(`telnexa_upload_${fp}`); } catch { /* */ } };

export function createUploader(file, { channelId, title, onProgress } = {}) {
  let paused = false; let cancelled = false; let session = null;
  const fp = fingerprint(file);
  const controller = {
    pause() { paused = true; },
    resume() { paused = false; },
    cancel: async () => {
      cancelled = true;
      if (session?.sessionId) await api(`/api/studio/video-upload/${session.sessionId}/abort`, { method: 'POST', body: {} }).catch(() => {});
      clearState(fp);
    },
    get paused() { return paused; },
    async start() {
      if (file.size > MAX_UPLOAD_BYTES) throw new Error(`File too large — max 50GB per upload (this is ${fmtSize(file.size)}).`);
      const saved = loadState(fp);
      if (saved?.sessionId && saved.size === file.size) session = saved;
      else {
        session = await api('/api/studio/video-upload/init', { method: 'POST',
          body: { fileName: file.name, size: file.size, contentType: file.type, channelId, title } });
        session = { ...session, size: file.size, done: [] };
        saveState(fp, session);
      }
      const parts = planParts(file.size, session.partSize);
      const done = session.done || [];
      let sent = done.reduce((a, p) => a + (parts[p.partNumber - 1] ? parts[p.partNumber - 1].end - parts[p.partNumber - 1].start : 0), 0);
      onProgress?.({ sent, total: file.size, pct: Math.round(sent / file.size * 100), doneParts: done.length, totalParts: parts.length });
      for (const part of missingParts(parts, done)) {
        while (paused && !cancelled) await new Promise((r) => setTimeout(r, 400)); // eslint-disable-line
        if (cancelled) throw new Error('Upload cancelled');
        let etag = null; let lastErr = null;
        for (let attempt = 0; attempt < 4 && !etag; attempt += 1) {
          try {
            const { url } = await api(`/api/studio/video-upload/${session.sessionId}/part-url`,
              { method: 'POST', body: { partNumber: part.partNumber } });
            const res = await fetch(url, { method: 'PUT', body: file.slice(part.start, part.end) });
            if (!res.ok) throw new Error(`Storage part upload failed (HTTP ${res.status})`);
            etag = (res.headers.get('etag') || '').replace(/"/g, '');
            if (!etag) throw new Error('Storage did not return an ETag — check R2 CORS exposes ETag.');
          } catch (e) { lastErr = e; await new Promise((r) => setTimeout(r, 1000 * (attempt + 1))); }
        }
        if (!etag) throw lastErr || new Error('Part upload failed — resume to continue where it stopped.');
        done.push({ partNumber: part.partNumber, etag });
        session.done = done; saveState(fp, session);
        sent += part.end - part.start;
        onProgress?.({ sent, total: file.size, pct: Math.round(sent / file.size * 100), doneParts: done.length, totalParts: parts.length });
      }
      const result = await api(`/api/studio/video-upload/${session.sessionId}/complete`,
        { method: 'POST', body: { parts: done } });
      clearState(fp);
      return result; // {publicUrl, sourceType, sizeLabel}
    },
  };
  return controller;
}
