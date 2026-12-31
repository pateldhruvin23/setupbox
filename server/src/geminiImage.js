'use strict';
/**
 * v11.4.7 — Gemini handles ALL media/image generation for Telnexa
 * (channel logos, banners, offer/poster images). Text/other AI stays
 * on Groq + built-in (see v105.callAiBrain provider order).
 *
 * Honest free-tier reality (checked 2026-12-31): Gemini image-output
 * models are NOT on the Gemini API free tier — image generation needs
 * a paid-tier key (cheapest lane ~US$0.02–0.04/image). A free AI Studio
 * key still works for text. So: when GEMINI_API_KEY is set AND the
 * project can call the image model, we generate; on no key / quota /
 * any failure we fall back to the existing SVG/collage generators and
 * the logo flow never breaks. See GEMINI-SETUP.md.
 */
const crypto = require('crypto');

const DEFAULT_GEMINI_IMAGE_MODEL = 'gemini-3.1-flash-lite-image';
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const cache = new Map(); // promptHash -> { dataUrl, at }
let windowStart = 0;
let windowCount = 0;

const imageModel = (env = process.env) => env.GEMINI_IMAGE_MODEL || DEFAULT_GEMINI_IMAGE_MODEL;
const geminiImageConfigured = (env = process.env) => !!env.GEMINI_API_KEY;

function mediaAiStatus(env = process.env) {
  return {
    media: {
      provider: 'gemini', label: 'Gemini (image/media)',
      model: imageModel(env), configured: geminiImageConfigured(env),
      note: geminiImageConfigured(env)
        ? 'Gemini key set — image generation routes to Gemini, SVG/collage fallback on failure.'
        : 'Gemini key set karo (GEMINI_API_KEY on Lightsail) — until then logos/banners use built-in SVG/collage.',
    },
    text: {
      provider: env.GROQ_API_KEY ? 'groq' : 'builtin',
      label: env.GROQ_API_KEY ? 'Groq + built-in (text/other AI)' : 'Built-in (text/other AI)',
      configured: true,
    },
  };
}

function rateLimited(env) {
  const max = Math.max(1, Math.min(200, Number(env.GEMINI_IMAGE_MAX_PER_HOUR) || 20));
  const now = Date.now();
  if (now - windowStart > 3600000) { windowStart = now; windowCount = 0; }
  if (windowCount >= max) return true;
  windowCount += 1;
  return false;
}

/**
 * Generate one image via Gemini. Returns
 * { ok:true, dataUrl, provider:'gemini', model, cached } or
 * { ok:false, reason, message } — caller falls back, never throws.
 */
async function generateGeminiImage(prompt, opts = {}, deps = {}) {
  const env = deps.env || process.env;
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const cleanPrompt = String(prompt || '').trim().slice(0, 900);
  if (!cleanPrompt) return { ok: false, reason: 'no_prompt', message: 'Image prompt is empty.' };
  if (!geminiImageConfigured(env)) {
    return { ok: false, reason: 'no_key',
      message: 'Gemini key set karo — GEMINI_API_KEY on Lightsail (see GEMINI-SETUP.md). Built-in generator used instead.' };
  }
  const key = crypto.createHash('sha256')
    .update(`${imageModel(env)}|${opts.kind || 'image'}|${cleanPrompt}`).digest('hex');
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 86400000) return { ok: true, ...hit, cached: true };
  if (rateLimited(env)) {
    return { ok: false, reason: 'rate_limited',
      message: 'Gemini image hourly limit reached — built-in generator used instead.' };
  }
  if (!fetchImpl) return { ok: false, reason: 'no_fetch', message: 'No fetch available.' };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 45000);
  try {
    const model = imageModel(env);
    const r = await fetchImpl(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      { method: 'POST', signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
        body: JSON.stringify({
          contents: [{ parts: [{ text: cleanPrompt }] }],
          generationConfig: { responseModalities: ['TEXT', 'IMAGE'] },
        }) });
    if (!r.ok) {
      return { ok: false, reason: `http_${r.status}`,
        message: r.status === 402 || r.status === 403
          ? 'Gemini image needs a paid-tier key (image output is not on the free tier) — built-in generator used instead.'
          : `Gemini image failed (HTTP ${r.status}) — built-in generator used instead.` };
    }
    const data = await r.json();
    const parts = data.candidates?.[0]?.content?.parts || [];
    const img = parts.find((p) => p.inlineData?.data || p.inline_data?.data);
    const b64 = img?.inlineData?.data || img?.inline_data?.data;
    const mime = img?.inlineData?.mimeType || img?.inline_data?.mime_type || 'image/png';
    if (!b64) return { ok: false, reason: 'no_image', message: 'Gemini returned no image — built-in generator used instead.' };
    if (Buffer.byteLength(b64, 'base64') > MAX_IMAGE_BYTES) {
      return { ok: false, reason: 'too_large', message: 'Gemini image too large — built-in generator used instead.' };
    }
    const out = { dataUrl: `data:${mime};base64,${b64}`, provider: 'gemini', model };
    if (cache.size > 60) cache.delete(cache.keys().next().value);
    cache.set(key, { ...out, at: Date.now() });
    return { ok: true, ...out, cached: false };
  } catch (e) {
    return { ok: false, reason: 'network',
      message: `Gemini image unreachable (${e.name === 'AbortError' ? 'timeout' : 'network'}) — built-in generator used instead.` };
  } finally { clearTimeout(timer); }
}

const logoPrompt = (name, category) =>
  `Premium TV channel logo for "${name}" (${category || 'General'} channel). `
  + 'Clean modern emblem, deep petrol-teal and cyan, simple bold symbol, '
  + 'channel name in clean sans-serif text, dark background, no border frame, '
  + 'no watermark, square composition.';
const bannerPrompt = (title, subtitle) =>
  `Premium streaming TV banner: "${title}"${subtitle ? ` — ${subtitle}` : ''}. `
  + 'Deep petrol-teal cinematic background, cyan/aqua glow, bold clean typography, '
  + '16:9 wide composition, no watermark, no border frame.';

module.exports = {
  DEFAULT_GEMINI_IMAGE_MODEL, imageModel, geminiImageConfigured,
  mediaAiStatus, generateGeminiImage, logoPrompt, bannerPrompt,
  _cache: cache,
};
