import { poseAnimal, visibleAnimalEyes } from './animal-landmarks.js';

function maskConfidence(mask, { width, height }, { x, y }) {
  return mask[Math.floor(y * height) * width + Math.floor(x * width)];
}

function pointDistance({ width, height }, first, second) {
  return Math.hypot((first.x - second.x) * width, (first.y - second.y) * height);
}

function meanLuminance({ data, width, height }, eye, radius) {
  const cx = Math.floor(eye.x * width);
  const cy = Math.floor(eye.y * height);
  let total = 0;
  let samples = 0;
  for (let y = Math.max(0, cy - radius); y <= Math.min(height - 1, cy + radius); y++) {
    for (let x = Math.max(0, cx - radius); x <= Math.min(width - 1, cx + radius); x++) {
      const i = (y * width + x) * 4;
      total += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      samples++;
    }
  }
  return samples ? total / samples : 255;
}

function liftShadows(pixels) {
  const data = new Uint8ClampedArray(pixels.data);
  const tones = Uint8ClampedArray.from({ length: 256 }, (_, tone) => 255 * (tone / 255) ** 0.65);
  for (let i = 0; i < data.length; i += 4) {
    for (let channel = 0; channel < 3; channel++) data[i + channel] = tones[data[i + channel]];
  }
  return { width: pixels.width, height: pixels.height, data };
}

function retainEyeArea(pixels, mask, liftedMask, eye, span) {
  const { width, height } = pixels;
  const cx = eye.x * width;
  const cy = eye.y * height;
  const radius = Math.max(6, 0.19 * span);
  const enriched = mask.slice();
  for (let y = Math.max(0, Math.floor(cy - radius)); y <= Math.min(height - 1, Math.ceil(cy + radius)); y++) {
    for (let x = Math.max(0, Math.floor(cx - radius)); x <= Math.min(width - 1, Math.ceil(cx + radius)); x++) {
      const distance = Math.hypot(cx - x, cy - y) / radius;
      if (distance >= 1) continue;
      const fade = Math.min(1, 2.5 * (1 - distance));
      const i = y * width + x;
      enriched[i] += Math.max(0, 0.9 * liftedMask[i] - mask[i]) * fade;
    }
  }
  return enriched;
}

// Retry only when a well-localized second eye was rejected by the foreground mask.
// Both a new segmentation pass and an independent pose pass must confirm it.
export async function recoverShadowedEye(pixels, mask, bounds, landmarks, eyes, model, inferMask) {
  if (eyes.length !== 1) return null;
  const confirmed = eyes[0];
  const missed = landmarks.slice(0, 2).find(eye => eye.x !== confirmed.x || eye.y !== confirmed.y);
  if (!missed || missed.score < 0.85 || !(missed.x >= 0 && missed.x < 1 && missed.y >= 0 && missed.y < 1)) return null;
  const confidence = maskConfidence(mask, pixels, missed);
  if (confidence < 0.04 || confidence >= 0.6) return null;

  const span = pointDistance(pixels, confirmed, missed);
  if (span < 18) return null;
  const sampleRadius = Math.max(2, Math.round(span * 0.075));
  const shadow = meanLuminance(pixels, missed, sampleRadius);
  const lit = meanLuminance(pixels, confirmed, sampleRadius);
  if (shadow > 45 || shadow >= 0.70 * lit) return null;

  const lifted = liftShadows(pixels);
  const liftedMask = await inferMask(lifted);
  if (!liftedMask || maskConfidence(liftedMask, pixels, missed) < 0.78) return null;
  const strong = { minNoseScore: 0.65, minBestEyeScore: 0.85, minEyeScore: 0.85 };
  if (visibleAnimalEyes(pixels, liftedMask, landmarks, strong).length !== 2) return null;
  const liftedLandmarks = await poseAnimal(lifted, model, bounds);
  const liftedEyes = visibleAnimalEyes(pixels, liftedMask, liftedLandmarks, strong);
  const tolerance = Math.max(6, Math.min(12, 0.08 * span));
  if (liftedEyes.length !== 2 || ![confirmed, missed].every(eye =>
    liftedEyes.some(retry => pointDistance(pixels, eye, retry) <= tolerance))) return null;
  return {
    eyes: [confirmed, { x: missed.x, y: missed.y }],
    mask: retainEyeArea(pixels, mask, liftedMask, missed, span),
  };
}
