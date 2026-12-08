import { loadPyodide } from './vendor/pyodide/pyodide.mjs';
import './vendor/d3-delaunay.min.js';

const { Delaunay } = globalThis.d3;
let sampler;

function getSampler() {
  if (sampler) return sampler;
  const runtime = new URL('./vendor/pyodide/', import.meta.url);
  const source = new URL('./stipple_core.py?v=simpler-20261208', import.meta.url);
  sampler = Promise.all([
    loadPyodide({ indexURL: runtime.href }),
    fetch(source).then(response => {
      if (!response.ok) throw new Error('The Python sampler could not be loaded.');
      return response.text();
    }),
  ]).then(([python, code]) => {
    python.runPython(code, { filename: 'stipple_core.py' });
    return { python, sample: python.globals.get('sample_pixels') };
  }).catch(error => {
    sampler = undefined;
    throw error;
  });
  return sampler;
}

function createNearestSites(onPass) {
  let sites;
  let diagram;
  return (source, width, height, stride, pass) => {
    onPass?.(pass);
    const buffer = source.getBuffer('f64');
    try {
      const values = buffer.data.subarray(buffer.offset, buffer.offset + buffer.shape[0]);
      if (diagram) {
        sites.set(values);
        diagram.update();
      } else {
        sites = new Float64Array(values);
        diagram = new Delaunay(sites);
      }
      // Delaunay can adjust coincident or collinear sites when rebuilding its index.
      values.set(sites);
    } finally {
      buffer.release();
    }
    if (pass === 4) return null;

    const offset = pass % stride;
    const columns = Math.max(0, Math.ceil((width - offset) / stride));
    const rows = Math.max(0, Math.ceil((height - offset) / stride));
    const result = new Uint32Array(columns * rows);
    const resetAtRowStart = pass % 2 === 1;
    let nearest = 0;
    let index = 0;
    for (let y = offset; y < height; y += stride) {
      if (resetAtRowStart) nearest = 0;
      for (let x = offset; x < width; x += stride) {
        nearest = diagram.find(x + 0.5, y + 0.5, nearest);
        result[index++] = nearest;
      }
    }
    return result;
  };
}

self.addEventListener('message', async ({ data: { id, width, height, data, foreground, anchors, faces, eyeGuides, reportProgress } }) => {
  const inputs = [];
  let result;
  try {
    const { python, sample } = await getSampler();
    for (const value of [data, foreground, anchors, faces, eyeGuides ?? []]) inputs.push(python.toPy(value));
    const [rgba, mask, saved, landmarks, guides] = inputs;
    const onPass = reportProgress ? pass => self.postMessage({ id, pass }) : null;
    result = sample(width, height, rgba, mask, saved, landmarks, createNearestSites(onPass), guides);
    self.postMessage({ id, artwork: result.toJs({ dict_converter: Object.fromEntries }) });
  } catch (error) {
    console.error('Photo processing failed', error);
    self.postMessage({ id, error: 'Photo processing could not finish. Please try again.' });
  } finally {
    result?.destroy();
    for (const input of inputs) input?.destroy?.();
  }
});
