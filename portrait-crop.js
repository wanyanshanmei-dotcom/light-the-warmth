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
