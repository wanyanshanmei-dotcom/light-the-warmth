import { drawArtwork, loadExample } from './artwork.js';

const canvas = document.querySelector('#cover-canvas');
const lights = document.querySelector('#cover-lights');
const controls = document.querySelector('#lighting-controls');
const position = document.querySelector('#lighting-position');
const count = document.querySelector('#lighting-count');
const numberFormat = new Intl.NumberFormat('en-US');

try {
  const artwork = await loadExample();
  const orderedPoints = [...artwork.points].sort((left, right) => left.x - right.x);
  drawArtwork(canvas, artwork, { litPoints: [], dotOpacity: 0.3 });
  drawArtwork(lights, artwork, { litPoints: orderedPoints });

  function updateLighting() {
    const edge = position.valueAsNumber / Number(position.max);
    const firstUnlit = orderedPoints.findIndex(point => point.x > edge);
    const litCount = firstUnlit === -1 ? orderedPoints.length : firstUnlit;
    const description = `${numberFormat.format(litCount)} ${litCount === 1 ? 'memory' : 'memories'} lit`;
    lights.style.clipPath = `inset(0 ${(1 - edge) * 100}% 0 0)`;
    count.value = description;
    position.setAttribute('aria-valuetext', description);
  }

  updateLighting();
  position.addEventListener('input', updateLighting);
  position.addEventListener('keydown', event => {
    const backward = event.key === 'ArrowLeft' || event.key === 'ArrowDown';
    const forward = event.key === 'ArrowRight' || event.key === 'ArrowUp';
    if (!backward && !forward) return;

    event.preventDefault();
    const limit = Number(position.max);
    const step = limit / 100;
    const next = position.valueAsNumber + (forward ? step : -step);
    position.valueAsNumber = Math.max(0, Math.min(limit, next));
    updateLighting();
  });
  controls.hidden = false;
} catch (error) {
  console.error(error);
  lights.hidden = true;
  const message = document.createElement('p');
  message.className = 'cover-error';
  message.textContent = 'The example image could not be loaded.';
  canvas.replaceWith(message);
}
