import { createArtworkPreview, loadExample } from './artwork.js?v=diary';

export function orderLightingPoints(artwork) {
  const { points } = artwork;
  return points.map((_, index) => index).sort((first, second) =>
    points[first].x - points[second].x || points[first].y - points[second].y || first - second
  );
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
