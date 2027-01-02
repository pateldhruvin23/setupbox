/**
 * v9 face-scan clock in/out — in-browser ML with face-api.js.
 *
 * The library + models are lazy-loaded from CDN ONLY when the clock
 * screen opens, so normal app use never pays for them. The camera
 * frame is processed locally; only the 128-number face descriptor
 * vector is sent to the server (never a photo).
 *
 * If the CDN/models/camera are unavailable this throws a clear error
 * and the UI offers the admin one-time bypass — it never silently
 * allows clock in/out.
 */
/* v11.4.9 ROOT-CAUSE FIX: library+models were loaded from jsDelivr,
 * but the v11.4.0 CSP script-src does not allow that origin, so the
 * script was blocked and face scan never started. Self-hosted now
 * from our own origin (client/public/face) — no CDN, CSP-safe. */
const FACE_API_SRC = '/face/face-api.js';
const MODEL_URL = '/face/model';

/** Descriptor seeded for the demo employee (demo/in-memory mode only). */
export const DEMO_FACE_DESCRIPTOR = Array.from({ length: 128 },
  (_, i) => Math.sin(i + 1) / 10);

let loadPromise = null;

export function loadFaceApi() {
  if (window.faceapi) return Promise.resolve(window.faceapi);
  if (!loadPromise) {
    loadPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = FACE_API_SRC;
      script.async = true;
      script.onload = async () => {
        try {
          const faceapi = window.faceapi;
          await Promise.all([
            faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_URL),
            faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL),
            faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL),
          ]);
          resolve(faceapi);
        } catch (e) {
          loadPromise = null;
          reject(new Error('Face models could not load from this site. Hard-refresh the page and try again, or ask the admin for a one-time clock-in bypass.'));
        }
      };
      script.onerror = () => {
        loadPromise = null;
        reject(new Error('Face recognition could not load from this site. Hard-refresh the page and try again, or ask the admin for a one-time clock-in bypass.'));
      };
      document.head.appendChild(script);
    });
  }
  return loadPromise;
}

/** Start the camera into a <video> element. Returns the stream. */
export async function startCamera(videoEl) {
  if (!window.isSecureContext) {
    throw new Error('Camera needs a secure (HTTPS) page. Open Telnexa over https://, or ask the admin for a one-time bypass.');
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('This browser does not support camera access. Use Chrome/Edge/Safari on HTTPS, or ask the admin for a one-time bypass.');
  }
  let stream;
  try {
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'user' }, width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });
    } catch (e1) {
      if (e1?.name === 'NotAllowedError') throw e1;
      // iOS Safari sometimes rejects constraint sets: retry plain.
      stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    }
  } catch (e) {
    throw new Error(e?.name === 'NotAllowedError'
      ? 'Camera permission was blocked. Allow camera access in the browser address bar / site settings, then try again — or ask the admin for a one-time bypass.'
      : 'Camera could not be started. Close other apps using the camera, then try again — or ask the admin for a one-time bypass.');
  }
  videoEl.srcObject = stream;
  await videoEl.play().catch(() => {});
  return stream;
}

export const stopCamera = (stream) => {
  stream?.getTracks?.().forEach((t) => t.stop());
};

/**
 * Capture one face descriptor from the live video.
 * Retries for a few seconds while the user positions their face.
 */
export async function captureDescriptor(videoEl, { attempts = 12 } = {}) {
  const faceapi = await loadFaceApi();
  for (let i = 0; i < attempts; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const result = await faceapi
      .detectSingleFace(videoEl, new faceapi.TinyFaceDetectorOptions({ inputSize: i < 6 ? 320 : 416, scoreThreshold: 0.4 }))
      .withFaceLandmarks()
      .withFaceDescriptor();
    if (result?.descriptor) return Array.from(result.descriptor);
    // eslint-disable-next-line no-await-in-loop
    await new Promise((r) => { setTimeout(r, 450); });
  }
  throw new Error('No face detected. Face the camera in good light, remove sunglasses/hat, and try again.');
}

/** Capture `count` samples for enrolment (averaged server-side). */
export async function captureSamples(videoEl, count = 3, onProgress) {
  const samples = [];
  for (let i = 0; i < count; i += 1) {
    onProgress?.(i + 1, count);
    // eslint-disable-next-line no-await-in-loop
    samples.push(await captureDescriptor(videoEl));
    // eslint-disable-next-line no-await-in-loop
    await new Promise((r) => { setTimeout(r, 600); });
  }
  return samples;
}
