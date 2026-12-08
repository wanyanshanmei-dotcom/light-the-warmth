import { detectFaceLandmarks } from './face-landmarks.js';
import { detectSubjects } from './subject-detector.js';
import { maskBounds, poseAnimal, visibleAnimalEyes } from './animal-landmarks.js?v=simpler-20261208';
import { refineHumanFaces } from './human-eye-refinement.js?v=eye-refinement-2';

// Photography stays inside the worker. Models are served alongside the studio.
const human = { file: 'pphumanseg.onnx', side: 192 };
const saliency = { file: 'u2netp.onnx', side: 320 };
const faceDetector = { file: 'face_detection_yunet_2026may.onnx' };
const subjectDetector = { file: 'yolox_nano.onnx' };
const animalPose = { file: 'rtmpose-m-ap10k-int8.onnx' };
const localAnimalRefinement = { file: 'hrnet-w32-ap10k-local.onnx' };
const isLocalPreview = ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(import.meta.url).hostname);
const emptyFocus = { mask: null, faces: [], animalEyes: [] };
const unknownSubjects = { people: [], animals: [] };
const unavailableMessage = 'Subject focus could not load. Check your connection and try again, or continue without subject focus.';
const focusDeadline = 180_000;
const channels = [0, 1, 2];
const mean = [0.485, 0.456, 0.406];
const deviation = [0.229, 0.224, 0.225];
const assetDirectory = new URL('./models/', import.meta.url);

export class SubjectFocusError extends Error {
  constructor(message = unavailableMessage, options) {
    super(message, options);
    this.name = 'SubjectFocusError';
  }
}

let runtimePromise;
const sessions = new Map();

async function fetchAsset(file) {
  const url = new URL(file, assetDirectory);
  const read = async cache => {
    const response = await fetch(url, { cache });
    if (!response.ok) throw new Error(`Could not load ${file} (${response.status}).`);
    return new Uint8Array(await response.arrayBuffer());
  };
  return read('default').catch(() => read('reload'));
}

function loadRuntime() {
  runtimePromise ??= Promise.all([
    import('./models/ort.wasm.min.mjs'),
    fetchAsset('ort-wasm-simd-threaded.wasm'),
  ]).then(([ort, binary]) => {
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmPaths = assetDirectory.href;
    ort.env.wasm.wasmBinary = binary;
    return ort;
  }).catch(error => {
    runtimePromise = undefined;
    throw error;
  });
  return runtimePromise;
}

function loadModel({ file }) {
  if (sessions.has(file)) return sessions.get(file);
  const promise = (async () => {
    const [ort, model] = await Promise.all([loadRuntime(), fetchAsset(file)]);
    const session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'] });
    delete ort.env.wasm.wasmBinary;
    return { ort, session };
  })().catch(error => {
    sessions.delete(file);
    throw error;
  });
  sessions.set(file, promise);
  return promise;
}

// Resize to the model's square input, then restore the mask to the original aspect ratio.
function resizeBilinear(data, width, height, targetWidth, targetHeight, stride) {
  const output = new Float32Array(targetWidth * targetHeight * stride);
  for (let y = 0; y < targetHeight; y += 1) {
    const cy = Math.max(0, Math.min(height - 1, (y + 0.5) * height / targetHeight - 0.5));
    const y0 = Math.floor(cy);
    const y1 = Math.min(height - 1, y0 + 1);
    const dy = cy - y0;
    for (let x = 0; x < targetWidth; x += 1) {
      const cx = Math.max(0, Math.min(width - 1, (x + 0.5) * width / targetWidth - 0.5));
      const x0 = Math.floor(cx);
      const x1 = Math.min(width - 1, x0 + 1);
      const dx = cx - x0;
      const offset = (y * targetWidth + x) * stride;
      for (let channel = 0; channel < stride; channel += 1) {
        const first = data[(y0 * width + x0) * stride + channel] * (1 - dx)
          + data[(y0 * width + x1) * stride + channel] * dx;
        const second = data[(y1 * width + x0) * stride + channel] * (1 - dx)
          + data[(y1 * width + x1) * stride + channel] * dx;
        output[offset + channel] = first * (1 - dy) + second * dy;
      }
    }
  }
  return output;
}

async function inferModel(pixels, model) {
  const { width, height, data } = pixels;
  const { side } = model;
  const pixelCount = side * side;
  const rgba = resizeBilinear(data, width, height, side, side, 4);
  const minima = [255, 255, 255];
  const maxima = [0, 0, 0];
  const input = new Float32Array(pixelCount * 3);
  for (let index = 0; index < pixelCount; index += 1) {
    const offset = index * 4;
    const alpha = rgba[offset + 3] / 255;
    for (const channel of channels) {
      const value = rgba[offset + channel] * alpha + 255 * (1 - alpha);
      input[channel * pixelCount + index] = value;
      minima[channel] = Math.min(minima[channel], value);
      maxima[channel] = Math.max(maxima[channel], value);
    }
  }
  if (channels.every(channel => maxima[channel] - minima[channel] < 8)) return null;
  const maximum = Math.max(...maxima);
  for (const channel of channels) {
    for (let index = channel * pixelCount; index < (channel + 1) * pixelCount; index += 1) {
      input[index] = model === human
        ? input[index] / 127.5 - 1
        : (input[index] / maximum - mean[channel]) / deviation[channel];
    }
  }

  const { ort, session } = await loadModel(model);
  const inputTensor = new ort.Tensor('float32', input, [1, 3, side, side]);
  const outputName = session.outputNames[0];
  const response = await session.run({ [session.inputNames[0]]: inputTensor }, [outputName]);
  const probabilities = response[outputName].data;
  // PPHumanSeg returns a background plane followed by a person plane.
  const output = model === human ? probabilities.subarray(pixelCount) : probabilities;
  if (output.length !== pixelCount) return null;

  let low = Infinity;
  let high = -Infinity;
  let foreground = 0;
  let confident = 0;
  for (const value of output) {
    low = Math.min(low, value);
    high = Math.max(high, value);
    foreground += Number(value >= 0.5);
    confident += Number(value >= 0.8);
  }
  if (!Number.isFinite(low) || !Number.isFinite(high)) return null;
  if (model === human) {
    const fraction = foreground / output.length;
    if (fraction < 0.025 || fraction > 0.96 || confident < foreground * 0.60) return null;
    // Preserve a feathered edge while suppressing weak background responses.
    low = 0.18;
    high = 0.86;
  } else {
    if (high < 0.55 || high - low < 0.35) return null;
  }

  const mask = resizeBilinear(output, side, side, width, height, 1);
  let visible = 0;
  for (let index = 0; index < mask.length; index += 1) {
    const confidence = Math.max(0, Math.min(1, (mask[index] - low) / (high - low)));
    mask[index] = confidence * data[index * 4 + 3] / 255;
    visible += Number(mask[index] >= 0.5);
  }
  const fraction = visible / mask.length;
  return fraction >= 0.025 && fraction <= 0.96 ? mask : null;
}

async function findPhotoSubjects(pixels) {
  try {
    return await detectSubjects(pixels, await loadModel(subjectDetector), resizeBilinear);
  } catch {
    return unknownSubjects;
  }
}

async function findAnimalEyes(pixels, mask) {
  const bounds = maskBounds(mask, pixels.width, pixels.height);
  if (!bounds) return { eyes: [], mask };
  try {
    const model = await loadModel(animalPose);
    const landmarks = await poseAnimal(pixels, model, bounds);
    const eyes = visibleAnimalEyes(pixels, mask, landmarks);
    if (eyes.length === 2) return { eyes, mask };
    if (eyes.length === 1) {
      const retry = await import('./animal-shadow-eye.js?v=simpler-20261208').then(({ recoverShadowedEye }) =>
        recoverShadowedEye(pixels, mask, bounds, landmarks, eyes, model,
          adjusted => inferModel(adjusted, saliency))).catch(() => null);
      return retry ?? { eyes, mask };
    }
    const { recoverAnimalEyes } = await import('./animal-eye-recovery.js?v=simpler-20261208');
    const recovered = await recoverAnimalEyes(pixels, mask, model, bounds);
    if (recovered.length) return { eyes: recovered, mask };

    const { recoverUprightEyes } = await import('./animal-upright-eye-recovery.js?v=simpler-20261208');
    const upright = await recoverUprightEyes(pixels, mask, model, bounds);
    if (upright.length || !isLocalPreview) return { eyes: upright, mask };

    const [{ refineAnimalEyes }, localModel] = await Promise.all([
      import('./animal-eye-refinement.js'),
      loadModel(localAnimalRefinement),
    ]);
    return { eyes: await refineAnimalEyes(pixels, mask, localModel), mask };
  } catch {
    return { eyes: [], mask };
  }
}

async function findHumanFaces(pixels, subjects, mask) {
  try {
    const faces = await detectFaceLandmarks(pixels, await loadModel(faceDetector));
    const refined = await refineHumanFaces(pixels, faces, subjects);
    if (!mask) return refined;
    const { width, height } = pixels;
    return refined.flatMap(face => {
      if (face.eyeSource !== 'yunet') return [face];
      // Keep the coarse fallback from giving background landmarks eye weight.
      const eyes = face.eyes.filter(({ x, y }) => {
        const row = Math.max(0, Math.min(height - 1, Math.floor(y * height)));
        const column = Math.max(0, Math.min(width - 1, Math.floor(x * width)));
        return mask[row * width + column] >= .12;
      });
      return eyes.length ? [{ ...face, eyes }] : [];
    });
  } catch {
    return [];
  }
}

async function inferPhotoFocus(pixels, includeFaces, includeAnimalEyes, refineMask) {
  const subjects = await findPhotoSubjects(pixels);
  const personOnly = subjects.people.length > 0 && subjects.animals.length === 0;
  // Use the generic foreground model for pets, groups with pets, and unknown classes.
  const primary = personOnly ? human : saliency;
  const secondary = personOnly ? saliency : human;
  const mask = await inferModel(pixels, primary) ?? await inferModel(pixels, secondary);
  const faces = includeFaces && subjects.people.length ? await findHumanFaces(pixels, subjects, mask) : [];
  const pet = !subjects.people.length && subjects.animals.length === 1 ? subjects.animals[0] : null;
  if (!mask || !pet?.mammal) return { mask, faces, animalEyes: [] };

  const eyeResult = includeAnimalEyes ? await findAnimalEyes(pixels, mask) : { eyes: [], mask };
  const closed = eyeResult.eyes.length === 2 && await import('./pet-eye-aperture.js?v=simpler-20261208').then(({ areBothPetEyesClosed }) =>
    areBothPetEyesClosed(pixels, eyeResult.eyes)).catch(() => false);
  const eyeMask = closed ? mask : eyeResult.mask;
  const foreground = refineMask ? await import('./pet-mask-recovery.js').then(({ improvePetMask }) =>
    improvePetMask(pixels, eyeMask, pet, loadRuntime)).catch(() => eyeMask) : eyeMask;
  return { mask: foreground, faces, animalEyes: closed ? [] : eyeResult.eyes };
}

async function findPortraitCrop(pixels, previousCrop) {
  const { people, animals } = await findPhotoSubjects(pixels);
  if (people.length !== 1 || animals.length) return null;
  const [person] = people;
  const faces = await detectFaceLandmarks(pixels, await loadModel(faceDetector));
  if (faces.length !== 1) return null;
  const [face] = faces;
  const x = face.x + face.width / 2;
  const y = face.y + face.height / 2;
  if (x < person.left || x > person.right || y < person.top || y > person.bottom) return null;
  const { selectPortraitCrop, protectPortraitCrop } = await import('./portrait-crop.js?v=original-composition');
  const crop = previousCrop ?? selectPortraitCrop(pixels, person, face);
  if (!crop) return null;
  const mask = await inferModel(pixels, human);
  return protectPortraitCrop(pixels, crop, person, face, mask);
}

async function analyzePhoto(pixels, { framing, previousCrop, includeFaces, includeAnimalEyes, refineMask }) {
  if (framing) return { crop: await findPortraitCrop(pixels, previousCrop) };
  return inferPhotoFocus(pixels, includeFaces, includeAnimalEyes, refineMask);
}

const inWorker = typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope;
const supportsWorkers = typeof Worker === 'function';
if (inWorker) {
  let queue = Promise.resolve();
  self.addEventListener('message', event => {
    const { id, pixels, options } = event.data;
    queue = queue.then(async () => {
      try {
        const result = await analyzePhoto(pixels, options);
        self.postMessage({ id, ...result }, result.mask ? [result.mask.buffer] : []);
      } catch (error) {
        self.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
      }
    });
  });
}

let worker;
let nextId = 0;
const jobs = new Map();

function closeWorker(current, cause) {
  if (worker !== current) return;
  worker = undefined;
  current.terminate();
  const error = new SubjectFocusError(undefined, { cause });
  for (const { reject, timer } of jobs.values()) {
    clearTimeout(timer);
    reject(error);
  }
  jobs.clear();
}

function getWorker() {
  if (worker) return worker;
  const current = new Worker(import.meta.url, { type: 'module' });
  current.addEventListener('message', event => {
    const { id, error, ...result } = event.data;
    const job = jobs.get(id);
    if (!job) return;
    if (error) {
      closeWorker(current, new Error(error));
      return;
    }
    clearTimeout(job.timer);
    jobs.delete(id);
    job.resolve(result);
  });
  current.addEventListener('error', event => closeWorker(current, event.error ?? event.message));
  current.addEventListener('messageerror', event => closeWorker(current, event));
  worker = current;
  return current;
}

async function requestAnalysis(pixels, options) {
  if (!pixels || !Number.isInteger(pixels.width) || !Number.isInteger(pixels.height)
    || pixels.width < 16 || pixels.height < 16 || pixels.width * pixels.height > 4_000_000
    || pixels.data?.length !== pixels.width * pixels.height * 4) return emptyFocus;
  if (!supportsWorkers) {
    try {
      return await analyzePhoto(pixels, options);
    } catch (error) {
      throw new SubjectFocusError(undefined, { cause: error });
    }
  }
  let current;
  try {
    current = getWorker();
  } catch (error) {
    throw new SubjectFocusError(undefined, { cause: error });
  }
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => closeWorker(current, new Error('Subject focus timed out.')), focusDeadline);
    jobs.set(id, { resolve, reject, timer });
    try {
      current.postMessage({ id, pixels, options });
    } catch (error) {
      closeWorker(current, error);
    }
  });
}

/** Return a soft foreground mask aligned with the source ImageData, or null. */
export async function getForeground(pixels) {
  const { mask } = await requestAnalysis(pixels, { refineMask: true });
  return mask;
}

/** Return a foreground mask and normalized landmark hints. */
export function getPhotoFocus(pixels, { includeAnimalEyes = true, refineMask = true } = {}) {
  return requestAnalysis(pixels, { includeFaces: true, includeAnimalEyes, refineMask });
}

/** Suggest a normalized portrait crop for one person. */
export async function getPortraitCrop(pixels, previousCrop) {
  const { crop } = await requestAnalysis(pixels, { framing: true, previousCrop });
  return crop ?? null;
}
