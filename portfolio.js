import { mountLightingPreview } from './lighting.js?v=exact-x';

const canvas = document.querySelector('#cover-canvas');
const controls = document.querySelector('#lighting-controls');

try {
  await mountLightingPreview({
    canvas,
    slider: document.querySelector('#lighting-position'),
    output: document.querySelector('#lighting-count'),
    source: new URL('./assets/family-dog-points.json?v=visitor-method', import.meta.url),
  });
  document.querySelector('#cover-poster').hidden = true;
  canvas.hidden = false;
  controls.hidden = false;
} catch (error) {
  console.warn('The interactive preview is unavailable.', error);
}
