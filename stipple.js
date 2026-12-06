import { getPhotoFocus, getPortraitCrop, SubjectFocusError } from './foreground.js?v=original-composition';

const MAX_IMAGE_SIDE = 960;
const requests = new Map();
let sampler;
let nextRequest = 0;

function getSampler() {
  if (sampler) return sampler;
  const worker = new Worker(new URL('./stipple-worker.js?v=photo-progress', import.meta.url), { type: 'module' });
  worker.addEventListener('message', ({ data: { id, artwork, error, pass } }) => {
    const request = requests.get(id);
    if (!request) return;
    if (pass !== undefined) {
      request.onPass?.(pass);
      return;
    }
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

function drawPixels(image, left, top, sourceWidth, sourceHeight) {
  const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(sourceWidth, sourceHeight));
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('Photo processing is unavailable in this browser.');
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, left, top, sourceWidth, sourceHeight, 0, 0, width, height);
  return context.getImageData(0, 0, width, height);
}

function moveAnchors(anchors, from, to) {
  if (from === to) return anchors;
  return anchors.map(anchor => {
    const x = from ? from.left + anchor.x * (from.right - from.left) : anchor.x;
    const y = from ? from.top + anchor.y * (from.bottom - from.top) : anchor.y;
    return {
      ...anchor,
      x: to ? (x - to.left) / (to.right - to.left) : x,
      y: to ? (y - to.top) / (to.bottom - to.top) : y,
    };
  });
}

async function readPhotoPixels(blob, { crop = null, autoCrop = false, verifyCrop = false,
  anchors = [], previousCrop = null, onProgress } = {}) {
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const { naturalWidth: width, naturalHeight: height } = image;
    let preview;
    if (autoCrop || verifyCrop) {
      onProgress?.('framing');
      preview = drawPixels(image, 0, 0, width, height);
      crop = await getPortraitCrop(preview, crop).catch(() => null);
    }
    const wholePhoto = () => ({
      pixels: preview ?? drawPixels(image, 0, 0, width, height),
      anchors: moveAnchors(anchors, previousCrop, null),
    });
    if (!crop) return wholePhoto();
    const left = Math.round(crop.left * width);
    const top = Math.round(crop.top * height);
    const right = Math.round(crop.right * width);
    const bottom = Math.round(crop.bottom * height);
    // Use the same pixel boundaries for drawing and mapping coordinates.
    const actualCrop = crop === previousCrop ? crop
      : { left: left / width, top: top / height, right: right / width, bottom: bottom / height };
    const localAnchors = moveAnchors(anchors, previousCrop, actualCrop);
    if (localAnchors.some(({ x, y }) => Math.min(x, y) < 0 || Math.max(x, y) > 1)) return wholePhoto();
    const pixels = drawPixels(image, left, top, right - left, bottom - top);
    return { pixels, crop: actualCrop, frame: { width, height }, anchors: localAnchors };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Build a stable set of points for a photograph. Anchors retain original memory positions. */
export async function samplePixels({ width, height, data }, foreground = null, anchors = [], faces = [], eyeGuides = [], onPass) {
  const worker = getSampler();
  const id = ++nextRequest;
  return new Promise((resolve, reject) => {
    requests.set(id, { resolve, reject, onPass });
    try {
      worker.postMessage({ id, width, height, data, foreground, anchors, faces, eyeGuides, reportProgress: !!onPass });
    } catch (error) {
      requests.delete(id);
      reject(error);
    }
  });
}

export async function samplePhoto(blob, { focusSubject = false, onProgress, ...options } = {}) {
  const framing = focusSubject ? options : { anchors: options.anchors, previousCrop: options.previousCrop };
  const photo = await readPhotoPixels(blob, { ...framing, onProgress });
  const { pixels, anchors } = photo;
  const cropInfo = photo.crop ? { crop: photo.crop, frame: photo.frame } : {};
  const render = async (mask, faces, animalEyes) => {
    onProgress?.('sampling');
    const onPass = onProgress ? pass => onProgress('pass', pass) : null;
    return { ...await samplePixels(pixels, mask, anchors, faces, animalEyes, onPass), ...cropInfo };
  };

  onProgress?.('analyzing');
  let signals;
  try {
    signals = await getPhotoFocus(pixels, { refineMask: focusSubject });
  } catch (error) {
    if (focusSubject || !(error instanceof SubjectFocusError)) throw error;
    return render(null);
  }
  const { mask, faces, animalEyes } = signals;
  if (focusSubject && !mask && !faces.length) {
    throw new SubjectFocusError('Subject focus could not separate the subject from the background. Try another photo or turn off Focus on the subject.');
  }
  return render(focusSubject ? mask : null, faces, animalEyes);
}
