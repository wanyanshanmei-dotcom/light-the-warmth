import { mountLightingPreview } from './lighting.js?v=simpler-20261208';

const canvas = document.querySelector('#cover-canvas');
const controls = document.querySelector('#lighting-controls');

try {
  await mountLightingPreview({
    canvas,
    slider: document.querySelector('#lighting-position'),
    output: document.querySelector('#lighting-count'),
    source: new URL('./assets/family-dog-points.json?v=front-dog', import.meta.url),
  });
  document.querySelector('#cover-poster').hidden = true;
  canvas.hidden = false;
  controls.hidden = false;
} catch (error) {
  console.warn('The interactive preview is unavailable.', error);
}
