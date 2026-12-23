import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import QRCode from 'qrcode';
import { api } from './api.js';
import { shareCodeOf, shareUrlFor, appShareUrlFor, trackEvent } from './v6.js';
import { useGlobalSettings } from './globalConfig.js';

/**
 * Share a channel: native share sheet, WhatsApp / Telegram / X,
 * copy link, and a QR code (qrcode lib, already a dependency).
 * The shared link is the backend OG-preview URL (/api/share/:code),
 * which redirects humans to the app page (/c/:code).
 * Rendered as a bottom-sheet modal so it is never clipped by cards.
 */
const Icon = ({ d, size = 19 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {d.split('|').map((p, i) => <path key={i} d={p} />)}
  </svg>
);
const I = {
  share: 'M12 3v12|M7 8l5-5 5 5|M5 13v8h14v-8',
  x: 'M6 6l12 12|M18 6L6 18',
  copy: 'M9 9h11v11H9z|M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1',
  check: 'M4 12.5l5 5L20 6.5',
  chat: 'M21 12a9 9 0 1 1-4-7.5L21 4l-1 4A8.9 8.9 0 0 1 21 12z',
  send: 'M22 2L11 13|M22 2l-7 20-4-9-9-4z',
  qr: 'M4 4h6v6H4z|M14 4h6v6h-6z|M4 14h6v6H4z|M14 14h3v3h-3z|M20 14h.01|M14 20h.01|M20 20h.01',
};

export default function ShareMenu({ channel, label = 'Share', className = 'btn btn-glass btn-sm', iconOnly = false }) {
  const settings = useGlobalSettings();
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState(() => shareCodeOf(channel));
  const [qr, setQr] = useState('');
  const [copied, setCopied] = useState(false);
  const [note, setNote] = useState('');
  const triedRef = useRef(false);

  useEffect(() => { setCode(shareCodeOf(channel)); triedRef.current = false; }, [channel?.id]); // eslint-disable-line
  const url = shareUrlFor(code);
  const appUrl = appShareUrlFor(code);
  const title = channel?.name ? `${channel.name} on SetupBox` : 'A channel on SetupBox';
  const text = `Watch ${channel?.name || 'this channel'} on SetupBox`;

  /* Some lists (guide/store) may not carry the share code — fetch the
     channel detail once when the sheet opens. */
  useEffect(() => {
    if (!open || code || !channel?.id || triedRef.current) return;
    triedRef.current = true;
    api(`/api/channels/${channel.id}`)
      .then((d) => setCode(shareCodeOf(d.channel || d)))
      .catch(() => {});
  }, [open, code, channel?.id]);

  useEffect(() => {
    if (!open || !url) { setQr(''); return; }
    QRCode.toDataURL(url, { width: 360, margin: 1, color: { dark: '#06222b', light: '#ffffff' } })
      .then(setQr).catch(() => setQr(''));
  }, [open, url]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const openSheet = (e) => {
    e?.stopPropagation();
    e?.preventDefault();
    setCopied(false); setNote('');
    trackEvent('share', { channelId: channel?.id });
    setOpen(true);
  };
  const copy = async (value, message) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true); setNote(message);
    } catch {
      setNote('Copy did not work here — long-press the link to copy it.');
    }
  };
  const nativeShare = async () => {
    try {
      await navigator.share({ title, text, url });
      setOpen(false);
    } catch { /* user cancelled the native sheet */ }
  };

  const targets = url ? [
    ['WhatsApp', I.chat, `https://wa.me/?text=${encodeURIComponent(`${text} ${url}`)}`],
    ['Telegram', I.send, `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`],
    ['X', I.x, `https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`],
  ] : [];

  if (!settings.features.share) return null;
  return (
    <>
      <button type="button" className={className} onClick={openSheet}
        aria-label={`Share ${channel?.name || 'channel'}`} aria-haspopup="dialog">
        <Icon d={I.share} size={iconOnly ? 17 : 15} />{!iconOnly && label}
      </button>
      {open && createPortal(
        <div className="sheet-backdrop share-backdrop" onClick={() => setOpen(false)}>
          <div className="share-sheet" role="dialog" aria-modal="true"
            aria-label={`Share ${channel?.name || 'channel'}`}
            onClick={(e) => e.stopPropagation()}>
            <div className="share-sheet-head">
              <div>
                <h2>Share {channel?.name || 'channel'}</h2>
                <p className="muted small">Anyone with the link can preview the channel and add it to their line-up.</p>
              </div>
              <button type="button" className="icon-btn" aria-label="Close share"
                onClick={() => setOpen(false)}><Icon d={I.x} size={17} /></button>
            </div>
            {!url ? (
              <p className="muted">A share link is not available for this channel yet.
                {code ? '' : ' The owner may need to open it in Studio once to generate its code.'}</p>
            ) : (
              <>
                <div className="share-grid">
                  {typeof navigator !== 'undefined' && navigator.share && (
                    <button type="button" className="share-target" onClick={nativeShare}>
                      <span className="share-target-icon"><Icon d={I.share} /></span>Share…
                    </button>
                  )}
                  {targets.map(([name, icon, href]) => (
                    <a key={name} className="share-target" href={href}
                      target="_blank" rel="noreferrer">
                      <span className="share-target-icon"><Icon d={icon} /></span>{name}
                    </a>
                  ))}
                  <button type="button" className="share-target" onClick={() => copy(url, 'Link copied.')}>
                    <span className="share-target-icon"><Icon d={copied ? I.check : I.copy} /></span>
                    {copied ? 'Copied' : 'Copy link'}
                  </button>
                </div>
                <label className="share-link-field">
                  <span>Share link</span>
                  <span className="share-link-row">
                    <input readOnly value={url} aria-label="Share link"
                      onFocus={(e) => e.target.select()} />
                    <button type="button" className="btn btn-primary btn-sm"
                      onClick={() => copy(url, 'Link copied.')}>Copy</button>
                  </span>
                </label>
                {note && <p className="notice small" role="status">{note}</p>}
                <div className="share-qr-row">
                  {qr
                    ? <img className="share-qr" src={qr} alt={`QR code linking to ${channel?.name || 'this channel'}`} />
                    : <span className="share-qr share-qr--empty"><Icon d={I.qr} size={34} /></span>}
                  <div>
                    <strong>Scan to open</strong>
                    <p className="muted small">
                      Point a phone camera at the code to open the channel page.
                      {code && <> Share code <strong className="code-inline">{code}</strong></>}
                    </p>
                    <button type="button" className="link share-app-link"
                      onClick={() => copy(appUrl, 'App page link copied.')}>
                      Copy app page link (/c/{code})
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
