import { drawArtwork, loadExample } from './artwork.js';

const canvas = document.querySelector('#cover-canvas');
try {
  drawArtwork(canvas, await loadExample());
} catch (error) {
  console.error(error);
  const message = document.createElement('p');
  message.className = 'cover-error';
  message.textContent = 'The example image could not be loaded.';
  canvas.replaceWith(message);
}
