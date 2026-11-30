import { detectFaceLandmarks } from './face-landmarks.js';

// Photography stays inside the worker. Models are served alongside the studio.
const human = { file: 'pphumanseg.onnx', side: 192 };
const saliency = { file: 'u2netp.onnx', side: 320 };
const faceDetector = { file: 'face_detection_yunet_2026may.onnx' };
const emptyFocus = { mask: null, faces: [] };
const unavailableMessage = 'Subject focus could not load. Check your connection and try again, or turn off Focus on the subject to use the full photo.';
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

async function inferPhotoFocus(pixels, includeFaces) {
  const people = await inferModel(pixels, human);
  const mask = people ?? await inferModel(pixels, saliency);
  // A tight portrait can cover too much of the image to produce a useful foreground mask.
  const faces = includeFaces
    ? await detectFaceLandmarks(pixels, await loadModel(faceDetector))
    : [];
  return { mask, faces };
}

const inWorker = typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope;
const supportsWorkers = typeof Worker === 'function';
if (inWorker) {
  let queue = Promise.resolve();
  self.addEventListener('message', event => {
    const { id, pixels, includeFaces } = event.data;
    queue = queue.then(async () => {
      try {
        const { mask, faces } = await inferPhotoFocus(pixels, includeFaces);
        self.postMessage({ id, mask, faces }, mask ? [mask.buffer] : []);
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
    const job = jobs.get(event.data.id);
    if (!job) return;
    if (event.data.error) {
      closeWorker(current, new Error(event.data.error));
      return;
    }
    clearTimeout(job.timer);
    jobs.delete(event.data.id);
    job.resolve({ mask: event.data.mask, faces: event.data.faces ?? [] });
  });
  current.addEventListener('error', event => closeWorker(current, event.error ?? event.message));
  current.addEventListener('messageerror', event => closeWorker(current, event));
  worker = current;
  return current;
}

async function requestFocus(pixels, includeFaces) {
  if (!pixels || !Number.isInteger(pixels.width) || !Number.isInteger(pixels.height)
    || pixels.width < 16 || pixels.height < 16 || pixels.width * pixels.height > 4_000_000
    || pixels.data?.length !== pixels.width * pixels.height * 4) return emptyFocus;
  if (!supportsWorkers) {
    try {
      return await inferPhotoFocus(pixels, includeFaces);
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
      current.postMessage({ id, pixels, includeFaces });
    } catch (error) {
      closeWorker(current, error);
    }
  });
}

/** Return a soft foreground mask aligned with the source ImageData, or null. */
export async function getForeground(pixels) {
  const { mask } = await requestFocus(pixels, false);
  return mask;
}

/** Return the same foreground mask and optional normalized human facial landmarks. */
export function getPhotoFocus(pixels) {
  return requestFocus(pixels, true);
}
