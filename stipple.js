import { getPhotoFocus, SubjectFocusError } from './foreground.js?v=pet-detail';

const MAX_IMAGE_SIDE = 960;
const requests = new Map();
let sampler;
let nextRequest = 0;

function getSampler() {
  if (sampler) return sampler;
  const worker = new Worker(new URL('./stipple-worker.js?v=eye-refinement', import.meta.url), { type: 'module' });
  worker.addEventListener('message', ({ data: { id, artwork, error } }) => {
    const request = requests.get(id);
    if (!request) return;
    requests.delete(id);
    if (error) request.reject(new Error(error));
    else request.resolve(artwork);
  });
  const fail = () => {
    worker.terminate();
    sampler = undefined;
    for (const request of requests.values()) {
      request.reject(new Error('Photo processing could not start. Reload the page and try again.'));
    }
    requests.clear();
  };
  worker.addEventListener('error', fail);
  worker.addEventListener('messageerror', fail);
  sampler = worker;
  return worker;
}

async function readPixels(blob) {
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();

    const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
    const width = Math.max(1, Math.round(image.naturalWidth * scale));
    const height = Math.max(1, Math.round(image.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('Photo processing is unavailable in this browser.');
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, width, height);
    return context.getImageData(0, 0, width, height);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Build a stable set of points for a photograph. Anchors retain original memory positions. */
export async function samplePixels({ width, height, data }, foreground = null, anchors = [], faces = [], eyeGuides = []) {
  const worker = getSampler();
  const id = ++nextRequest;
  return new Promise((resolve, reject) => {
    requests.set(id, { resolve, reject });
    try {
      worker.postMessage({ id, width, height, data, foreground, anchors, faces, eyeGuides });
    } catch (error) {
      requests.delete(id);
      reject(error);
    }
  });
}

export async function samplePhoto(blob, { focusSubject = false, anchors = [] } = {}) {
  const pixels = await readPixels(blob);

  let signals;
  try {
    signals = await getPhotoFocus(pixels, { refineMask: focusSubject });
  } catch (error) {
    if (focusSubject || !(error instanceof SubjectFocusError)) throw error;
    return samplePixels(pixels, null, anchors);
  }
  const { mask, faces, animalEyes } = signals;
  if (focusSubject && !mask && !faces.length) {
    throw new SubjectFocusError('Subject focus could not separate the subject from the background. Try another photo or turn off Focus on the subject.');
  }
  return samplePixels(pixels, focusSubject ? mask : null, anchors, faces, animalEyes);
}
