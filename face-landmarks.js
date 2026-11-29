// YuNet output layout follows OpenCV's FaceDetectorYN: two eyes, nose and mouth corners.
const STRIDES = [8, 16, 32];
const SCORE_THRESHOLD = 0.78;
const OVERLAP_THRESHOLD = 0.3;
const MAX_FACES = 24;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

function prepareInput({ width, height, data }, side) {
  const scale = Math.min(2, side / Math.max(width, height));
  const frameWidth = Math.max(1, Math.round(width * scale));
  const frameHeight = Math.max(1, Math.round(height * scale));
  const tensorWidth = Math.ceil(frameWidth / 32) * 32;
  const tensorHeight = Math.ceil(frameHeight / 32) * 32;
  const inputPlaneSize = tensorWidth * tensorHeight;
  const values = new Float32Array(inputPlaneSize * 3);

  // Preserve the photo's aspect ratio and pad to the model's deepest stride.
  for (let y = 0; y < frameHeight; y += 1) {
    const sourceY = clamp((y + 0.5) * height / frameHeight - 0.5, 0, height - 1);
    const y0 = Math.floor(sourceY);
    const y1 = Math.min(height - 1, y0 + 1);
    const vertical = sourceY - y0;
    for (let x = 0; x < frameWidth; x += 1) {
      const sourceX = clamp((x + 0.5) * width / frameWidth - 0.5, 0, width - 1);
      const x0 = Math.floor(sourceX);
      const x1 = Math.min(width - 1, x0 + 1);
      const horizontal = sourceX - x0;
      const a = (y0 * width + x0) * 4;
      const b = (y0 * width + x1) * 4;
      const c = (y1 * width + x0) * 4;
      const d = (y1 * width + x1) * 4;
      const topLeftWeight = (1 - horizontal) * (1 - vertical) * data[a + 3] / 255;
      const topRightWeight = horizontal * (1 - vertical) * data[b + 3] / 255;
      const bottomLeftWeight = (1 - horizontal) * vertical * data[c + 3] / 255;
      const bottomRightWeight = horizontal * vertical * data[d + 3] / 255;
      for (let channel = 0; channel < 3; channel += 1) {
        const color = 2 - channel;
        values[channel * inputPlaneSize + y * tensorWidth + x] = (
          data[a + color] * topLeftWeight + data[b + color] * topRightWeight
          + data[c + color] * bottomLeftWeight + data[d + color] * bottomRightWeight
        );
      }
    }
  }
  return { values, frameWidth, frameHeight, tensorWidth, tensorHeight };
}

function overlap(a, b) {
  const width = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const height = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  const intersection = width * height;
  return intersection / (a.width * a.height + b.width * b.height - intersection);
}

function decode(result, { frameWidth, frameHeight, tensorWidth, tensorHeight }) {
  const candidates = [];
  for (const stride of STRIDES) {
    const columns = tensorWidth / stride;
    const total = columns * tensorHeight / stride;
    const cls = result[`cls_${stride}`].data;
    const obj = result[`obj_${stride}`].data;
    const bbox = result[`bbox_${stride}`].data;
    const landmarks = result[`kps_${stride}`].data;
    for (let index = 0; index < total; index += 1) {
      const score = Math.sqrt(clamp(cls[index], 0, 1) * clamp(obj[index], 0, 1));
      if (!(score >= SCORE_THRESHOLD)) continue;
      const col = index % columns;
      const row = Math.floor(index / columns);
      const centerX = (col + bbox[index * 4]) * stride / frameWidth;
      const centerY = (row + bbox[index * 4 + 1]) * stride / frameHeight;
      const width = Math.exp(bbox[index * 4 + 2]) * stride / frameWidth;
      const height = Math.exp(bbox[index * 4 + 3]) * stride / frameHeight;
      if (![centerX, centerY, width, height].every(Number.isFinite) || width <= 0 || height <= 0
        || centerX < 0 || centerX > 1 || centerY < 0 || centerY > 1) continue;
      const features = Array.from({ length: 5 }, (_, feature) => ({
        x: clamp((col + landmarks[index * 10 + feature * 2]) * stride / frameWidth, 0, 1),
        y: clamp((row + landmarks[index * 10 + feature * 2 + 1]) * stride / frameHeight, 0, 1),
      }));
      if (!features.every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y))) continue;
      const [rightEye, leftEye, nose, rightMouth, leftMouth] = features;
      const left = Math.max(0, centerX - width / 2);
      const top = Math.max(0, centerY - height / 2);
      candidates.push({
        x: left,
        y: top,
        width: Math.min(1, centerX + width / 2) - left,
        height: Math.min(1, centerY + height / 2) - top,
        score,
        eyes: [rightEye, leftEye], nose, mouth: [rightMouth, leftMouth],
      });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  const faces = [];
  for (const face of candidates) {
    if (faces.some(selected => overlap(face, selected) >= OVERLAP_THRESHOLD)) continue;
    faces.push(face);
    if (faces.length === MAX_FACES) break;
  }
  return faces;
}

export async function detectFaceLandmarks(pixels, { ort, session }) {
  for (const side of [640, 384]) {
    const input = prepareInput(pixels, side);
    const tensor = new ort.Tensor('float32', input.values, [1, 3, input.tensorHeight, input.tensorWidth]);
    const result = await session.run({ [session.inputNames[0]]: tensor });
    const faces = decode(result, input);
    if (faces.length) return faces;
  }
  return [];
}
