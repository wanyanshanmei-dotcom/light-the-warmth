import { matchHumanFaces } from './subject-detector.js';

const assets = new URL('./vendor/mediapipe/', import.meta.url);
const MODEL_TIMEOUT_MS = 20_000;
const FACE_PADDING = 0.28;
const FACE_CROP_SIDE = 320;
const MIN_FACE_WIDTH_PX = 16;
const eyeIndices = [
  { center: 468, outer: 33, inner: 133, upper: 159, lower: 145 },
  { center: 473, outer: 263, inner: 362, upper: 386, lower: 374 },
];

let modelPromise;

function makeCanvas(width, height) {
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }
  return new OffscreenCanvas(width, height);
}

function loadModel() {
  modelPromise ??= (async () => {
    const { FaceLandmarker, FilesetResolver } = await import('./vendor/mediapipe/vision_bundle.mjs');
    const fileset = await FilesetResolver.forVisionTasks(new URL('./wasm', assets).href);
    return FaceLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: new URL('./face_landmarker.task', assets).href, delegate: 'CPU' },
      runningMode: 'IMAGE',
      numFaces: 3,
      outputFaceBlendshapes: false,
      outputFacialTransformationMatrixes: false,
      canvas: makeCanvas(1, 1),
    });
  })().catch(error => {
    modelPromise = undefined;
    throw error;
  });
  return modelPromise;
}

function matchFaceBoxes(faces, { people, animals }) {
  const candidates = faces.map(face => {
    const x = face.x + face.width / 2;
    const y = face.y + face.height / 2;
    const inside = box => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
    if (animals.some(inside)) return [];
    return people.flatMap((box, index) => {
      if (!inside(box)) return [];
      const horizontal = (x - box.left) / (box.right - box.left) - 0.5;
      const vertical = (y - box.top) / (box.bottom - box.top) - 0.14;
      return [{ index, distance: horizontal ** 2 + vertical ** 2 }];
    }).sort((a, b) => a.distance - b.distance);
  });

  // Overlapping human boxes compete for faces. Reassign an earlier pairing if
  // the face has another valid box, so the next face can still be considered.
  const owners = new Map();
  function assign(faceIndex, visited) {
    for (const { index } of candidates[faceIndex]) {
      if (visited.has(index)) continue;
      visited.add(index);
      if (!owners.has(index) || assign(owners.get(index), visited)) {
        owners.set(index, faceIndex);
        return true;
      }
    }
    return false;
  }
  faces.forEach((_, index) => assign(index, new Set()));
  const matched = new Set(owners.values());
  return faces.filter((_, index) => matched.has(index));
}

function locateEyes(source, model, face) {
  const { width, height } = source;
  if (face.width * width < MIN_FACE_WIDTH_PX) return [];
  const left = Math.max(0, Math.floor((face.x - FACE_PADDING * face.width) * width));
  const top = Math.max(0, Math.floor((face.y - FACE_PADDING * face.height) * height));
  const right = Math.min(width, Math.ceil((face.x + (1 + FACE_PADDING) * face.width) * width));
  const bottom = Math.min(height, Math.ceil((face.y + (1 + FACE_PADDING) * face.height) * height));
  const cropWidth = right - left;
  const cropHeight = bottom - top;
  if (cropWidth < 1 || cropHeight < 1) return [];

  const scale = FACE_CROP_SIDE / Math.max(cropWidth, cropHeight);
  const crop = makeCanvas(Math.max(1, Math.round(cropWidth * scale)), Math.max(1, Math.round(cropHeight * scale)));
  crop.getContext('2d').drawImage(source, left, top, cropWidth, cropHeight, 0, 0, crop.width, crop.height);
  const remap = ({ x, y }) => ({ x: (left + x * cropWidth) / width, y: (top + y * cropHeight) / height });
  const distance = (a, b) => Math.hypot((a.x - b.x) * width, (a.y - b.y) * height);

  const { faceLandmarks } = model.detect(crop);
  const target = { x: face.x + face.width / 2, y: face.y + face.height / 2 };
  const mesh = faceLandmarks.sort((a, b) => distance(remap(a[1]), target) - distance(remap(b[1]), target))[0];
  if (!mesh) return [];
  const contours = eyeIndices.map(indices => Object.fromEntries(
    Object.entries(indices).map(([feature, index]) => [feature, remap(mesh[index])]),
  ));
  const widths = contours.map(eye => distance(eye.outer, eye.inner));
  const narrow = widths[0] <= widths[1] ? 0 : 1;
  const broad = 1 - narrow;
  const noseGap = Math.abs(contours[narrow].center.x - remap(mesh[1]).x) * width;
  const tuckedBehindNose = widths[narrow] <= 0.52 * widths[broad] && noseGap <= Math.max(2, 0.4 * widths[broad]);
  const visible = tuckedBehindNose ? [contours[broad]] : contours;
  return visible.filter(eye => Object.values(eye).every(point =>
    Number.isFinite(point.x) && Number.isFinite(point.y)
    && point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1,
  ));
}

// Called either on the document or in the dedicated classic Worker. MediaPipe
// 0.10.x initializes the WASM runtime with a classic script in either context.
export async function refineHumanFacesDirect(pixels, faces, subjects) {
  const matched = matchFaceBoxes(faces, subjects);
  if (!matched.length) return [];
  const model = await loadModel();
  const source = makeCanvas(pixels.width, pixels.height);
  source.getContext('2d').putImageData(
    new ImageData(pixels.data, pixels.width, pixels.height), 0, 0,
  );
  return matched.map(face => {
    const eyeContours = locateEyes(source, model, face);
    return {
      ...face, eyes: eyeContours.map(eye => eye.center), eyeContours,
      eyeSource: eyeContours.length ? 'mediapipe' : 'none',
    };
  });
}

let worker;
let nextJob = 0;
const pending = new Map();

function releaseWorker(current, error) {
  if (current !== worker) return;
  worker = undefined;
  current.terminate();
  for (const job of pending.values()) {
    clearTimeout(job.timer);
    job.reject(error);
  }
  pending.clear();
}

function runInClassicWorker(pixels, faces, subjects) {
  if (!worker) {
    const current = new Worker(new URL('./human-eye-refinement-worker.js', import.meta.url));
    current.addEventListener('message', ({ data }) => {
      const job = pending.get(data.id);
      if (!job) return;
      pending.delete(data.id);
      clearTimeout(job.timer);
      if (data.error) job.reject(new Error(data.error));
      else job.resolve(data.faces);
    });
    current.addEventListener('error', event => releaseWorker(current, event.error ?? new Error(event.message)));
    current.addEventListener('messageerror', () => releaseWorker(current, new Error('Could not read eye landmarks.')));
    worker = current;
  }
  const current = worker;
  const id = ++nextJob;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => releaseWorker(current, new Error('Eye model took too long to load.')), MODEL_TIMEOUT_MS);
    pending.set(id, { resolve, reject, timer });
    try {
      current.postMessage({ id, pixels, faces, subjects });
    } catch (error) {
      clearTimeout(timer);
      pending.delete(id);
      reject(error);
    }
  });
}

export async function refineHumanFaces(pixels, faces, subjects) {
  if (!faces.length || !subjects.people.length) return [];
  try {
    if (typeof document !== 'undefined') return await refineHumanFacesDirect(pixels, faces, subjects);
    if (typeof Worker === 'function') return await runInClassicWorker(pixels, faces, subjects);
  } catch {
    // Preserve the same coarse qualifiers if the optional landmark runtime
    // cannot start. A successful MediaPipe rejection does not fall through.
  }
  return matchHumanFaces(faces, subjects, pixels)
    .filter(face => face.width * pixels.width >= MIN_FACE_WIDTH_PX)
    .map(face => ({ ...face, eyeSource: 'yunet' }));
}
