// Estimate a half-length portrait using the visible head and torso. All incoming
// boxes are fractions of the working image and all measurements use pixels.
export function selectPortraitCrop({ width, height }, person, face) {
  const imageSide = Math.max(width, height);
  const faceHeight = face.height * height;
  const personHeight = (person.bottom - person.top) * height;
  if (faceHeight > .17 * imageSide || faceHeight < .04 * imageSide
    || personHeight < Math.max(.4 * height, 4 * faceHeight)) return null;

  const faceTop = face.y * height;
  const headTop = Math.min(person.top * height, faceTop - .46 * faceHeight);
  const top = Math.max(0, headTop - .13 * faceHeight);
  const bottom = Math.min(height, person.bottom * height + .04 * faceHeight,
    faceTop + 5.4 * faceHeight);
  const cropHeight = bottom - top;

  // Keep the full horizontal body span, with margin for sleeves and hands.
  const margin = face.width * width * .28;
  const leftEdge = Math.max(0, person.left * width - margin);
  const rightEdge = Math.min(width, person.right * width + margin);
  const cropWidth = Math.min(width, Math.max(.72 * cropHeight, rightEdge - leftEdge));
  if (cropHeight <= 0 || Math.max(cropWidth, cropHeight) > .82 * imageSide) return null;

  const bodyCenter = (person.left + person.right) * width / 2;
  const faceCenter = (face.x + face.width / 2) * width;
  const portraitCenter = .75 * bodyCenter + .25 * faceCenter;
  // A wider photograph can retain some context on its roomier side.
  const context = Math.max(0, Math.min(.07, .14 * (width / height - .5))) * cropWidth;
  const preferredLeft = portraitCenter + Math.min(context, Math.max(-context, width / 2 - portraitCenter))
    - cropWidth / 2;
  const left = Math.min(Math.min(width - cropWidth, leftEdge),
    Math.max(0, rightEdge - cropWidth, preferredLeft));
  return { left: left / width, top: top / height, right: (left + cropWidth) / width,
    bottom: bottom / height };
}

// Check the main subject on the full working photo before throwing away pixels.
export function protectPortraitCrop({ width, height }, crop, person, face, mask) {
  if (!mask) return null;
  const x0 = Math.max(0, Math.floor((person.left - .05) * width));
  const x1 = Math.min(width, Math.ceil((person.right + .05) * width));
  const y0 = Math.max(0, Math.floor((person.top - .05) * height));
  const y1 = Math.min(height, Math.ceil((person.bottom + .05) * height));
  const faceX = Math.min(width - 1, Math.floor((face.x + face.width / 2) * width));
  const faceY = Math.min(height - 1, Math.floor((face.y + face.height / 2) * height));
  if (mask[faceY * width + faceX] < .5) return null;

  let left = x1, top = y1, right = x0, bottom = y0, subjectPixels = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      if (mask[y * width + x] < .5) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x + 1);
      bottom = Math.max(bottom, y + 1);
      subjectPixels += 1;
    }
  }
  if (subjectPixels < width * height * .025) return null;

  const padding = .10 * face.height;
  const guarded = {
    left: Math.max(0, Math.min(crop.left, person.left, left / width - padding * height / width)),
    top: Math.max(0, Math.min(crop.top, person.top, top / height - padding)),
    right: Math.min(1, Math.max(crop.right, person.right, right / width + padding * height / width)),
    bottom: Math.min(1, Math.max(crop.bottom, person.bottom, bottom / height + padding)),
  };
  const longSide = Math.max((guarded.right - guarded.left) * width, (guarded.bottom - guarded.top) * height);
  return longSide <= .87 * Math.max(width, height) ? guarded : null;
}
