const SAM_SIDE = 1024;
const MASK_SIDE = 256;

function pixelBox(pixels, box) {
  return {
    left: Math.max(0, Math.floor(box.left * pixels.width)),
    top: Math.max(0, Math.floor(box.top * pixels.height)),
    right: Math.min(pixels.width, Math.ceil(box.right * pixels.width)),
    bottom: Math.min(pixels.height, Math.ceil(box.bottom * pixels.height)),
  };
}

export function needsPetMaskRefinement(pixels, mask, animal) {
  const box = pixelBox(pixels, animal);
  const area = (box.right - box.left) * (box.bottom - box.top);
  if (area <= 0) return false;

  let covered = 0;
  let minX = box.right;
  let maxX = box.left;
  let minY = box.bottom;
  let maxY = box.top;
  for (let row = box.top; row < box.bottom; row += 1) {
    for (let col = box.left; col < box.right; col += 1) {
      if (mask[row * pixels.width + col] < 0.5) continue;
      covered += 1;
      minX = Math.min(minX, col);
      maxX = Math.max(maxX, col + 1);
      minY = Math.min(minY, row);
      maxY = Math.max(maxY, row + 1);
    }
  }
  if (!covered || covered / area >= 0.65) return false;
  const horizontalGap = Math.max(minX - box.left, box.right - maxX) / (box.right - box.left);
  const verticalGap = Math.max(minY - box.top, box.bottom - maxY) / (box.bottom - box.top);
  // A narrow or irregular animal can naturally occupy little of its box.
  // Retry only when the saliency mask also leaves an entire side unfilled.
  return Math.max(horizontalGap, verticalGap) >= 0.12;
}

function mergeRefinement(pixels, original, logits, animal) {
  const { width, height } = pixels;
  const box = pixelBox(pixels, animal);
  let originalArea = 0;
  let candidateArea = 0;
  let agreement = 0;
  let outside = 0;
  const merged = new Float32Array(original.length);
  const opacity = pixels.data;
  for (let y = 0; y < height; y += 1) {
    const insideY = y >= box.top && y < box.bottom;
    for (let x = 0; x < width; x += 1) {
      const i = y * width + x;
      const previous = original[i];
      const candidate = Math.min(1, Math.max(0, ((1 / (1 + Math.exp(-logits[i]))) - 0.48) / 0.44));
      const refined = candidate * candidate * (3 - 2 * candidate) * opacity[i * 4 + 3] / 255;
      if (previous >= 0.5) originalArea += 1;
      if (refined >= 0.5) {
        candidateArea += 1;
        if (previous >= 0.5) agreement += 1;
        if (!insideY || x < box.left || x >= box.right) outside += 1;
      }
      merged[i] = Math.max(previous, refined);
    }
  }
  const gain = (candidateArea - agreement) / originalArea;
  const preservesSubject = agreement / originalArea >= 0.76;
  const withinBox = outside / candidateArea <= 0.045;
  return preservesSubject && withinBox && gain >= 0.12 && gain <= 0.50 ? merged : original;
}

export async function refinePetMask(pixels, mask, box, { ort, encoder, decoder }) {
  const { data, width, height } = pixels;
  // This export handles normalization, aspect-preserving resize and padding.
  const rgb = new Float32Array(width * height * 3);
  for (let i = 0; i < rgb.length / 3; i += 1) {
    const opacity = data[i * 4 + 3] / 255;
    for (let channel = 0; channel < 3; channel += 1) {
      rgb[i * 3 + channel] = opacity * data[i * 4 + channel] + (1 - opacity) * 255;
    }
  }
  const tensor = (values, shape) => new ort.Tensor('float32', Float32Array.from(values), shape);
  const { image_embeddings } = await encoder.run({
    input_image: new ort.Tensor('float32', rgb, [height, width, 3]),
  });
  const scale = SAM_SIDE / Math.max(width, height);
  const scaledWidth = Math.round(width * scale);
  const scaledHeight = Math.round(height * scale);
  const { masks, iou_predictions } = await decoder.run({
    image_embeddings,
    point_coords: tensor([box.left * scaledWidth, box.top * scaledHeight, box.right * scaledWidth, box.bottom * scaledHeight], [1, 2, 2]),
    point_labels: tensor([2, 3], [1, 2]),
    mask_input: new ort.Tensor('float32', new Float32Array(MASK_SIDE ** 2), [1, 1, MASK_SIDE, MASK_SIDE]),
    has_mask_input: tensor([0], [1]),
    orig_im_size: tensor([height, width], [2]),
  });
  // SAM's single-object mask is the first result for a box prompt.
  if (iou_predictions.data[0] < 0.92 || masks.dims.at(-2) !== height || masks.dims.at(-1) !== width) return mask;
  return mergeRefinement(pixels, mask, masks.data.subarray(0, width * height), box);
}

const mobileSamSource = 'https://huggingface.co/Acly/MobileSAM/resolve/0d3b403339b4674a82493d5e97964dd78089ddc8/';
const mobileSamWeights = [
  ['mobile_sam_image_encoder.onnx', '580f5fb648ea1062c0aabc26217aed56921985f03f0cbbd852bba81d760cc749'],
  ['sam_mask_decoder_multi.onnx', '8976b90a87ba50a6a72217a5ff994f7d25ce16f2229fcc1ed259e1294c622ffe'],
];

let sessions;

async function fetchVerifiedWeights([file, checksum]) {
  const response = await fetch(new URL(file, mobileSamSource), {
    signal: AbortSignal.timeout(90000), credentials: 'omit', referrerPolicy: 'no-referrer',
  });
  if (!response.ok) throw new Error('Could not download the mask refinement model.');
  const bytes = await response.arrayBuffer();
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const actual = Array.from(digest, value => value.toString(16).padStart(2, '0')).join('');
  if (actual !== checksum) throw new Error('The mask refinement model did not match its published checksum.');
  return new Uint8Array(bytes);
}

export async function improvePetMask(pixels, mask, object, loadRuntime) {
  if (!needsPetMaskRefinement(pixels, mask, object)) return mask;
  try {
    const ort = await loadRuntime();
    sessions ??= Promise.all(mobileSamWeights.map(async weight => ort.InferenceSession.create(
      await fetchVerifiedWeights(weight), { executionProviders: ['wasm'] },
    ))).catch(error => {
      sessions = undefined;
      throw error;
    });
    const [encoder, decoder] = await sessions;
    return await refinePetMask(pixels, mask, object, { ort, encoder, decoder });
  } catch {
    return mask;
  }
}
