/* v10.2 quota-saver uploads: images are compressed in the browser before
 * upload (max dimension + JPEG quality steps, target <300KB) because every
 * uploaded byte lives in a database row and is re-downloaded as egress.
 * GIF/SVG/video/document files pass through unchanged (server caps apply). */

export const readFileAsDataUrl = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.onerror = reject;
  reader.readAsDataURL(file);
});

const loadImage = (url) => new Promise((resolve, reject) => {
  const img = new Image();
  img.onload = () => resolve(img);
  img.onerror = reject;
  img.src = url;
});

/**
 * Compress an image File to a data URL. Returns {url, bytes, compressed}.
 * Falls back to the original data URL if canvas is unavailable.
 */
export async function compressImageFile(file, { maxDim = 1024, targetKb = 300 } = {}) {
  const original = await readFileAsDataUrl(file);
  if (!file.type.startsWith('image/')
    || file.type === 'image/gif' || file.type === 'image/svg+xml') {
    return { url: original, bytes: file.size, compressed: false };
  }
  try {
    const img = await loadImage(original);
    let dim = maxDim;
    let quality = 0.82;
    let out = original;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const scale = Math.min(1, dim / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = canvas.getContext('2d');
      // White backdrop so transparent PNGs don't turn black as JPEG.
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      out = canvas.toDataURL('image/jpeg', quality);
      if (out.length * 0.75 <= targetKb * 1024) break;
      if (quality > 0.55) quality -= 0.12;
      else dim = Math.round(dim * 0.75);
    }
    // Keep whichever is smaller (already-optimised small images stay as-is).
    if (out.length >= original.length) {
      return { url: original, bytes: file.size, compressed: false };
    }
    return { url: out, bytes: Math.round(out.length * 0.75), compressed: true };
  } catch {
    return { url: original, bytes: file.size, compressed: false };
  }
}

/** Any attachment file -> data URL, compressing images on the way. */
export async function fileToDataUrl(file, opts) {
  if (file.type.startsWith('image/')) return compressImageFile(file, opts);
  const url = await readFileAsDataUrl(file);
  return { url, bytes: file.size, compressed: false };
}
