import { createArtworkPreview, loadExample } from './artwork.js?v=diary';

export function orderLightingPoints(artwork) {
  const { points } = artwork;
  const leftToRight = (first, second) =>
    points[first].x - points[second].x || points[first].y - points[second].y || first - second;
  const indices = points.map((_, index) => index);
  if (artwork.memoryOrder !== 'eye-first') return indices.sort(leftToRight);

  const priority = ({ e = 0, h = 0 }) => {
    if (e >= 0.24 && h < 0.55) return 0;
    return h < 0.3 ? 1 : 2;
  };
  return indices.sort((first, second) => {
    const a = points[first];
    const b = points[second];
    const firstPriority = priority(a);
    const secondPriority = priority(b);
    if (firstPriority !== secondPriority) return firstPriority - secondPriority;
    if (firstPriority === 0) return b.e - a.e || (a.h ?? 0) - (b.h ?? 0) || leftToRight(first, second);
    if (firstPriority === 2) return a.h - b.h || leftToRight(first, second);
    return leftToRight(first, second);
  });
}

export async function mountLightingPreview({ canvas, slider, output, source }) {
  const artwork = await loadExample(source);
  const ordered = orderLightingPoints(artwork).map(index => artwork.points[index]);
  const paint = createArtworkPreview(canvas, artwork);
  const numberFormat = new Intl.NumberFormat('en-US');
  let frame = null;

  slider.min = '0';
  slider.max = String(ordered.length);
  slider.step = '1';
  slider.value = String(Math.round(ordered.length * 0.3));

  function updateCount() {
    const count = slider.valueAsNumber;
    const description = `${numberFormat.format(count)} ${count === 1 ? 'memory' : 'memories'} lit`;
    output.value = description;
    slider.setAttribute('aria-valuetext', description);
  }

  function changeLighting() {
    updateCount();
    if (frame !== null) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      paint(ordered.slice(0, slider.valueAsNumber));
    });
  }

  slider.addEventListener('input', changeLighting);
  slider.addEventListener('keydown', event => {
    const direction = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.key];
    if (!direction) return;

    event.preventDefault();
    const step = Math.max(1, Math.round(ordered.length / 100));
    slider.value = String(slider.valueAsNumber + direction * step);
    changeLighting();
  });

  paint(ordered.slice(0, slider.valueAsNumber));
  updateCount();
}
