import { useEffect, useRef, useState } from 'react';
import { useGlobalSettings } from './globalConfig.js';

/**
 * v8.1 channel logo overlay — the TV "bug" / watermark shown on every
 * video of a channel (TV, mobile live, catch-up, mini-player).
 * Media can be PNG/JPG/WebP/SVG, an animated GIF, or a short muted
 * MP4/WebM loop (5–10s advised). Pointer-events are off so it never
 * blocks taps; it sits above the video and below the controls.
 *
 * Visibility precedence: admin global force-off > force-on >
 * channel Studio toggle. Media falls back to the channel logo.
 */
export const defaultLogoOverlay = () => ({
  enabled: false, mediaUrl: '', mediaType: 'image',
  position: 'top-right', sizePct: 12, opacity: 0.9, marginPx: 24,
  animation: 'always', showSec: 8, intervalSec: 60, pill: false,
  durationSec: null,
});

export const overlayKindOf = (url) => {
  const v = String(url || '').trim();
  if (!v) return null;
  const data = /^data:([\w.+-]+\/[\w.+-]+);base64,/i.exec(v);
  if (data) {
    const mime = data[1].toLowerCase();
    if (mime === 'image/gif') return 'gif';
    if (mime.startsWith('video/')) return 'video';
    return 'image';
  }
  const path = v.split(/[?#]/)[0].toLowerCase();
  if (path.endsWith('.gif')) return 'gif';
  if (/\.(mp4|webm|m4v)$/.test(path)) return 'video';
  return 'image';
};

export function resolveOverlay(channel, globalMode = 'on') {
  const raw = channel?.logoOverlay || channel?.logo_overlay || {};
  const settings = { ...defaultLogoOverlay(), ...(typeof raw === 'object' ? raw : {}) };
  const mediaUrl = settings.mediaUrl || channel?.logoUrl || channel?.logo_url || '';
  const mediaType = settings.mediaUrl
    ? (settings.mediaType || overlayKindOf(mediaUrl) || 'image')
    : (overlayKindOf(mediaUrl) || 'image');
  let visible = !!settings.enabled;
  if (globalMode === 'force-off') visible = false;
  if (globalMode === 'force-on') visible = true;
  if (!mediaUrl) visible = false;
  return { ...settings, mediaUrl, mediaType, visible };
}

export default function LogoOverlay({ channel, settings: settingsProp, forceVisible = false, small = false }) {
  const global = useGlobalSettings();
  const resolved = settingsProp
    ? { ...defaultLogoOverlay(), ...settingsProp, visible: forceVisible || !!settingsProp.enabled }
    : resolveOverlay(channel, global.features.logoOverlay);
  const { mediaUrl, mediaType, position, sizePct, opacity, marginPx, animation, pill } = resolved;
  const [periodicOn, setPeriodicOn] = useState(true);
  const videoRef = useRef(null);

  /* Periodic mode: show for showSec every intervalSec, like TV bugs. */
  useEffect(() => {
    if (animation !== 'periodic' || !resolved.visible) return undefined;
    let showTimer; let hideTimer; let cancelled = false;
    const cycle = () => {
      if (cancelled) return;
      setPeriodicOn(true);
      hideTimer = setTimeout(() => {
        if (cancelled) return;
        setPeriodicOn(false);
        showTimer = setTimeout(cycle,
          Math.max(1, (resolved.intervalSec || 60) - (resolved.showSec || 8)) * 1000);
      }, (resolved.showSec || 8) * 1000);
    };
    cycle();
    return () => { cancelled = true; clearTimeout(showTimer); clearTimeout(hideTimer); };
  }, [animation, resolved.visible, resolved.showSec, resolved.intervalSec]);

  /* Video logo: muted loop, paused while the tab is hidden. */
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return undefined;
    const sync = () => {
      if (document.hidden) el.pause?.();
      else el.play?.().catch(() => {});
    };
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => document.removeEventListener('visibilitychange', sync);
  }, [mediaUrl, mediaType, periodicOn]);

  if (!resolved.visible || !mediaUrl) return null;
  const shown = animation !== 'periodic' || periodicOn;
  const margin = small ? Math.min(marginPx, 10) : marginPx;
  const style = {
    width: `${sizePct}%`,
    maxWidth: small ? 64 : 260,
    opacity: shown ? opacity : 0,
    ...(position.includes('top')
      ? { top: `calc(${margin}px + env(safe-area-inset-top, 0px))` }
      : { bottom: `calc(${margin}px + env(safe-area-inset-bottom, 0px))` }),
    ...(position.includes('left')
      ? { left: `calc(${margin}px + env(safe-area-inset-left, 0px))` }
      : { right: `calc(${margin}px + env(safe-area-inset-right, 0px))` }),
  };
  return (
    <span
      className={`logo-overlay logo-overlay--${position} ${pill ? 'logo-overlay--pill' : ''} ${animation === 'fade' ? 'logo-overlay--fade' : ''}`}
      style={style} aria-hidden="true"
    >
      {mediaType === 'video'
        ? (
          <video ref={videoRef} src={mediaUrl} muted loop autoPlay playsInline
            disablePictureInPicture aria-hidden="true" />
        )
        : <img src={mediaUrl} alt="" draggable={false} />}
    </span>
  );
}
