// U²-Netp saliency inference. The worker and all model assets use relative URLs.
const SIDE = 320;
const channels = [0, 1, 2];
const mean = [0.485, 0.456, 0.406];
const deviation = [0.229, 0.224, 0.225];
const assetDirectory = new URL('./models/', import.meta.url);

let sessionPromise;

function loadModel() {
  sessionPromise ??= (async () => {
    const ort = await import('./models/ort.wasm.min.mjs');
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmPaths = assetDirectory.href;
    const response = await fetch(new URL('u2netp.onnx', assetDirectory));
    if (!response.ok) throw new Error('The foreground model could not be loaded.');
    const model = new Uint8Array(await response.arrayBuffer());
    const session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'] });
    return { ort, session };
  })().catch(error => {
    sessionPromise = undefined;
    throw error;
  });
  return sessionPromise;
}

// Bilinear, pixel-centered resampling. The model expects a stretched 320 × 320 image.
// Resize the resulting square mask back to the source dimensions with the same convention.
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

async function inferForeground({ width, height, data }) {
  const pixelCount = SIDE * SIDE;
  const rgba = resizeBilinear(data, width, height, SIDE, SIDE, 4);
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
      input[index] = (input[index] / maximum - mean[channel]) / deviation[channel];
    }
  }

  const { ort, session } = await loadModel();
  const inputTensor = new ort.Tensor('float32', input, [1, 3, SIDE, SIDE]);
  const outputName = session.outputNames[0];
  const response = await session.run({ [session.inputNames[0]]: inputTensor }, [outputName]);
  const output = response[outputName].data;
  if (output.length !== pixelCount) return null;
  let low = Infinity;
  let high = -Infinity;
  for (const value of output) {
    low = Math.min(low, value);
    high = Math.max(high, value);
  }
  if (!Number.isFinite(low) || !Number.isFinite(high) || high < 0.55 || high - low < 0.35) {
    return null;
  }

  const mask = resizeBilinear(output, SIDE, SIDE, width, height, 1);
  let foreground = 0;
  for (let index = 0; index < mask.length; index += 1) {
    const confidence = Math.max(0, Math.min(1, (mask[index] - low) / (high - low)));
    mask[index] = confidence * data[index * 4 + 3] / 255;
    foreground += Number(mask[index] >= 0.5);
  }
  const fraction = foreground / mask.length;
  return fraction >= 0.025 && fraction <= 0.93 ? mask : null;
}

const inWorker = typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope;
if (inWorker) {
  let queue = Promise.resolve();
  self.addEventListener('message', event => {
    const { id, pixels } = event.data;
    queue = queue.then(async () => {
      const mask = await inferForeground(pixels).catch(() => null);
      self.postMessage({ id, mask }, mask ? [mask.buffer] : []);
    });
  });
}

let worker;
let nextId = 0;
const jobs = new Map();

function closeWorker(current) {
  if (worker !== current) return;
  worker = undefined;
  current.terminate();
  for (const { resolve, timer } of jobs.values()) {
    clearTimeout(timer);
    resolve(null);
  }
  jobs.clear();
}

function getWorker() {
  if (worker) return worker;
  const current = new Worker(new URL('./foreground.js', import.meta.url), { type: 'module' });
  current.addEventListener('message', event => {
    const job = jobs.get(event.data.id);
    if (!job) return;
    clearTimeout(job.timer);
    jobs.delete(event.data.id);
    job.resolve(event.data.mask);
  });
  current.addEventListener('error', () => closeWorker(current));
  current.addEventListener('messageerror', () => closeWorker(current));
  worker = current;
  return current;
}

/** Return a soft foreground mask aligned with the source ImageData, or null. */
export async function getForeground(pixels) {
  if (!pixels || !Number.isInteger(pixels.width) || !Number.isInteger(pixels.height)
    || pixels.width < 16 || pixels.height < 16 || pixels.width * pixels.height > 4_000_000
    || pixels.data?.length !== pixels.width * pixels.height * 4) return null;
  if (typeof Worker !== 'function') return inferForeground(pixels).catch(() => null);
  try {
    const current = getWorker();
    const id = ++nextId;
    return await new Promise(resolve => {
      const timer = setTimeout(() => closeWorker(current), 18_000);
      jobs.set(id, { resolve, timer });
      try {
        current.postMessage({ id, pixels });
      } catch {
        closeWorker(current);
      }
    });
  } catch {
    return null;
  }
}
