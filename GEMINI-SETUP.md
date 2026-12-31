# Gemini for media/image generation — setup

Telnexa splits AI work:

- **Media AI = Gemini** — channel logos, banners, poster/offer images
  (`POST /api/ai/image`, logo-maker). Model: `GEMINI_IMAGE_MODEL`
  (default `gemini-3.1-flash-lite-image`).
- **Text AI = Groq / built-in** — channel plans, writer, search, help,
  recommendations. Gemini text is only a fallback.

## Honest free-tier reality (checked 31 Dec 2026)

Gemini **image-output models are not on the Gemini API free tier**.
A free Google AI Studio key works for Gemini text models, but image
generation needs a **paid-tier project** (cheapest lane roughly
US$0.02–0.04 per image; Google may require prepaid credit). Prices and
model names change — check the Gemini API pricing page before paying.

Until a working key is set, Telnexa automatically falls back to the
built-in SVG logo/banner generators and collage tool. Nothing breaks;
Admin/Studio shows "Gemini key set karo".

## Steps

1. Go to Google AI Studio (aistudio.google.com) → **Get API key** →
   create a key in your project.
2. If image calls return 402/403, the project is on the free tier:
   set up billing / prepaid credit for that project in AI Studio.
3. In AWS Lightsail → Containers → `setupbox-server` → Deployments →
   Create new deployment → add environment variables:
   - `GEMINI_API_KEY` = your key (value only in Lightsail — **never**
     paste it in chat, screenshots or GitHub)
   - `GEMINI_IMAGE_MODEL` = `gemini-3.1-flash-lite-image` (optional)
   - `GEMINI_IMAGE_MAX_PER_HOUR` = `20` (optional safety cap)
4. Save and deploy, wait for Active, hard-refresh Telnexa.
5. Check: backend `/api/health` → `geminiImageConfigured: true`, then
   Studio → AI logo maker → first style should say "Gemini AI logo".

Generated images are cached per prompt for a day, size-capped (2 MB),
rate-limited per hour, and stored through the existing media path
(R2 images when configured, otherwise database) like other uploads.
