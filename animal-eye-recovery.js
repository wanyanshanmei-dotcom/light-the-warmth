import { poseAnimal, visibleAnimalEyes } from './animal-landmarks.js';

function squareBox(box, factor) {
  const span = Math.max(box.width, box.height) * factor;
  return {
    left: box.left + (box.width - span) / 2,
    top: box.top + (box.height - span) / 2,
    width: span,
    height: span,
  };
}

function rotateHalf({ data, width, height }) {
  const rotated = new Uint8ClampedArray(data.length);
  for (let from = 0; from < data.length; from += 4) {
    rotated.set(data.subarray(from, from + 4), data.length - 4 - from);
  }
  return { data: rotated, width, height };
}

function eyeDistance(pixels, first, second) {
  return Math.hypot((first.x - second.x) * pixels.width, (first.y - second.y) * pixels.height);
}

function meanEye(first, second) {
  return { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
}

function hasVisibleDetail(pixels, point, radius) {
  const { data, width, height } = pixels;
  const cx = Math.round(point.x * width);
  const cy = Math.round(point.y * height);
  const tones = [];
  for (let y = Math.max(0, cy - radius); y <= Math.min(height - 1, cy + radius); y += 1) {
    for (let x = Math.max(0, cx - radius); x <= Math.min(width - 1, cx + radius); x += 1) {
      const i = 4 * (y * width + x);
      tones.push(0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]);
    }
  }
  tones.sort((a, b) => a - b);
  return tones[Math.floor(.9 * (tones.length - 1))] - tones[Math.floor(.1 * (tones.length - 1))] >= 12;
}

async function runInvertedView(pixels, model, box) {
  const rotatedBox = {
    ...box,
    left: pixels.width - box.left - box.width,
    top: pixels.height - box.top - box.height,
  };
  const landmarks = await poseAnimal(pixels, model, rotatedBox);
  return landmarks.slice(0, 3).map(({ x, y, score }) => ({ x: 1 - x, y: 1 - y, score }));
}

function fullInvertedPair(pixels, mask, landmarks) {
  if (landmarks.length < 3) return [];
  const [first, second, nose] = landmarks;
  const spread = eyeDistance(pixels, first, second);
  if (spread < 18 || Math.min(first.score, second.score) < .92 || nose.score < .72) return [];
  const midpoint = meanEye(first, second);
  // This branch only rescues an inverted frontal view.
  const vertical = (midpoint.y - nose.y) * pixels.height;
  if (vertical < .18 * spread || vertical > .95 * spread) return [];
  return visibleAnimalEyes(pixels, mask, landmarks).sort((a, b) => a.x - b.x);
}

// Run only after the original view produced no usable eyes. Two crop sizes
// must agree before the inverted pair can guide the portrait.
export async function recoverAnimalEyes(pixels, mask, model, bounds) {
  const rotated = rotateHalf(pixels);
  const inverted = await runInvertedView(rotated, model, bounds);
  const firstPair = fullInvertedPair(pixels, mask, inverted);
  if (firstPair.length !== 2) return [];

  const tightInverted = await runInvertedView(rotated, model, squareBox(bounds, .84));
  const secondPair = fullInvertedPair(pixels, mask, tightInverted);
  const pairSpan = eyeDistance(pixels, firstPair[0], firstPair[1]);
  const tolerance = Math.min(12, Math.max(6, .08 * pairSpan));
  if (secondPair.length !== 2
    || firstPair.some((point, index) => eyeDistance(pixels, point, secondPair[index]) > tolerance)
    || eyeDistance(pixels, inverted[2], tightInverted[2]) > tolerance) return [];

  const eyes = firstPair.map((point, index) => meanEye(point, secondPair[index]));
  const detailRadius = Math.min(8, Math.max(4, Math.round(pairSpan * .07)));
  return eyes.every(eye => hasVisibleDetail(pixels, eye, detailRadius)) ? eyes : [];
}
