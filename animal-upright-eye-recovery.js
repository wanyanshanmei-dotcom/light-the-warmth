import { poseAnimal, visibleAnimalEyes } from './animal-landmarks.js';

function eyeDistance(pixels, first, second) {
  return Math.hypot((first.x - second.x) * pixels.width, (first.y - second.y) * pixels.height);
}

function mirrorHorizontally({ data, width, height }) {
  const mirrored = new Uint8ClampedArray(data.length);
  for (let row = 0; row < height; row += 1) {
    const start = row * width * 4;
    for (let x = 0; x < width; x += 1) {
      const read = start + x * 4;
      mirrored.set(data.subarray(read, read + 4), start + (width - 1 - x) * 4);
    }
  }
  return { width, height, data: mirrored };
}

function uprightEyes(pixels, mask, marks) {
  if (marks.length < 3) return [];
  const [left, right] = marks.slice(0, 2).sort((a, b) => a.x - b.x);
  const nose = marks[2];
  const span = (right.x - left.x) * pixels.width;
  if (span < 18) return [];
  const noseOffset = (nose.x - left.x) / (right.x - left.x);
  const noseDrop = (nose.y - (left.y + right.y) / 2) * pixels.height;
  if (noseDrop < .15 * span) return [];

  if (noseOffset > .12 && noseOffset < .88 && noseDrop <= 1.05 * span) {
    const pair = visibleAnimalEyes(pixels, mask, marks, {
      minNoseScore: .55, minBestEyeScore: .74, minEyeScore: .51,
    });
    return pair.length === 2 ? pair.sort((a, b) => a.x - b.x) : [];
  }
  if (noseOffset < -.07 || noseOffset > 1.07) {
    const profile = visibleAnimalEyes(pixels, mask, marks, {
      minNoseScore: .75, minBestEyeScore: .57, minEyeScore: .57,
    });
    return profile.length === 1 ? profile : [];
  }
  return [];
}

// A smaller crop can expose eyes in a dark face or profile. Require the
// original and mirrored views to agree about both the nose and visible eyes.
export async function recoverUprightEyes(pixels, mask, model, bounds) {
  const factor = .86;
  const crop = {
    left: bounds.left + (1 - factor) * bounds.width / 2,
    top: bounds.top + (1 - factor) * bounds.height / 2,
    width: factor * bounds.width,
    height: factor * bounds.height,
  };
  const original = await poseAnimal(pixels, model, crop);
  const first = uprightEyes(pixels, mask, original);
  if (!first.length) return [];

  const mirroredCrop = { ...crop, left: pixels.width - crop.left - crop.width };
  const mirrored = (await poseAnimal(mirrorHorizontally(pixels), model, mirroredCrop))
    .slice(0, 3).map(point => ({ ...point, x: (pixels.width - 1) / pixels.width - point.x }));
  const second = uprightEyes(pixels, mask, mirrored);
  const tolerance = first.length === 2 ? 15 : 12;
  const noseTolerance = first.length === 2 ? 22 : 15;
  if (first.length !== second.length
    || eyeDistance(pixels, original[2], mirrored[2]) > noseTolerance
    || first.some((eye, index) => eyeDistance(pixels, eye, second[index]) > tolerance)) return [];

  return first.map((eye, index) => ({ x: (eye.x + second[index].x) / 2, y: (eye.y + second[index].y) / 2 }));
}
