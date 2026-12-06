// MediaPipe's bundled WASM loader must run in a classic worker.
const refinement = import('./human-eye-refinement.js');

self.addEventListener('message', async ({ data: { id, pixels, faces, subjects } }) => {
  try {
    const { refineHumanFacesDirect } = await refinement;
    const refined = await refineHumanFacesDirect(pixels, faces, subjects);
    self.postMessage({ id, faces: refined });
  } catch (error) {
    self.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
});
