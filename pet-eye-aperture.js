/**
 * Detect two narrow dark lid creases near a pet's predicted eye landmarks.
 * An open eye can be small or dark. Only a clearly resolved pair of creases
 * suppresses rendering; ambiguous and single-eye views retain their marks.
 */
const size = 65;
const center = (size - 1) / 2;
const radius = 25;
const contrastFloor = 23;

function sampleLuma(pixels, x, y) {
  const { width, height, data } = pixels;
  x = Math.min(width - 1, Math.max(0, x));
  y = Math.min(height - 1, Math.max(0, y));
  const left = Math.floor(x);
  const top = Math.floor(y);
  const right = Math.min(width - 1, left + 1);
  const bottom = Math.min(height - 1, top + 1);
  const sample = (column, row) => {
    const index = (row * width + column) * 4;
    return 0.2126 * data[index] + 0.7152 * data[index + 1] + 0.0722 * data[index + 2];
  };
  const upper = sample(left, top) * (1 - (x - left)) + sample(right, top) * (x - left);
  const lower = sample(left, bottom) * (1 - (x - left)) + sample(right, bottom) * (x - left);
  return upper * (1 - (y - top)) + lower * (y - top);
}

function boxBlur(source, halfWidth) {
  const side = size + 1;
  const sums = new Float64Array(side * side);
  for (let y = 0; y < size; y += 1) {
    let rowSum = 0;
    for (let x = 0; x < size; x += 1) {
      rowSum += source[y * size + x];
      sums[(y + 1) * side + x + 1] = rowSum + sums[y * side + x + 1];
    }
  }
  return source.map((_, index) => {
    const x = index % size;
    const y = Math.floor(index / size);
    const left = Math.max(0, x - halfWidth);
    const right = Math.min(size, x + halfWidth + 1);
    const top = Math.max(0, y - halfWidth);
    const bottom = Math.min(size, y + halfWidth + 1);
    return (sums[bottom * side + right] - sums[top * side + right]
      - sums[bottom * side + left] + sums[top * side + left]) / ((right - left) * (bottom - top));
  });
}

function eyePatch(pixels, eye, dx, dy) {
  const values = new Float32Array(size * size);
  for (let index = 0; index < values.length; index += 1) {
    const x = index % size - center;
    const y = Math.floor(index / size) - center;
    values[index] = sampleLuma(pixels, eye.x * pixels.width + dx * x - dy * y,
      eye.y * pixels.height + dy * x + dx * y);
  }
  return boxBlur(values, 1);
}

const patchRegion = Array.from({ length: size * size }, (_, index) => ({
  index, distance: Math.hypot(index % size - center, Math.floor(index / size) - center),
})).filter(({ distance }) => distance < radius);

function distanceInside(component, x, y) {
  // A compact iris contains a disk of dark pixels. A thin eyelid crease
  // does not, even when its axis is diagonal or the crease is curved.
  const testRadius = 5;
  for (let row = -testRadius; row <= testRadius; row += 1) {
    for (let column = -testRadius; column <= testRadius; column += 1) {
      if (row ** 2 + column ** 2 <= testRadius ** 2
        && !component.has((y + row) * size + x + column)) return false;
    }
  }
  return true;
}

function creaseAt(values, background, threshold) {
  const dark = new Set(patchRegion.filter(({ index }) => values[index] < threshold).map(({ index }) => index));
  let best = null;
  while (dark.size) {
    const first = dark.values().next().value;
    const component = new Set([first]);
    dark.delete(first);
    let sumX = 0, sumY = 0, xx = 0, yy = 0, xy = 0;
    let closest = Infinity;
    const contrasts = [];
    for (const index of component) {
      const x = index % size;
      const y = Math.floor(index / size);
      closest = Math.min(closest, Math.hypot(x - center, y - center));
      sumX += x;
      sumY += y;
      xx += x * x;
      yy += y * y;
      xy += x * y;
      contrasts.push(background[index] - values[index]);
      for (let row = -1; row <= 1; row += 1) {
        for (let column = -1; column <= 1; column += 1) {
          const neighbor = (y + row) * size + x + column;
          if (dark.delete(neighbor)) component.add(neighbor);
        }
      }
    }
    if (component.size < 20 || closest > 18) continue;
    const sorted = contrasts.sort((a, b) => a - b);
    const contrast = sorted[Math.floor(sorted.length / 2)];
    const strength = contrast * Math.sqrt(component.size) * (1 - closest / 26);
    if (best === null || strength > best.strength) {
      const n = component.size;
      const covX = xx / n - (sumX / n) ** 2;
      const covY = yy / n - (sumY / n) ** 2;
      const covXY = xy / n - sumX * sumY / n ** 2;
      const spread = Math.hypot(covX - covY, 2 * covXY);
      const aspect = Math.sqrt(Math.max(0, covX + covY - spread) / (covX + covY + spread));
      const hasIrisWidth = [...component].some(index => distanceInside(component, index % size, Math.floor(index / size)));
      best = { strength, contrast, aspect, hasIrisWidth };
    }
  }
  return best;
}

export function eyeCreaseEvidence(pixels, eye, dx, dy) {
  const patch = eyePatch(pixels, eye, dx, dy);
  const background = boxBlur(boxBlur(patch, 5), 5);
  const tones = patchRegion.map(({ index }) => patch[index]).sort((a, b) => a - b);
  return [.12, .23].map(fraction => creaseAt(patch, background, tones[Math.floor(tones.length * fraction)]));
}

export function areBothPetEyesClosed(pixels, eyes) {
  if (eyes.length !== 2) return false;
  let dx = (eyes[1].x - eyes[0].x) * pixels.width;
  let dy = (eyes[1].y - eyes[0].y) * pixels.height;
  if (Math.hypot(dx, dy) < 60) return false;
  if (dx < 0) {
    dx = -dx;
    dy = -dy;
  }
  return eyes.every(eye => eyeCreaseEvidence(pixels, eye, dx / 96, dy / 96)
    .every(crease => crease && crease.contrast >= contrastFloor && crease.aspect < .47 && !crease.hasIrisWidth));
}
