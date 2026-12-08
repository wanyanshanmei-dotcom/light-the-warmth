import { animalInput, maskBounds, visibleAnimalEyes } from './animal-landmarks.js?v=simpler-20261208';

const inputSide = 256;
const heatmapSide = 64;
const mirrorOrder = [1, 0, 2];

function mirrorInput(tensor) {
  const mirrored = new Float32Array(tensor.length);
  for (let row = 0; row < tensor.length; row += inputSide) {
    for (let x = 0; x < inputSide; x += 1) {
      mirrored[row + x] = tensor[row + inputSide - 1 - x];
    }
  }
  return mirrored;
}

function decodeEyeHeatmap(original, mirrored, index) {
  const planeSize = heatmapSide ** 2;
  const originalOffset = index * planeSize;
  const mirrorOffset = mirrorOrder[index] * planeSize;
  const valueAt = (x, y) => {
    const row = y * heatmapSide;
    // Match the upstream flip test: reverse the x axis, then shift it one pixel.
    const mirrorX = heatmapSide - Math.max(1, x);
    return (original[originalOffset + row + x] + mirrored[mirrorOffset + row + mirrorX]) / 2;
  };
  let x = 0;
  let y = 0;
  let score = -Infinity;
  for (let row = 0; row < heatmapSide; row += 1) {
    for (let column = 0; column < heatmapSide; column += 1) {
      const value = valueAt(column, row);
      if (value > score) {
        [x, y, score] = [column, row, value];
      }
    }
  }
  const dx = x > 0 && x < heatmapSide - 1 ? Math.sign(valueAt(x + 1, y) - valueAt(x - 1, y)) / 4 : 0;
  const dy = y > 0 && y < heatmapSide - 1 ? Math.sign(valueAt(x, y + 1) - valueAt(x, y - 1)) / 4 : 0;
  return { x: x + dx, y: y + dy, score };
}

export async function refineAnimalEyes(pixels, mask, { ort, session }) {
  const { width, height } = pixels;
  const box = maskBounds(mask, width, height);
  if (!box) return [];
  const { tensor, left, top, step } = animalInput(pixels, box, { pixelCentered: true });
  const run = async input => {
    const { heatmaps } = await session.run({
      input: new ort.Tensor('float32', input, [1, 3, inputSide, inputSide]),
    });
    if (heatmaps?.data.length !== 3 * heatmapSide ** 2) {
      throw new Error('The animal eye refinement model returned an unexpected heatmap size.');
    }
    return heatmaps.data;
  };
  const original = await run(tensor);
  const mirrored = await run(mirrorInput(tensor));
  const heatmapStep = step * inputSide / heatmapSide;
  const landmarks = mirrorOrder.map((_, index) => {
    const point = decodeEyeHeatmap(original, mirrored, index);
    return {
      x: (left + point.x * heatmapStep) / width,
      y: (top + point.y * heatmapStep) / height,
      score: point.score,
    };
  });
  return visibleAnimalEyes(pixels, mask, landmarks, {
    minNoseScore: .25, minBestEyeScore: .35, minEyeScore: .25,
  });
}
