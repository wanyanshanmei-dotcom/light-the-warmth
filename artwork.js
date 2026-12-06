const palette = Array.from({ length: 64 }, (_, index) => {
  const tone = (index / 63) ** 1.18;
  return `rgb(${Math.round(32 + tone * 164)} ${Math.round(33 + tone * 148)} ${Math.round(28 + tone * 122)})`;
});

const lightPalette = Array.from({ length: 64 }, (_, index) => {
  const tone = (index / 63) ** 0.87;
  return `rgb(${Math.round(62 + tone * 191)} ${Math.round(47 + tone * 175)} ${Math.round(33 + tone * 153)})`;
});

const paletteIndex = tone => Math.round(tone * 63);

const stipplePalette = Array.from({ length: 64 }, (_, index) => {
  const tone = index / 63;
  return `rgb(${Math.round(50 + tone * 132)} ${Math.round(44 + tone * 119)} ${Math.round(35 + tone * 101)})`;
});

function drawToneField(context, field, width, height) {
  const layer = document.createElement('canvas');
  layer.width = field.width;
  layer.height = field.height;
  const layerContext = layer.getContext('2d');
  const image = layerContext.createImageData(field.width, field.height);
  const values = atob(field.data);
  for (let index = 0; index < field.width * field.height; index += 1) {
    image.data[index * 4] = 23 + values.charCodeAt(index * 3) * 141 / 255;
    image.data[index * 4 + 1] = 19 + values.charCodeAt(index * 3 + 1) * 122 / 255;
    image.data[index * 4 + 2] = 16 + values.charCodeAt(index * 3 + 2) * 103 / 255;
    image.data[index * 4 + 3] = 255;
  }
  layerContext.putImageData(image, 0, 0);
  context.imageSmoothingQuality = 'high';
  context.drawImage(layer, 0, 0, width, height);
}

function displayTone(artwork, point) {
  // The exhibition layout was already graded for the family photograph.
  if (!artwork.isExample && Number.isFinite(point.f)) return point.t * (0.07 + 0.93 * point.f);
  if (Number.isFinite(point.f)) return point.t * (0.13 + 0.87 * point.f);
  const distance = artwork.isExample ? Math.hypot((point.x - 0.32) / 0.43, (point.y - 0.48) / 0.72) : 0;
  const falloff = Math.max(0, Math.min(1, (distance - 0.62) / 0.70));
  return point.t * (1 - falloff * 0.60);
}

let glowStamp;

function makeGlow() {
  if (glowStamp) return glowStamp;
  const stamp = document.createElement('canvas');
  stamp.width = stamp.height = 80;
  const context = stamp.getContext('2d');
  const glow = context.createRadialGradient(40, 40, 0, 40, 40, 40);
  glow.addColorStop(0, '#f8c989c4');
  glow.addColorStop(0.22, '#e8af6269');
  glow.addColorStop(1, '#df9d5800');
  context.fillStyle = glow;
  context.fillRect(0, 0, 80, 80);
  glowStamp = stamp;
  return glowStamp;
}

function paintDot(context, x, y, radius, color) {
  context.fillStyle = color;
  context.beginPath();
  context.arc(x, y, radius, 0, Math.PI * 2);
  context.fill();
}

function drawInkPortrait(context, artwork, width, height, spacing) {
  context.fillStyle = '#f4ecdf';
  context.fillRect(0, 0, width, height);
  const dotScale = Math.max(2.5, Math.min(spacing, 17));
  for (const point of artwork.points) {
    const ink = (1 - point.t) * (0.035 + 0.965 * (point.f ?? 1));
    context.globalAlpha = 0.10 + 0.88 * ink ** 0.58;
    const radius = dotScale * (0.072 + 0.17 * ink ** 0.87) * (point.r ?? 1);
    paintDot(context, point.x * width, point.y * height, radius, '#332417');
  }
  context.globalAlpha = 1;
}

export async function loadExample(source = new URL('assets/family-dog-points.json', document.baseURI)) {
  const response = await fetch(source);
  if (!response.ok) throw new Error('The example photograph could not be loaded.');
  const sampled = await response.json();
  return {
    ...sampled,
    isExample: true,
    memories: [{
      id: 'demo',
      point: nearestPoint(sampled, 0.435, 0.535),
      text: 'This light is a demonstration. A memory can hold another photograph, a few words, or both.',
      photo: null,
    }],
  };
}

export function nearestPoint(artwork, x, y) {
  let index = 0;
  let distance = Infinity;
  artwork.points.forEach((point, candidate) => {
    const delta = ((point.x - x) * artwork.width) ** 2 + ((point.y - y) * artwork.height) ** 2;
    if (delta < distance) {
      distance = delta;
      index = candidate;
    }
  });
  return index;
}

export function pointInPhoto(artwork, point) {
  if (!artwork.frame) return point;
  const { left, top, right, bottom } = artwork.crop;
  return { x: left + point.x * (right - left), y: top + point.y * (bottom - top) };
}

export function drawArtwork(canvas, artwork, {
  litPoints = artwork.memories.map(memory => artwork.points[memory.point]),
  dotOpacity = 1,
} = {}) {
  const scale = 1600 / Math.max(artwork.width, artwork.height);
  const width = Math.max(1, Math.round(artwork.width * scale));
  const height = Math.max(1, Math.round(artwork.height * scale));
  const frame = artwork.frame;
  const frameScale = frame ? 1600 / Math.max(frame.width, frame.height) : 1;
  canvas.width = frame ? Math.max(1, Math.round(frame.width * frameScale)) : width;
  canvas.height = frame ? Math.max(1, Math.round(frame.height * frameScale)) : height;
  const context = canvas.getContext('2d');
  if (frame) {
    const { left, top, right, bottom } = artwork.crop;
    context.fillStyle = '#f4ecdf';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.save();
    context.translate(left * canvas.width, top * canvas.height);
    context.scale((right - left) * canvas.width / width, (bottom - top) * canvas.height / height);
    context.beginPath();
    context.rect(0, 0, width, height);
    context.clip();
  }
  drawArtworkArea(context, artwork, width, height, litPoints, dotOpacity);
  if (frame) context.restore();
}

function drawArtworkArea(context, artwork, width, height, litPoints, dotOpacity) {
  const spacing = Math.sqrt(width * height / artwork.points.length);
  const dotScale = Math.min(spacing, 13.5);
  if (artwork.style === 'ink') {
    drawInkPortrait(context, artwork, width, height, spacing);
    drawMemoryLights(context, artwork, litPoints, width, height, spacing, dotScale);
    return;
  }
  const focused = !artwork.isExample && Number.isFinite(artwork.points[0]?.f);
  const hasToneField = !!artwork.toneField;
  const cells = 28;
  const occupancy = focused && !hasToneField ? new Uint16Array(cells * cells) : null;
  const cellIndex = ({ x, y }) => Math.min(cells - 1, Math.floor(x * cells))
    + cells * Math.min(cells - 1, Math.floor(y * cells));
  if (occupancy) {
    for (const point of artwork.points) occupancy[cellIndex(point)] += 1;
  }
  const cellArea = width * height / (cells * cells);
  context.fillStyle = '#0d0f0c';
  context.fillRect(0, 0, width, height);
  if (hasToneField) drawToneField(context, artwork.toneField, width, height);
  context.globalAlpha = dotOpacity;
  for (const point of artwork.points) {
    const tone = displayTone(artwork, point);
    const focusScale = (focused ? 0.32 : 0.48) + (focused ? 0.68 : 0.52) * (point.f ?? 1);
    let localScale = dotScale;
    if (occupancy) {
      const localSpacing = Math.sqrt(cellArea / occupancy[cellIndex(point)]);
      localScale = 0.46 * dotScale + 0.54 * Math.min(dotScale, localSpacing);
    }
    const radius = localScale * (hasToneField ? 0.16 + tone * 0.19 : 0.19 + tone * 0.31) * focusScale;
    const colors = hasToneField ? stipplePalette : palette;
    paintDot(context, point.x * width, point.y * height, radius, colors[paletteIndex(tone)]);
  }

  context.globalAlpha = 1;
  drawMemoryLights(context, artwork, litPoints, width, height, spacing, dotScale);
}

export function createArtworkPreview(canvas, artwork) {
  const unlit = document.createElement('canvas');
  drawArtwork(unlit, artwork, { litPoints: [], dotOpacity: 0.3 });
  canvas.width = unlit.width;
  canvas.height = unlit.height;
  const context = canvas.getContext('2d');
  const spacing = Math.sqrt(canvas.width * canvas.height / artwork.points.length);
  const dotScale = Math.min(spacing, 13.5);

  return (litPoints) => {
    context.drawImage(unlit, 0, 0);
    drawMemoryLights(context, artwork, litPoints, canvas.width, canvas.height, spacing, dotScale);
  };
}

function drawMemoryLights(context, artwork, points, width, height, spacing, dotScale) {
  if (!points.length) return;

  const stamp = makeGlow();
  // Small fields of light can overlap, so taper their influence as memories accumulate.
  const lightStrength = 1 / Math.sqrt(1 + (points.length - 1) / 12);
  const radius = Math.min(22, spacing * 1.8) * (0.48 + 0.52 * lightStrength);
  context.globalAlpha = 0.32 * lightStrength;
  for (const point of points) {
    const x = point.x * width;
    const y = point.y * height;
    context.drawImage(stamp, x - radius, y - radius, radius * 2, radius * 2);
  }
  if (artwork.style === 'ink') {
    for (const point of points) {
      const focus = (0.3 + 0.7 * (1 - point.t)) * (0.2 + 0.8 * (point.f ?? 1));
      const x = point.x * width;
      const y = point.y * height;
      const core = Math.max(1.5, dotScale * (0.20 + 0.13 * lightStrength));
      context.globalAlpha = lightStrength + (1 - lightStrength) * 0.63 * focus;
      paintDot(context, x, y, core, '#a25226');
      paintDot(context, x, y, core * 0.52, '#ffe0a4');
    }
    context.globalAlpha = 1;
    return;
  }
  for (const point of points) {
    const tone = displayTone(artwork, point);
    const coreTone = tone * 0.7 + 0.19 + 0.1 * lightStrength;
    const focus = 1 - (1 - lightStrength) * (1 - (point.f ?? 1));
    const coreRadius = Math.max(1.5, dotScale * (0.26 + 0.16 * tone + 0.09 * lightStrength)) * (0.5 + 0.5 * focus);
    context.globalAlpha = (0.46 + 0.48 * lightStrength) * (0.46 + 0.54 * focus);
    paintDot(context, point.x * width, point.y * height, coreRadius, lightPalette[paletteIndex(coreTone)]);
  }
  context.globalAlpha = 1;
}
