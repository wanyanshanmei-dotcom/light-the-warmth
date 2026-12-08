const SIDE = 256;
const mean = [123.675, 116.28, 103.53];
const std = [58.395, 57.12, 57.375];

export function pixelDistance({ width, height }, first, second) {
  return Math.hypot((first.x - second.x) * width, (first.y - second.y) * height);
}

export function pixelLuminance(data, index) {
  return 0.2126 * data[index] + 0.7152 * data[index + 1] + 0.0722 * data[index + 2];
}

export function meanEye(first, second) {
  return { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
}

export function maskBounds(mask, width, height) {
  if (!mask) return null;
  let left = width, top = height, right = -1, bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (mask[y * width + x] < 0.5) continue;
      left = Math.min(x, left);
      top = Math.min(y, top);
      right = Math.max(x, right);
      bottom = Math.max(y, bottom);
    }
  }
  return right < 0 ? null : { left, top, width: right + 1 - left, height: bottom + 1 - top };
}

function peak(data, first, length) {
  let i = first;
  for (let j = first+1; j < first+length; j++) if (data[j] > data[i]) i = j;
  return { coordinate: (i-first)/2, value: data[i] };
}

export function animalInput(pixels, box, { pixelCentered = false } = {}) {
  const { data, width, height } = pixels;
  box ??= {left: 0, top: 0, width, height};
  const span = Math.max(box.width, box.height)*1.25;
  const left = box.left + (box.width-span)/2;
  const top = box.top + (box.height-span)/2;
  const step = span/SIDE;
  const tensor = new Float32Array(3 * SIDE * SIDE);
  const read = (x,y,c) => {
    if (pixelCentered) {
      x = Math.max(0, Math.min(width - 1, x));
      y = Math.max(0, Math.min(height - 1, y));
    }
    if (x < 0 || x >= width || y < 0 || y >= height) return 0;
    const i = (y*width+x)*4;
    const alpha = data[i+3]/255;
    return data[i+c]*alpha+255*(1-alpha);
  };
  const centerOffset = pixelCentered ? (step - 1) / 2 : 0;
  for (let y=0;y<SIDE;y++) {
    const py=top+y*step+centerOffset, y0=Math.floor(py), fy=py-y0;
    for(let x=0;x<SIDE;x++) {
      const px=left+x*step+centerOffset, x0=Math.floor(px), fx=px-x0;
      const inside = !pixelCentered || (px >= -.5 && px < width-.5 && py >= -.5 && py < height-.5);
      for(let c=0;c<3;c++) {
        let value = 0;
        if (inside) {
          const upper = read(x0,y0,c)*(1-fx)+read(x0+1,y0,c)*fx;
          const lower = read(x0,y0+1,c)*(1-fx)+read(x0+1,y0+1,c)*fx;
          value = upper*(1-fy)+lower*fy;
          if (pixelCentered) value = Math.floor(value);
        }
        tensor[c*SIDE*SIDE+y*SIDE+x]=(value-mean[c])/std[c];
      }
    }
  }
  return { tensor, left, top, step };
}

export async function poseAnimal(pixels, { ort, session }, box) {
  const { width, height } = pixels;
  const { tensor, left, top, step } = animalInput(pixels, box);
  const outputs=await session.run({input:new ort.Tensor('float32',tensor,[1,3,SIDE,SIDE])});
  const xx=outputs.simcc_x, yy=outputs.simcc_y;
  return Array.from({length:xx.dims[1]},(_,i)=>{
    const px=peak(xx.data,xx.dims[2]*i,xx.dims[2]);
    const py=peak(yy.data,yy.dims[2]*i,yy.dims[2]);
    return {x:(left+px.coordinate*step)/width, y:(top+py.coordinate*step)/height, score:Math.min(px.value,py.value)};
  });
}

// SimCC peak values are model scores, not probabilities. Use the two-dimensional
// face geometry as a separate check before adding eye highlights.
export function visibleAnimalEyes(pixels, mask, landmarks, {
  minNoseScore = .55, minBestEyeScore = .85, minEyeScore = .57,
} = {}) {
  const {width, height} = pixels;
  if (!mask || landmarks.length < 3) return [];
  const [first, second, nose] = landmarks;
  if (!Number.isFinite(nose.score) || nose.score < minNoseScore || Math.max(first.score, second.score) < minBestEyeScore) return [];
  const valid = eye => Number.isFinite(eye.x) && Number.isFinite(eye.y) && Number.isFinite(eye.score)
    && eye.x >= 0 && eye.x < 1 && eye.y >= 0 && eye.y < 1 && eye.score >= minEyeScore
    && mask[Math.floor(eye.y*height)*width + Math.floor(eye.x*width)] >= .6;
  const dx = (second.x-first.x)*width, dy = (second.y-first.y)*height;
  const eyeSpan = Math.hypot(dx,dy);
  if (!Number.isFinite(eyeSpan) || eyeSpan < 8) return [];
  const offsetX = (nose.x-first.x)*width, offsetY = (nose.y-first.y)*height;
  const projected = (offsetX*dx+offsetY*dy)/eyeSpan**2;
  let hidden = null;
  if (projected < -.07) hidden = first;
  if (projected > 1.07) hidden = second;
  if (Math.abs(dy) < .6*Math.abs(dx)) {
    const left = first.x < second.x ? first : second;
    const right = first.x < second.x ? second : first;
    const tolerance = (right.x-left.x)*.03;
    if (nose.x < left.x-tolerance) hidden = left;
    if (nose.x > right.x+tolerance) hidden = right;
  }
  return [first, second].filter(eye => eye !== hidden && valid(eye)).map(({x,y})=>({x,y}));
}
