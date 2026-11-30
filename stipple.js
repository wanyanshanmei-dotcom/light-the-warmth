import { getPhotoFocus, SubjectFocusError } from './foreground.js?v=journal-focus';
import * as geometry from './vendor/d3-delaunay.min.js';

const Delaunay = geometry.Delaunay ?? geometry.default?.Delaunay ?? globalThis.d3.Delaunay;
const MAX_IMAGE_SIDE = 640;
const POINT_COUNT = 8500;
const CANDIDATE_COUNT = 52000;
const clamp = value => Math.max(0, Math.min(1, value));

function seededRandom() {
  let state = 0x7f4a7c15;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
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

function pixelTones({ width, height, data }) {
  const tones = new Float32Array(width * height);
  for (let i = 0; i < tones.length; i += 1) {
    const offset = i * 4;
    const alpha = data[offset + 3] / 255;
    const luminance = (0.2126 * data[offset] + 0.7152 * data[offset + 1] + 0.0722 * data[offset + 2]) / 255;
    tones[i] = 1 - alpha * (1 - luminance);
  }
  return tones;
}

function neighborhoodMeans(width, height, tones) {
  const stride = width + 1;
  const sums = new Float64Array(stride * (height + 1));
  for (let y = 0; y < height; y += 1) {
    let row = 0;
    for (let x = 0; x < width; x += 1) {
      row += tones[y * width + x];
      sums[(y + 1) * stride + x + 1] = row + sums[y * stride + x + 1];
    }
  }
  return (x, y, radius) => {
    const left = Math.max(0, x - radius);
    const right = Math.min(width, x + radius + 1);
    const top = Math.max(0, y - radius);
    const bottom = Math.min(height, y + radius + 1);
    return (sums[bottom * stride + right] - sums[bottom * stride + left]
      - sums[top * stride + right] + sums[top * stride + left]) / ((right - left) * (bottom - top));
  };
}

function focusWeight(confidence) {
  const t = clamp((confidence - 0.20) / 0.55);
  return t * t * (3 - 2 * t);
}

function toneBounds(tones, foreground) {
  const histogram = new Uint32Array(256);
  let count = 0;
  for (let i = 0; i < tones.length; i += 1) {
    if (foreground && foreground[i] < 0.5) continue;
    histogram[Math.round(tones[i] * 255)] += 1;
    count += 1;
  }
  function percentile(fraction) {
    let total = 0;
    for (let i = 0; i < histogram.length; i += 1) {
      total += histogram[i];
      if (total >= Math.max(1, count * fraction)) return i / 255;
    }
    return 1;
  }
  const black = Math.min(0.20, percentile(0.03));
  const white = Math.max(0.64, percentile(0.97));
  return { black, white };
}

function featureInfluence(width, height, faces) {
  if (!faces.length) return null;
  const map = new Float32Array(width * height);
  for (const face of faces) {
    const strength = Math.min(1, 0.18 / Math.max(0.04, face.width));
    const marks = [
      ...face.eyes.map(point => ({ point, spreadX: 0.14, spreadY: 0.105, strength: 1 })),
      { point: face.nose, spreadX: 0.12, spreadY: 0.14, strength: 0.72 },
      ...face.mouth.map(point => ({ point, spreadX: 0.18, spreadY: 0.09, strength: 0.82 })),
    ];
    for (const mark of marks) {
      const cx = mark.point.x * width;
      const cy = mark.point.y * height;
      const sx = Math.max(1.5, face.width * width * mark.spreadX);
      const sy = Math.max(1.5, face.height * height * mark.spreadY);
      for (let y = Math.max(0, Math.floor(cy - sy * 2)); y < Math.min(height, cy + sy * 2); y += 1) {
        for (let x = Math.max(0, Math.floor(cx - sx * 2)); x < Math.min(width, cx + sx * 2); x += 1) {
          const distance = ((x - cx) / sx) ** 2 + ((y - cy) / sy) ** 2;
          const i = y * width + x;
          map[i] = Math.max(map[i], Math.exp(-distance / 2) * mark.strength * strength);
        }
      }
    }
  }
  return map;
}

function buildDensity(width, height, tones, foreground, faces) {
  const { black, white } = toneBounds(tones, foreground);
  const means = neighborhoodMeans(width, height, tones);
  const features = featureInfluence(width, height, faces);
  const density = new Float32Array(tones.length);
  const ink = new Float32Array(tones.length);
  const fineRadius = Math.max(1, Math.round(Math.min(width, height) * 0.004));
  const broadRadius = Math.max(fineRadius + 2, Math.round(Math.min(width, height) * 0.022));
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = y * width + x;
      const fine = means(x, y, fineRadius);
      const broad = means(x, y, broadRadius);
      const difference = broad - fine;
      const small = 0.58 * fine + 0.42 * tones[i];
      const feature = features?.[i] ?? 0;
      const shade = clamp((white - small) / (white - black));
      const darkDetail = clamp(4.3 * difference + 1.2 * Math.max(0, fine - tones[i]));
      const lightDetail = clamp(-3.8 * difference + 3.3 * Math.max(0, tones[i] - fine));
      // A compact bright reflection can be important in dark material, such as a dog's eye.
      const nearbyHighlight = Math.max(tones[i],
        tones[y * width + Math.max(0, x - 2)], tones[y * width + Math.min(width - 1, x + 2)],
        tones[Math.max(0, y - 2) * width + x], tones[Math.min(height - 1, y + 2) * width + x]);
      const reflection = clamp((0.38 - broad) / 0.25)
        * clamp((0.65 * nearbyHighlight + 0.35 * fine - broad - 0.055) / 0.19);
      const contrast = clamp(3.2 * Math.abs(difference) + 0.9 * Math.abs(fine - tones[i]));
      const focus = foreground ? focusWeight(foreground[i]) : 1;
      ink[i] = clamp(shade + (0.19 + 0.10 * feature) * darkDetail - 0.28 * lightDetail - 0.62 * reflection);
      // Spend points on actual contrast and dark marks. The landmark neighborhoods
      // have extra sampling room, while bright skin remains mostly paper.
      density[i] = (0.009 + 0.65 * ink[i] ** 1.66 + 0.22 * contrast)
        * (0.055 + 0.945 * focus) ** 2
        * (1 + feature * (0.6 + 2.0 * contrast));
    }
  }
  return { density, ink, features };
}

function selectSites(width, height, density, features, count) {
  const random = seededRandom();
  const columns = Math.max(1, Math.round(Math.sqrt(CANDIDATE_COUNT * width / height)));
  const rows = Math.ceil(CANDIDATE_COUNT / columns);
  const candidates = [];
  const gap = 0.34 * Math.sqrt(width * height / count);
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const x = (column + 0.12 + random() * 0.76) * width / columns;
      const y = (row + 0.12 + random() * 0.76) * height / rows;
      const i = Math.floor(y) * width + Math.floor(x);
      const localGap = gap * (1 - 0.22 * (features?.[i] ?? 0));
      const priority = -Math.log1p(-random()) / density[i];
      candidates.push({ x, y, localGap, priority });
    }
  }
  candidates.sort((a, b) => a.priority - b.priority);
  const bins = new Map();
  const across = Math.ceil(width / gap);
  const sites = [];
  for (const candidate of candidates) {
    const { x, y, localGap } = candidate;
    const cx = Math.floor(x / gap);
    const cy = Math.floor(y / gap);
    let clear = true;
    for (let row = Math.max(0, cy - 1); clear && row <= cy + 1; row += 1) {
      for (let col = Math.max(0, cx - 1); clear && col <= Math.min(across - 1, cx + 1); col += 1) {
        const nearby = bins.get(row * across + col);
        clear = !nearby?.some(other => (
          (x - other.x) ** 2 + (y - other.y) ** 2 < Math.min(localGap, other.localGap) ** 2
        ));
      }
    }
    if (!clear) continue;
    const cell = cy * across + cx;
    if (!bins.has(cell)) bins.set(cell, []);
    bins.get(cell).push(candidate);
    sites.push(x, y);
    if (sites.length === 2 * count) break;
  }
  return Float64Array.from(sites);
}

function relaxSites(sites, width, height, density) {
  if (sites.length < 6) return;
  const diagram = new Delaunay(sites);
  const sums = new Float64Array(sites.length);
  const weights = new Float64Array(sites.length / 2);
  const stride = Math.max(1, Math.ceil(Math.max(width, height) / 360));
  for (let pass = 0; pass < 4; pass += 1) {
    sums.fill(0);
    weights.fill(0);
    const offset = pass % stride;
    let nearest = 0;
    for (let y = offset; y < height; y += stride) {
      if (pass % 2) nearest = 0;
      for (let x = offset; x < width; x += stride) {
        nearest = diagram.find(x + 0.5, y + 0.5, nearest);
        const weight = density[y * width + x];
        weights[nearest] += weight;
        sums[nearest * 2] += (x + 0.5) * weight;
        sums[nearest * 2 + 1] += (y + 0.5) * weight;
      }
    }
    for (let i = 0; i < weights.length; i += 1) {
      if (weights[i] <= 0) continue;
      sites[i * 2] += 0.79 * (sums[i * 2] / weights[i] - sites[i * 2]);
      sites[i * 2 + 1] += 0.79 * (sums[i * 2 + 1] / weights[i] - sites[i * 2 + 1]);
    }
    diagram.update();
  }
}

/** Build a stable set of points for a photograph. Anchors retain original memory positions. */
export function samplePixels(pixels, foreground = null, anchors = [], faces = []) {
  const { width, height } = pixels;
  const tones = pixelTones(pixels);
  const { density, ink, features } = buildDensity(width, height, tones, foreground, faces);
  const fraction = foreground ? foreground.reduce((sum, value) => sum + focusWeight(value), 0) / foreground.length : 1;
  const count = Math.max(1800, Math.round(POINT_COUNT * Math.min(1, 0.49 + fraction)));
  const sites = selectSites(width, height, density, features, count);
  relaxSites(sites, width, height, density);

  function readPoint(x, y) {
    const column = Math.min(width - 1, Math.floor(x * width));
    const row = Math.min(height - 1, Math.floor(y * height));
    const i = row * width + column;
    const point = { x, y, t: 1 - ink[i] };
    if (foreground) point.f = focusWeight(foreground[i]);
    return point;
  }

  const points = [];
  for (let i = 0; i < sites.length; i += 2) {
    const point = readPoint(sites[i] / width, sites[i + 1] / height);
    const strength = (1 - point.t) * (0.035 + 0.965 * (point.f ?? 1));
    if (strength > 0.078) points.push(point);
  }
  // Keep a selectable point even when the entire source is white.
  if (!points.length) points.push(readPoint(0.5, 0.5));
  points.sort((a, b) => a.y - b.y || a.x - b.x);
  for (const { x, y } of anchors) points.push(readPoint(x, y));
  return { width, height, points, style: 'ink' };
}

export async function samplePhoto(blob, { focusSubject = false, anchors = [] } = {}) {
  const pixels = await readPixels(blob);
  if (!focusSubject) return samplePixels(pixels, null, anchors);

  const { mask, faces } = await getPhotoFocus(pixels);
  if (!mask) {
    throw new SubjectFocusError('Subject focus could not separate the subject from the background. Try another photo or turn off Focus on the subject.');
  }
  return samplePixels(pixels, mask, anchors, faces);
}
