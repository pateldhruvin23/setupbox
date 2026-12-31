import { useEffect, useState } from 'react';
import { api, getSocket } from './api.js';

/**
 * v8.1 global user-side settings (Admin → Global settings).
 * Fetched from the public config endpoint and kept live over the
 * socket (`config:settings` / `config:flags`), so an admin change
 * reaches every open screen without a reload or redeploy.
 *
 * Precedence: admin FORCE > user preference > admin DEFAULT.
 */
export const DEFAULT_SETTINGS = {
  site: { name: 'Telnexa', logoUrl: '', supportEmail: '', footerText: '' },
  features: {
    registrations: true, store: true, autoSync: true, voice: true,
    catchup: true, push: true, guestMode: true, maintenance: false,
    share: true, logoOverlay: 'on',
  },
  defaults: {
    themeMode: 'dark', accent: 'violet', captions: false,
    quality: 'auto', dataSaver: false, notifications: true,
    guideDensity: 'comfortable',
  },
  limits: {
    maxChannelsPerUser: 0, maxShowsPerChannel: 0,
    maxAutoSyncFollows: 0, uploadSizeKb: 500,
  },
  home: {
    featuredRow: true, banners: true,
    continueWatching: true, recommendations: true, offers: true,
  },
  staff: { clockInRequired: true, faceClockRequired: true, faceThreshold: 0.5 },
  premium: {
    enabled: true, priceLabel: '£4.99/month', planDays: 30,
    limitMultiplier: 5, premiumOnlyChannels: true,
  },
  maintenanceMessage: 'Telnexa is being looked after right now. Please try again soon.',
  ai: {
    enabled: true, channelGenerator: true, autoFill: true,
    recommendations: true, smartSearch: true, writer: true,
    insights: true, helpAssistant: true, cleanup: true,
    whatToWatch: true, subtitles: true, channelHealth: true,
    bestTime: true, titleFixer: true, linkChecker: true,
    playlistChannels: true, staffScheduler: true,
  },
  uploader: { approvalRequired: false },
  v111: { commandPalette:true,myList:true,onboarding:true,offlineBanner:true,jumpBackIn:true,installPrompt:true },
  ui: { design: 'glass' },
  v109: { cricket:true,takeover:true,trailerMaker:true,ads:true,catchupPreviews:true,backgroundPlay:true,liveInfoBox:true,premiumAdFree:true,adApprovalRequired:false,adPer1000Gbp:5,adPerDayGbp:10,adFrequencyCapPerHour:3,adSkipAfterSec:5 },
};

let cache = null;
const listeners = new Set();
let started = false;

function publish(config) {
  if (!config) return;
  cache = {
    ...config,
    settings: {
      ...DEFAULT_SETTINGS,
      ...(config.settings || {}),
      site: { ...DEFAULT_SETTINGS.site, ...(config.settings?.site || {}),
        name: config.settings?.site?.name === 'SetupBox' ? 'Telnexa' : (config.settings?.site?.name || DEFAULT_SETTINGS.site.name) },
      features: { ...DEFAULT_SETTINGS.features, ...(config.settings?.features || {}) },
      defaults: { ...DEFAULT_SETTINGS.defaults, ...(config.settings?.defaults || {}) },
      limits: { ...DEFAULT_SETTINGS.limits, ...(config.settings?.limits || {}) },
      home: { ...DEFAULT_SETTINGS.home, ...(config.settings?.home || {}) },
      staff: { ...DEFAULT_SETTINGS.staff, ...(config.settings?.staff || {}) },
      premium: { ...DEFAULT_SETTINGS.premium, ...(config.settings?.premium || {}) },
      ai: { ...DEFAULT_SETTINGS.ai, ...(config.settings?.ai || {}) },
      uploader: { ...DEFAULT_SETTINGS.uploader, ...(config.settings?.uploader || {}) },
      v109: { ...DEFAULT_SETTINGS.v109, ...(config.settings?.v109 || {}) },
      v111: { ...DEFAULT_SETTINGS.v111, ...(config.settings?.v111 || {}) },
      ui: { ...DEFAULT_SETTINGS.ui, ...(config.settings?.ui || {}) },
    },
  };
  // v11.4.7 design rollback: glass (new) | classic (previous look).
  try {
    const design = cache.settings.ui?.design === 'classic' ? 'classic' : 'glass';
    document.documentElement.dataset.design = design;
    localStorage.setItem('telnexa_design', design);
  } catch { /* non-browser */ }
  for (const fn of listeners) fn(cache);
}

export function loadGlobalConfig() {
  return api('/api/public/config', { token: '' })
    .then((d) => { publish(d); return cache; })
    .catch(() => cache);
}

function start() {
  if (started) return;
  started = true;
  loadGlobalConfig();
  try {
    const socket = getSocket();
    socket.on('config:settings', loadGlobalConfig);
    socket.on('config:flags', loadGlobalConfig);
    socket.on('config:banners', loadGlobalConfig);
    socket.on('premium:updated', loadGlobalConfig);
  } catch { /* socket optional */ }
}

/** Whole public config: { settings, flags, banners, maintenance, … } */
export function useGlobalConfig() {
  const [config, setConfig] = useState(cache);
  useEffect(() => {
    start();
    listeners.add(setConfig);
    if (cache) setConfig(cache);
    return () => listeners.delete(setConfig);
  }, []);
  return config;
}

export function useGlobalSettings() {
  const config = useGlobalConfig();
  return config?.settings || DEFAULT_SETTINGS;
}

/** admin force > user pref > admin default */
export function resolvePreference({ forced, userValue, adminDefault }) {
  if (forced !== undefined && forced !== null) return forced;
  if (userValue !== undefined && userValue !== null) return userValue;
  return adminDefault;
}
