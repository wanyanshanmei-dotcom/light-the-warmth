import { getForeground } from './foreground.js';

const MAX_IMAGE_SIDE = 480;
const POINT_COUNT = 5200;
const SUBJECT_POINT_COUNT = 3600;
const CANDIDATE_COUNT = 26000;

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
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;

    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("Photo processing is unavailable in this browser.");
    context.imageSmoothingQuality = "high";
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
    const red = data[offset];
    const green = data[offset + 1];
    const blue = data[offset + 2];
    const alpha = data[offset + 3] / 255;
    tones[i] = (0.2126 * red + 0.7152 * green + 0.0722 * blue) * alpha / 255;
  }
  return tones;
}

function edgeMagnitudes(width, height, tones) {
  const magnitudes = new Float32Array(tones.length);
  let maximum = 0;
  for (let row = 0; row < height; row += 1) {
    const above = Math.max(0, row - 1) * width;
    const middle = row * width;
    const below = Math.min(height - 1, row + 1) * width;
    for (let column = 0; column < width; column += 1) {
      const left = Math.max(0, column - 1);
      const right = Math.min(width - 1, column + 1);
      const sx = tones[above + right] - tones[above + left]
        + 2 * (tones[middle + right] - tones[middle + left])
        + tones[below + right] - tones[below + left];
      const sy = tones[below + left] - tones[above + left]
        + 2 * (tones[below + column] - tones[above + column])
        + tones[below + right] - tones[above + right];
      const magnitude = Math.hypot(sx, sy);
      magnitudes[middle + column] = magnitude;
      maximum = Math.max(maximum, magnitude);
    }
  }
  return { magnitudes, maximum: maximum || 1 };
}

function makePoints(width, height, tones, foreground) {
  const { magnitudes, maximum } = edgeMagnitudes(width, height, tones);
  const random = seededRandom();
  const columns = Math.max(1, Math.round(Math.sqrt(CANDIDATE_COUNT * width / height)));
  const rows = Math.ceil(CANDIDATE_COUNT / columns);
  const candidates = [];

  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < columns; col += 1) {
      // Jittered cells limit clumping and preserve the photograph's proportions.
      const x = (col + 0.15 + random() * 0.7) / columns;
      const y = (row + 0.15 + random() * 0.7) / rows;
      const px = Math.floor(x * width);
      const py = Math.floor(y * height);
      const index = py * width + px;
      const t = tones[index];
      const edge = magnitudes[index] / maximum;
      const f = foreground?.[index];
      // Adapt the course notebook's Sobel/brightness field for light dots on a dark surface.
      // A small background weight still leaves places for memories outside the subject.
      const weight = (0.12 + 0.20 * t + 1.8 * edge ** 0.7)
        * (f === undefined ? 1 : 0.065 + 0.935 * f ** 1.3);
      const priority = -Math.log1p(-random()) / weight;
      candidates.push({ x, y, t, f, priority });
    }
  }

  candidates.sort((a, b) => a.priority - b.priority);
  const count = foreground ? SUBJECT_POINT_COUNT : POINT_COUNT;
  const points = candidates.slice(0, count).map(({ x, y, t, f }) => f === undefined ? { x, y, t } : { x, y, t, f });
  // Freeze the selected points in reading order so their array indices can serve as stable IDs.
  points.sort((a, b) => a.y - b.y || a.x - b.x);
  return points;
}

/** Convert a browser-decodable photograph to normalized stipple points.
 * Dimensions preserve the source aspect ratio. Each point has normalized x and y and a source
 * luminance t from 0 (black) to 1 (white). A focused photo also stores a soft foreground weight f.
 * Persist the returned points with their array indices.
 */
export async function samplePhoto(blob, { focusSubject = false } = {}) {
  const pixels = await readPixels(blob);
  const foreground = focusSubject ? await getForeground(pixels).catch(() => null) : null;
  return samplePixels(pixels, foreground);
}

export function samplePixels(pixels, foreground = null) {
  const { width, height } = pixels;
  return { width, height, points: makePoints(width, height, pixelTones(pixels), foreground) };
}
