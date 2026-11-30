import { drawArtwork, loadExample } from './artwork.js';

const canvas = document.querySelector('#cover-canvas');
const lights = document.querySelector('#cover-lights');
const playButton = document.querySelector('#play-lighting');
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

try {
  const artwork = await loadExample();
  const orderedPoints = [...artwork.points].sort((left, right) => left.x - right.x);
  const previewCount = Math.round(orderedPoints.length * 0.3);
  const previewEdge = (orderedPoints[previewCount - 1].x + orderedPoints[previewCount].x) / 2;
  drawArtwork(canvas, artwork, { litPoints: [], dotOpacity: 0.3 });
  drawArtwork(lights, artwork, { litPoints: orderedPoints });
  lights.style.clipPath = `inset(0 ${(1 - previewEdge) * 100}% 0 0)`;
  playButton.hidden = false;
  let sweep;
  playButton.addEventListener('click', () => {
    sweep?.cancel();
    lights.style.clipPath = 'inset(0)';
    if (!reducedMotion.matches) {
      sweep = lights.animate([
        { clipPath: 'inset(0 100% 0 0)' },
        { clipPath: 'inset(0 0% 0 0)' },
      ], { duration: 4200, easing: 'linear' });
    }
    playButton.textContent = 'Replay lighting sequence';
  });
} catch (error) {
  console.error(error);
  lights.hidden = true;
  const message = document.createElement('p');
  message.className = 'cover-error';
  message.textContent = 'The example image could not be loaded.';
  canvas.replaceWith(message);
}
