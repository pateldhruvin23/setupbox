import { useEffect, useState } from 'react';
import { confirmDialog, promptDialog } from './confirmDialog.jsx';
import { api } from './api.js';

/** v11.2 Studio tools: duplicate preview (never auto-delete) +
 * collage logo from auto-sync source avatars / uploads / URLs.
 * Collage is drawn on canvas (PNG) so it works as channel + overlay
 * logo everywhere; initials tile fallback if an avatar blocks CORS. */
async function loadImg(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}
export async function makeCollage(items, name) {
  const list = items.slice(0, 6);
  const n = Math.max(1, list.length);
  const cols = n <= 2 ? n : n <= 4 ? 2 : 3;
  const rows = Math.ceil(n / cols);
  const S = 720; const cw = S / cols; const ch = S / rows;
  const canvas = document.createElement('canvas');
  canvas.width = S; canvas.height = S;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#07332f'; ctx.fillRect(0, 0, S, S);
  for (let i = 0; i < list.length; i += 1) {
    const x = (i % cols) * cw; const y = Math.floor(i / cols) * ch;
    const img = list[i].src ? await loadImg(list[i].src) : null; // eslint-disable-line no-await-in-loop
    if (img) {
      const scale = Math.max(cw / img.width, ch / img.height);
      const w = img.width * scale; const h = img.height * scale;
      ctx.save(); ctx.beginPath(); ctx.rect(x, y, cw, ch); ctx.clip();
      ctx.drawImage(img, x + (cw - w) / 2, y + (ch - h) / 2, w, h); ctx.restore();
    } else {
      ctx.fillStyle = ['#0e7490', '#6d28d9', '#b45309', '#047857', '#be185d', '#1d4ed8'][i % 6];
      ctx.fillRect(x, y, cw, ch);
      ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.font = `700 ${Math.round(ch * 0.34)}px Arial`;
      ctx.fillText(String(list[i].label || name || 'T').slice(0, 2).toUpperCase(), x + cw / 2, y + ch / 2);
    }
    ctx.strokeStyle = 'rgba(255,255,255,.85)'; ctx.lineWidth = 6;
    ctx.strokeRect(x + 3, y + 3, cw - 6, ch - 6);
  }
  return canvas.toDataURL('image/png');
}

export default function StudioToolsV112({ channel, onChanged }) {
  const [dup, setDup] = useState(null);
  const [sources, setSources] = useState([]);
  const [urls, setUrls] = useState('');
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => {
    let live = true;
    api(`/api/channels/${channel.id}/youtube-follows`)
      .then((d) => { if (live) setSources(d.follows || []); })
      .catch(() => {});
    return () => { live = false; };
  }, [channel.id]);
  const run = async (key, fn) => {
    setBusy(key); setErr(''); setMsg('');
    try { await fn(); } catch (e) { setErr(e.message || 'Failed'); } finally { setBusy(''); }
  };
  const checkDup = () => run('dup', async () => {
    setDup(await api(`/api/channels/${channel.id}/duplicates`));
  });
  const removeDup = async () => {
    if (!await confirmDialog(`Remove ${dup.duplicateCount} duplicate show(s)? First copy of each stays.`)) return;
    run('remove', async () => {
      const d = await api(`/api/channels/${channel.id}/duplicates/remove`,
        { method: 'POST', body: { confirm: true } });
      setMsg(`Removed ${d.removed} duplicate(s).`);
      setDup(null); onChanged?.();
    });
  };
  const collage = (items) => run('collage', async () => {
    if (!items.length) throw new Error('Add auto-sync sources or paste avatar URLs first.');
    const dataUrl = await makeCollage(items, channel.name);
    await api(`/api/channels/${channel.id}/collage-logo`,
      { method: 'POST', body: { dataUrl, avatarUrls: items.map((i) => i.src).filter(Boolean) } });
    setMsg('Collage logo set as channel logo + small top-right overlay (6%).');
    onChanged?.();
  });
  const onFiles = async (e) => {
    const files = [...(e.target.files || [])].slice(0, 6);
    e.target.value = '';
    const items = await Promise.all(files.map((f) => new Promise((resolve) => {
      const r = new FileReader();
      r.onload = () => resolve({ src: r.result, label: f.name });
      r.onerror = () => resolve({ src: '', label: f.name });
      r.readAsDataURL(f);
    })));
    if (items.length) collage(items);
  };
  return (
    <section className="v112-tools" aria-label="Channel tools">
      <h3>Channel tools</h3>
      <div className="v112-grid">
        <div className="v112-card">
          <h4>Duplicate shows</h4>
          <p className="muted small">Preview first — nothing is deleted without your confirm.</p>
          <button type="button" className="btn btn-glass" disabled={busy === 'dup'} onClick={checkDup}>
            {busy === 'dup' ? 'Checking…' : 'Check duplicates'}
          </button>
          {dup && (
            <div className="v112-dup" role="status">
              <p><b>{dup.duplicateCount}</b> duplicate(s) in {dup.totalShows} shows.</p>
              <ul>
                {dup.groups.slice(0, 12).map((g) => (
                  <li key={g.key}>Keep “{g.keep.title}” · remove {g.remove.length} copy/copies</li>
                ))}
              </ul>
              {dup.duplicateCount > 0 && (
                <button type="button" className="btn btn-danger-ghost" disabled={busy === 'remove'} onClick={removeDup}>
                  Remove duplicates (confirm)
                </button>
              )}
            </div>
          )}
        </div>
        <div className="v112-card">
          <h4>Collage logo</h4>
          <p className="muted small">
            Mix source creator logos into one channel logo. Sets channel logo
            + video overlay (small, top-right, 6%).
          </p>
          <p className="muted small">
            Auto-sync sources: <b>{sources.length}</b>
            {sources.length ? ` — ${sources.map((s) => s.youtubeTitle || s.youtube_title).filter(Boolean).join(', ')}` : ' (add sources in Auto-sync below)'}
          </p>
          <button type="button" className="btn btn-glass" disabled={busy === 'collage' || !sources.length}
            onClick={() => collage(sources.map((s) => ({
              src: s.youtubeThumbnail || s.youtube_thumbnail || '',
              label: s.youtubeTitle || s.youtube_title,
            })))}>
            Make collage from sync sources
          </button>
          <label className="v112-file">…or upload up to 6 logo images
            <input type="file" accept="image/*" multiple onChange={onFiles} />
          </label>
          <label>…or paste avatar URLs (one per line)
            <textarea rows={3} value={urls} onChange={(e) => setUrls(e.target.value)}
              placeholder="https://yt3.ggpht.com/…" />
          </label>
          <button type="button" className="btn btn-glass" disabled={busy === 'collage' || !urls.trim()}
            onClick={() => collage(urls.split(/\s+/).filter(Boolean).map((src) => ({ src, label: channel.name })))}>
            Make collage from URLs
          </button>
        </div>
      </div>
      {msg && <p className="notice" role="status">{msg}</p>}
      {err && <p className="error" role="alert">{err}</p>}
    </section>
  );
}
