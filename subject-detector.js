// YOLOX Nano COCO output describes object boxes. Foreground models still trace the pixels.
const SIDE = 416;
const STRIDES = [8, 16, 32];
const BOX_FIELDS = 85;
const PERSON_SCORE = 0.40;
const ANIMAL_SCORE = 0.30;
const MAX_OVERLAP = 0.45;

function overlap(first, second) {
  const width = Math.max(0, Math.min(first.right, second.right) - Math.max(first.left, second.left));
  const height = Math.max(0, Math.min(first.bottom, second.bottom) - Math.max(first.top, second.top));
  const intersection = width * height;
  return intersection / (first.area + second.area - intersection);
}

function decodeSubjects(output, scaledWidth, scaledHeight) {
  const { data, dims } = output;
  const rows = STRIDES.reduce((count, stride) => count + (SIDE / stride) ** 2, 0);
  if (dims.length !== 3 || dims[1] !== rows || dims[2] !== BOX_FIELDS) {
    throw new Error('Unexpected subject detector output.');
  }
  const candidates = [];
  let offset = 0;
  for (const stride of STRIDES) {
    const grid = SIDE / stride;
    for (let row = 0; row < grid; row += 1) {
      for (let column = 0; column < grid; column += 1, offset += BOX_FIELDS) {
        const objectness = data[offset + 4];
        if (objectness < ANIMAL_SCORE) continue;
        let category = 0;
        let confidence = data[offset + 5];
        for (let index = 1; index < 80; index += 1) {
          const value = data[offset + 5 + index];
          if (value > confidence) {
            confidence = value;
            category = index;
          }
        }
        // The COCO animal classes span bird through giraffe.
        const person = category === 0;
        if (!person && (category < 14 || category > 23)) continue;
        const score = objectness * confidence;
        if (score < (person ? PERSON_SCORE : ANIMAL_SCORE)) continue;
        const x = (data[offset] + column) * stride;
        const y = (data[offset + 1] + row) * stride;
        const halfWidth = Math.exp(data[offset + 2]) * stride / 2;
        const halfHeight = Math.exp(data[offset + 3]) * stride / 2;
        const left = Math.max(0, (x - halfWidth) / scaledWidth);
        const top = Math.max(0, (y - halfHeight) / scaledHeight);
        const right = Math.min(1, (x + halfWidth) / scaledWidth);
        const bottom = Math.min(1, (y + halfHeight) / scaledHeight);
        const area = (right - left) * (bottom - top);
        if (right <= left || bottom <= top || !(area >= 0.003)) continue;
        candidates.push({ person, mammal: category >= 15, score, left, top, right, bottom, area });
      }
    }
  }
  const people = [];
  const animals = [];
  for (const box of candidates.sort((first, second) => second.score - first.score)) {
    const group = box.person ? people : animals;
    if (!group.some(other => overlap(box, other) > MAX_OVERLAP)) group.push(box);
  }
  return { people, animals };
}

export async function detectSubjects(pixels, { ort, session }, resize) {
  const { width, height, data } = pixels;
  const scale = SIDE / Math.max(width, height);
  const scaledWidth = Math.max(1, Math.floor(width * scale));
  const scaledHeight = Math.max(1, Math.floor(height * scale));
  const rgba = resize(data, width, height, scaledWidth, scaledHeight, 4);
  const plane = SIDE * SIDE;
  // This export expects BGR in 0–255 and bottom/right padding of 114.
  const values = new Float32Array(3 * plane).fill(114);
  for (let y = 0; y < scaledHeight; y += 1) {
    for (let x = 0; x < scaledWidth; x += 1) {
      const source = (y * scaledWidth + x) * 4;
      const target = y * SIDE + x;
      const alpha = rgba[source + 3] / 255;
      for (let channel = 0; channel < 3; channel += 1) {
        values[channel * plane + target] = rgba[source + 2 - channel] * alpha + 114 * (1 - alpha);
      }
    }
  }
  const tensor = new ort.Tensor('float32', values, [1, 3, SIDE, SIDE]);
  const outputs = await session.run({ [session.inputNames[0]]: tensor });
  return decodeSubjects(outputs[session.outputNames[0]], width * scale, height * scale);
}

export function matchHumanFaces(faces, { people, animals }, { width, height }) {
  const matched = new Set();
  return faces.filter(face => {
    const x = face.x + face.width / 2;
    const y = face.y + face.height / 2;
    const inside = box => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
    if (animals.some(inside)) return false;
    // Very narrow predicted pairs on side profiles can both represent the same eye.
    const [first, second] = face.eyes;
    const eyeSpan = Math.hypot((first.x - second.x) * width, (first.y - second.y) * height);
    if (eyeSpan < 0.20 * face.width * width) return false;
    const box = people.find(inside);
    if (!box || matched.has(box)) return false;
    matched.add(box);
    return true;
  });
}
