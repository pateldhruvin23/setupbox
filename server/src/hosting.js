'use strict';
/* v10.3 hosting detection for /api/health. HOSTING=aws forces the label;
 * otherwise well-known platform env vars are sniffed. No secrets reported. */
function hostingInfo(env = process.env) {
  const explicit = String(env.HOSTING || '').trim().toLowerCase();
  if (explicit) return { provider: explicit, region: env.AWS_REGION || env.AWS_DEFAULT_REGION || null };
  if (env.AWS_EXECUTION_ENV || env.ECS_CONTAINER_METADATA_URI_V4 || env.AWS_REGION || env.AWS_DEFAULT_REGION) {
    return { provider: 'aws', region: env.AWS_REGION || env.AWS_DEFAULT_REGION || null };
  }
  if (env.RENDER_EXTERNAL_URL || env.RENDER) return { provider: 'render', region: null };
  if (env.VERCEL) return { provider: 'vercel', region: null };
  return { provider: 'local', region: null };
}
module.exports = { hostingInfo };
