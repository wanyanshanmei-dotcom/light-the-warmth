const palette = Array.from({ length: 64 }, (_, index) => {
  const tone = (index / 63) ** 1.18;
  return `rgb(${Math.round(32 + tone * 164)} ${Math.round(33 + tone * 148)} ${Math.round(28 + tone * 122)})`;
});

const lightPalette = Array.from({ length: 64 }, (_, index) => {
  const tone = (index / 63) ** 0.87;
  return `rgb(${Math.round(62 + tone * 191)} ${Math.round(47 + tone * 175)} ${Math.round(33 + tone * 153)})`;
});

const softLightPalette = Array.from({ length: 64 }, (_, index) => {
  const tone = (index / 63) ** 1.05;
  return `rgb(${Math.round(47 + tone * 155)} ${Math.round(40 + tone * 129)} ${Math.round(32 + tone * 100)})`;
});

const paletteIndex = tone => Math.round(tone * 63);

function displayTone(artwork, point) {
  if (Number.isFinite(point.f)) return point.t * (0.13 + 0.87 * point.f);
  // This falloff guides attention to the dog's face in the exhibition image.
  const distance = artwork.isExample ? Math.hypot((point.x - 0.32) / 0.43, (point.y - 0.48) / 0.72) : 0;
  const falloff = Math.max(0, Math.min(1, (distance - 0.62) / 0.70));
  return point.t * (1 - falloff * 0.60);
}

const subjectScale = point => 0.48 + 0.52 * (point.f ?? 1);

function makeGlow() {
  const stamp = document.createElement('canvas');
  stamp.width = stamp.height = 80;
  const context = stamp.getContext('2d');
  const glow = context.createRadialGradient(40, 40, 0, 40, 40, 40);
  glow.addColorStop(0, '#f8c989c4');
  glow.addColorStop(0.22, '#e8af6269');
  glow.addColorStop(1, '#df9d5800');
  context.fillStyle = glow;
  context.fillRect(0, 0, 80, 80);
  return stamp;
}

function paintDot(context, x, y, radius, color) {
  context.fillStyle = color;
  context.beginPath();
  context.arc(x, y, radius, 0, Math.PI * 2);
  context.fill();
}

export async function loadExample() {
  const response = await fetch(new URL('assets/family-dog-points.json', document.baseURI));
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

export function drawArtwork(canvas, artwork, lighting = 'memory') {
  const scale = 1600 / Math.max(artwork.width, artwork.height);
  const width = Math.max(1, Math.round(artwork.width * scale));
  const height = Math.max(1, Math.round(artwork.height * scale));
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  const spacing = Math.sqrt(width * height / artwork.points.length);
  const dotScale = Math.min(spacing, 13.5);
  const allLit = lighting === 'all';
  const pointPalette = allLit ? softLightPalette : lighting === 'tonal' ? lightPalette : palette;

  context.fillStyle = '#0d0f0c';
  context.fillRect(0, 0, width, height);
  if (allLit) {
    const stamp = makeGlow();
    // Keep the halo close to each dot so nearby lights do not form an amber wash.
    for (const point of artwork.points) {
      const tone = displayTone(artwork, point);
      const radius = Math.min(12, dotScale * (0.38 + tone * 0.60)) * subjectScale(point);
      context.globalAlpha = (0.025 + tone * 0.105) * (0.20 + 0.80 * (point.f ?? 1));
      context.drawImage(stamp, point.x * width - radius, point.y * height - radius, radius * 2, radius * 2);
    }
    context.globalAlpha = 1;
  }
  for (const point of artwork.points) {
    const tone = displayTone(artwork, point);
    const radius = dotScale * (0.19 + tone * 0.31) * subjectScale(point);
    paintDot(context, point.x * width, point.y * height, radius, pointPalette[paletteIndex(tone)]);
  }

  if (lighting !== 'memory') return;
  const points = artwork.memories.map(memory => artwork.points[memory.point]);
  if (!points.length) return;

  const stamp = makeGlow();
  // Compress halo overlap as the number of saved memories grows.
  const glowStrength = Math.min(1, Math.sqrt(32 / points.length));
  const radius = Math.max(4, Math.min(42, Math.max(14, spacing * 4)) * glowStrength);
  const coreRadius = Math.max(2, dotScale * 0.49);
  for (const point of points) {
    const x = point.x * width;
    const y = point.y * height;
    context.globalAlpha = glowStrength;
    context.drawImage(stamp, x - radius, y - radius, radius * 2, radius * 2);
  }
  context.globalAlpha = 1;
  for (const point of points) {
    const denseLight = displayTone(artwork, point) * (1 - glowStrength) + glowStrength;
    paintDot(context, point.x * width, point.y * height, coreRadius, lightPalette[paletteIndex(denseLight)]);
  }
}
