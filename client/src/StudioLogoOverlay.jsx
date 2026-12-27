import { useEffect, useState } from 'react';
import { api } from './api.js';
import LogoOverlay, { defaultLogoOverlay, overlayKindOf } from './LogoOverlay.jsx';
import { useGlobalSettings } from './globalConfig.js';
import { compressImageFile } from './upload.js';

/**
 * Studio → "Logo on video": per-channel TV bug/watermark settings.
 * Image (PNG/JPG/WebP/SVG), animated GIF, or a short 5–10s muted
 * MP4/WebM loop — by URL or upload — with corner, size, opacity,
 * margin, animation and a live preview over a sample frame.
 */
const MAX_IMAGE = 2 * 1024 * 1024;
const MAX_VIDEO = 5 * 1024 * 1024;

export default function StudioLogoOverlay({ channel, onChanged }) {
  const global = useGlobalSettings();
  const globalMode = global.features.logoOverlay;
  const [form, setForm] = useState(() => ({
    ...defaultLogoOverlay(), ...(channel.logoOverlay || {}),
  }));
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');
  const [fileInfo, setFileInfo] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setForm({ ...defaultLogoOverlay(), ...(channel.logoOverlay || {}) });
    setNotice(''); setError(null); setFileInfo('');
  }, [channel.id]); // eslint-disable-line

  const set = (patch) => { setForm((f) => ({ ...f, ...patch })); setNotice(''); };
  const mediaUrl = form.mediaUrl || channel.logoUrl || '';
  const mediaType = form.mediaUrl ? (form.mediaType || overlayKindOf(mediaUrl)) : overlayKindOf(mediaUrl);

  const onFile = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const kind = file.type === 'image/gif' ? 'gif'
      : file.type.startsWith('video/') ? 'video' : 'image';
    const max = kind === 'video' ? MAX_VIDEO : MAX_IMAGE;
    if (file.size > max) {
      setError(new Error(
        `That ${kind} is ${(file.size / 1048576).toFixed(1)}MB — max ${max / 1048576}MB for a logo overlay.`));
      e.target.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      if (kind === 'video') {
        // Check the length before accepting: advise 5–10s, cap 15s.
        const probe = document.createElement('video');
        probe.preload = 'metadata';
        probe.onloadedmetadata = () => {
          const dur = probe.duration || 0;
          if (dur > 15) {
            setError(new Error(`That logo video is ${Math.round(dur)}s — keep it 5–10 seconds (max 15s).`));
            return;
          }
          setError(null);
          setFileInfo(`${file.name} · ${(file.size / 1024).toFixed(0)}KB · ${dur.toFixed(1)}s${dur < 5 || dur > 10 ? ' (5–10s works best)' : ''}`);
          set({ mediaUrl: url, mediaType: 'video', durationSec: Math.round(dur * 10) / 10 });
        };
        probe.onerror = () => setError(new Error('That video could not be read — try MP4 or WebM.'));
        probe.src = url;
      } else if (kind === 'image') {
        // v10.2 quota-saver: compress still logos before saving.
        compressImageFile(file, { maxDim: 800, targetKb: 300 })
          .then(({ url: small, bytes, compressed }) => {
            setError(null);
            setFileInfo(`${file.name} · ${Math.round(bytes / 1024)}KB${compressed ? ' (compressed)' : ''}`);
            set({ mediaUrl: small, mediaType: kind, durationSec: null });
          })
          .catch(() => {
            setError(null);
            setFileInfo(`${file.name} · ${(file.size / 1024).toFixed(0)}KB`);
            set({ mediaUrl: url, mediaType: kind, durationSec: null });
          });
      } else {
        setError(null);
        setFileInfo(`${file.name} · ${(file.size / 1024).toFixed(0)}KB`);
        set({ mediaUrl: url, mediaType: kind, durationSec: null });
      }
    };
    reader.readAsDataURL(file);
  };

  const save = async (ev) => {
    ev.preventDefault();
    setBusy(true); setError(null); setNotice('');
    try {
      const d = await api(`/api/channels/${channel.id}`, {
        method: 'PATCH', body: { logoOverlay: form },
      });
      if (d.channel?.logoOverlay) setForm({ ...defaultLogoOverlay(), ...d.channel.logoOverlay });
      setNotice(form.enabled
        ? 'Logo on video saved — it now shows on every video of this channel.'
        : 'Logo on video saved (off).');
      onChanged?.();
    } catch (err) { setError(err); } finally { setBusy(false); }
  };

  const range = (label, key, min, max, step, fmt) => (
    <label className="range-row">{label}
      <output>{fmt(form[key])}</output>
      <input type="range" min={min} max={max} step={step} value={form[key]}
        aria-label={label}
        onChange={(e) => set({ [key]: Number(e.target.value) })} />
    </label>
  );

  return (
    <form className="form inset" onSubmit={save}>
      <h3>Logo on video</h3>
      <p className="muted small">
        Show this channel's logo on every video, like a TV channel bug —
        on the TV, phone live, catch-up and mini-player. Use a PNG/JPG/WebP/SVG,
        an animated GIF, or a short 5–10 second muted MP4/WebM loop.
      </p>
      {globalMode === 'force-off' && (
        <p className="notice banner" role="status">
          The admin has turned logo overlays off for everyone — this will not show until they allow it again.
        </p>
      )}
      {globalMode === 'force-on' && (
        <p className="notice banner" role="status">
          The admin has forced logo overlays on for every channel.
        </p>
      )}
      {error && <p className="error banner" role="alert">{error.message || String(error)}</p>}
      {notice && <p className="notice banner" role="status">{notice}</p>}

      <label className="toggle-row">
        <input type="checkbox" checked={!!form.enabled}
          onChange={(e) => set({ enabled: e.target.checked })} />
        <span>Show logo on every video
          <small>Off by default. Viewers cannot move or remove it.</small>
        </span>
      </label>

      <div className="overlay-preview" aria-label="Logo overlay preview">
        <LogoOverlay
          channel={{ ...channel, logoOverlay: form }}
          settings={{ ...form, mediaUrl, mediaType }}
          forceVisible
        />
        <span className="overlay-preview-label">{channel.name} · preview</span>
      </div>

      <label>Logo image / GIF / video URL
        <input placeholder="Leave blank to use the channel logo"
          inputMode="url"
          value={form.mediaUrl?.startsWith('data:') ? '' : form.mediaUrl || ''}
          onChange={(e) => {
            const v = e.target.value;
            set({ mediaUrl: v, mediaType: overlayKindOf(v) || 'image', durationSec: null });
            setFileInfo('');
          }} />
      </label>
      <div className="overlay-media-row">
        {mediaUrl && (mediaType === 'video'
          ? <video className="overlay-media-thumb" src={mediaUrl} muted loop autoPlay playsInline />
          : <img className="overlay-media-thumb" src={mediaUrl} alt="" />)}
        <label style={{ flex: 1 }}>…or upload from this device
          <small className="muted"> Image/GIF max 2MB · video max 5MB, 5–10s</small>
          <input type="file"
            accept="image/png,image/jpeg,image/webp,image/svg+xml,image/gif,video/mp4,video/webm"
            onChange={onFile} />
        </label>
      </div>
      {fileInfo && <small className="muted">{fileInfo}</small>}
      {form.mediaUrl && (
        <button type="button" className="link"
          onClick={() => { set({ mediaUrl: '', mediaType: 'image', durationSec: null }); setFileInfo(''); }}>
          Use channel logo instead
        </button>
      )}

      <div className="form-grid">
        <label>Position
          <select value={form.position} onChange={(e) => set({ position: e.target.value })}>
            <option value="top-right">Top right</option>
            <option value="top-left">Top left</option>
            <option value="bottom-right">Bottom right</option>
            <option value="bottom-left">Bottom left</option>
          </select>
        </label>
        <label>Animation
          <select value={form.animation} onChange={(e) => set({ animation: e.target.value })}>
            <option value="always">Always on</option>
            <option value="periodic">Show now and then (TV style)</option>
            <option value="fade">Soft fade in / out</option>
          </select>
        </label>
      </div>
      {range('Size', 'sizePct', 4, 40, 1, (v) => `${v}%`)}
      {range('Opacity', 'opacity', 0.1, 1, 0.05, (v) => `${Math.round(v * 100)}%`)}
      {range('Margin from edge', 'marginPx', 0, 120, 2, (v) => `${v}px`)}
      {form.animation === 'periodic' && (
        <div className="form-grid">
          <label>Show for (seconds)
            <input type="number" min="2" max="120" value={form.showSec}
              onChange={(e) => set({ showSec: Number(e.target.value) })} />
          </label>
          <label>Every (seconds)
            <input type="number" min="10" max="3600" value={form.intervalSec}
              onChange={(e) => set({ intervalSec: Number(e.target.value) })} />
          </label>
        </div>
      )}
      <label className="toggle-row">
        <input type="checkbox" checked={!!form.pill}
          onChange={(e) => set({ pill: e.target.checked })} />
        <span>Background pill
          <small>Soft dark backing so the logo stays readable on bright scenes.</small>
        </span>
      </label>
      <button className="btn btn-primary" disabled={busy}>
        {busy ? 'Saving…' : 'Save logo on video'}
      </button>
    </form>
  );
}
