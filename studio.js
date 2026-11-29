import { drawArtwork, loadExample, nearestPoint } from './artwork.js';
import { samplePhoto } from './stipple.js';
import { loadArtwork, makeBackup, readBackup, saveArtwork, validatePhoto } from './storage.js';

const get = id => document.getElementById(id);
const stage = get('stage');
const layer = get('image-layer');
const canvas = get('picture');
const cursor = get('cursor');
const form = get('memory-form');
const noteInput = get('memory-text');
const photoInput = get('memory-file');

let example = null;
let personal = null;
let mode = 'example';
let panel = 'overview';
let selected = null;
let draftPhoto = null;
let draftUrl = null;
let readingUrl = null;
let picking = false;
let busy = false;
let preparingPhoto = false;
let zoom = 1;
let offset = { x: 0, y: 0 };
let keyboardTarget = { x: 0.5, y: 0.5 };
let gesture = null;
let draftRequest = 0;
let artworkOnCanvas = null;
let lighting = 'memory';
let lightingOnCanvas = null;

const lightingButtons = { 'saved-lights': 'memory', 'all-lights': 'all', 'tonal-lights': 'tonal' };

const current = () => mode === 'example' ? example : personal;
const activeMemory = () => current()?.memories.find(memory => memory.point === selected);
const message = (text = '') => { get('status').textContent = text; };
const errorMessage = (error, fallback) => error instanceof Error ? error.message : fallback;
const formError = (text = '') => { get('form-error').textContent = text; };

function setPicture(element, photo, previousUrl) {
  if (previousUrl) URL.revokeObjectURL(previousUrl);
  const url = photo ? URL.createObjectURL(photo) : null;
  if (url) element.src = url;
  else element.removeAttribute('src');
  element.hidden = !url;
  return url;
}

function updateAttachment() {
  draftUrl = setPicture(get('attachment-preview'), draftPhoto, draftUrl);
  get('attachment').hidden = !draftPhoto;
}

function clearDraft() {
  draftRequest += 1;
  preparingPhoto = false;
  form.reset();
  draftPhoto = null;
  updateAttachment();
  formError();
}

function setBusy(value) {
  busy = value;
  stage.setAttribute('aria-busy', String(value));
  for (const id of ['example-button', 'personal-button', 'choose-photo', 'add-memory', 'edit-memory',
    'save-memory', 'cancel-memory', 'delete-memory', 'replace-photo', 'export-backup', 'import-backup', 'focus-subject']) {
    get(id).disabled = value;
  }
  get('save-memory').disabled = value || preparingPhoto;
}

function position(element, point) {
  element.style.left = `${point.x * 100}%`;
  element.style.top = `${point.y * 100}%`;
}

function applyView() {
  const limitX = stage.clientWidth * (zoom - 1) / 2;
  const limitY = stage.clientHeight * (zoom - 1) / 2;
  offset.x = Math.max(-limitX, Math.min(limitX, offset.x));
  offset.y = Math.max(-limitY, Math.min(limitY, offset.y));
  layer.style.transform = `translate(${offset.x}px, ${offset.y}px) scale(${zoom})`;
  layer.style.setProperty('--inverse-zoom', String(1 / zoom));
  stage.dataset.zoomed = String(zoom > 1);
  get('zoom-level').textContent = `${Math.round(zoom * 100)}%`;
  get('zoom-in').disabled = zoom >= 5;
  get('zoom-out').disabled = zoom <= 1;
  get('zoom-reset').disabled = zoom <= 1;
}

function changeZoom(next, x = 0, y = 0) {
  const factor = Math.max(1, Math.min(5, next));
  if (factor === zoom) return;
  const ratio = factor / zoom;
  offset.x = x - (x - offset.x) * ratio;
  offset.y = y - (y - offset.y) * ratio;
  zoom = factor;
  applyView();
}

function resetView() {
  zoom = 1;
  offset = { x: 0, y: 0 };
  applyView();
}

function openMemory(point) {
  if (busy || panel === 'edit') return;
  selected = point;
  picking = false;
  panel = 'read';
  render();
  get('close-memory').focus({ preventScroll: true });
  if (window.innerWidth <= 840) get('reading').scrollIntoView({ block: 'nearest' });
}

function renderMarkers(artwork) {
  const markers = get('markers');
  const list = get('memory-items');
  const focusedPoint = markers.contains(document.activeElement) ? document.activeElement.dataset.point : null;
  markers.replaceChildren();
  list.replaceChildren();
  for (const [index, memory] of (artwork?.memories ?? []).entries()) {
    const point = artwork.points[memory.point];
    const label = memory.id === 'demo' ? 'Open preview memory' : `Open memory ${index + 1}`;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'memory-dot';
    button.dataset.point = memory.point;
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-pressed', String(selected === memory.point));
    position(button, point);
    button.addEventListener('click', () => openMemory(memory.point));
    markers.append(button);
    if (String(memory.point) === focusedPoint) button.focus({ preventScroll: true });

    const item = document.createElement('li');
    const listButton = document.createElement('button');
    listButton.type = 'button';
    listButton.className = 'text-button';
    const title = memory.text.split(/\s+/).slice(0, 7).join(' ').slice(0, 64);
    listButton.textContent = title || `Photo memory ${index + 1}`;
    listButton.setAttribute('aria-label', `${label}: ${listButton.textContent}`);
    listButton.addEventListener('click', () => openMemory(memory.point));
    item.append(listButton);
    list.append(item);
  }
  get('memory-list').hidden = mode !== 'personal' || !artwork?.memories.length || panel === 'edit';
}

function render() {
  const artwork = current();
  const memory = activeMemory();
  const isPersonal = mode === 'personal';
  const studyingLight = mode === 'example' && lighting !== 'memory';
  get('example-button').setAttribute('aria-pressed', String(!isPersonal));
  get('personal-button').setAttribute('aria-pressed', String(isPersonal));
  layer.hidden = !artwork;
  get('empty').hidden = !!artwork || !isPersonal;
  get('stage-tools').hidden = !artwork;
  get('lighting-study').hidden = isPersonal || !artwork;
  for (const [button, value] of Object.entries(lightingButtons)) {
    get(button).setAttribute('aria-pressed', String(lighting === value));
  }
  get('local-tools').hidden = !isPersonal;
  get('replace-photo').hidden = !artwork;
  get('export-backup').hidden = !artwork;
  stage.dataset.picking = String(picking);
  if (picking) stage.tabIndex = 0;
  else stage.removeAttribute('tabindex');
  cursor.hidden = !artwork || selected === null || (!picking && panel !== 'edit');
  if (!cursor.hidden) position(cursor, artwork.points[selected]);
  if (artwork) {
    stage.style.setProperty('--image-ratio', String(artwork.width / artwork.height));
    if (artwork !== artworkOnCanvas || lighting !== lightingOnCanvas) {
      drawArtwork(canvas, artwork, lighting);
      artworkOnCanvas = artwork;
      lightingOnCanvas = lighting;
    }
  }
  renderMarkers(studyingLight ? null : artwork);
  const showReading = panel === 'read' && !!memory;
  get('overview').hidden = panel !== 'overview';
  get('reading').hidden = !showReading;
  form.hidden = panel !== 'edit';
  get('add-memory').hidden = !isPersonal || !artwork || picking;
  get('cancel-picking').hidden = !picking;
  get('overview-title').textContent = isPersonal ? 'Your photograph' : 'The artist’s example';
  get('overview-note').textContent = isPersonal
    ? picking ? 'Choose a point in the photograph. Zoom in for a more precise placement.'
      : artwork ? 'Light a point with a photo, a note, or both.' : 'Choose a photograph, then place memories anywhere in it.'
    : lighting === 'all' ? 'Every point has a soft, warm glow shaped by the photograph’s tones.'
      : lighting === 'tonal' ? 'Every point glows at a level set by the photograph’s tones.'
        : 'The artist’s family dog. Select the light to preview how a memory opens.';
  get('stage-help').textContent = picking
    ? 'Choose a point. With the keyboard, use the arrow keys and Enter.'
    : isPersonal || studyingLight ? 'Zoom in and drag to move around the image.' : 'Select the light to open the example.';
  if (showReading) {
    get('reading-title').textContent = memory.id === 'demo' ? 'Preview memory' : 'Memory';
    get('reading-text').textContent = memory.text;
    get('reading-text').hidden = !memory.text;
    get('reading-actions').hidden = !isPersonal;
  }
  readingUrl = setPicture(get('reading-photo'), showReading ? memory.photo : null, readingUrl);
  applyView();
}

function changeMode(next) {
  mode = next;
  lighting = 'memory';
  panel = 'overview';
  picking = false;
  selected = null;
  clearDraft();
  message();
  resetView();
  render();
}

function startPicking() {
  if (busy || !personal) return;
  picking = true;
  selected = null;
  keyboardTarget = { x: 0.5, y: 0.5 };
  render();
  stage.focus({ preventScroll: true });
  if (window.innerWidth <= 840) stage.scrollIntoView({ block: 'nearest' });
}

function editPoint(point) {
  selected = point;
  const memory = activeMemory();
  picking = false;
  panel = 'edit';
  clearDraft();
  draftPhoto = memory?.photo ?? null;
  noteInput.value = memory?.text ?? '';
  updateAttachment();
  get('form-title').textContent = memory ? 'Edit memory' : 'Light this point';
  get('save-memory').textContent = memory ? 'Save changes' : 'Light this point';
  get('delete-memory').hidden = !memory;
  render();
  noteInput.focus({ preventScroll: true });
  if (window.innerWidth <= 840) form.scrollIntoView({ block: 'nearest' });
}

function stagePoint(clientX, clientY) {
  const rect = layer.getBoundingClientRect();
  const x = (clientX - rect.left) / rect.width;
  const y = (clientY - rect.top) / rect.height;
  if (x < 0 || x > 1 || y < 0 || y > 1) return null;
  return nearestPoint(current(), x, y);
}

stage.addEventListener('pointerdown', event => {
  if (busy || !current() || event.button !== 0 || event.target.closest('button')) return;
  gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, origin: { ...offset }, moved: false };
  if (zoom > 1) stage.setPointerCapture(event.pointerId);
});

stage.addEventListener('pointermove', event => {
  if (gesture?.id === event.pointerId && zoom > 1) {
    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    gesture.moved ||= Math.hypot(dx, dy) > 5;
    if (gesture.moved) {
      stage.dataset.dragging = 'true';
      offset = { x: gesture.origin.x + dx, y: gesture.origin.y + dy };
      applyView();
      return;
    }
  }
  if (picking && !busy && event.pointerType !== 'touch' && current()) {
    const point = stagePoint(event.clientX, event.clientY);
    cursor.hidden = point === null;
    if (point !== null) position(cursor, current().points[point]);
  }
});

stage.addEventListener('pointerleave', () => {
  if (picking) cursor.hidden = true;
  if (zoom === 1) gesture = null;
});

stage.addEventListener('pointerup', event => {
  if (gesture?.id !== event.pointerId) return;
  const { moved } = gesture;
  gesture = null;
  stage.dataset.dragging = 'false';
  if (picking && !moved && !busy) {
    const point = stagePoint(event.clientX, event.clientY);
    if (point !== null) editPoint(point);
  }
});

stage.addEventListener('pointercancel', () => {
  gesture = null;
  stage.dataset.dragging = 'false';
});

stage.addEventListener('wheel', event => {
  if (!current() || !(event.ctrlKey || event.metaKey)) return;
  event.preventDefault();
  const rect = stage.getBoundingClientRect();
  changeZoom(zoom * Math.exp(-event.deltaY * 0.007),
    event.clientX - rect.left - rect.width / 2, event.clientY - rect.top - rect.height / 2);
}, { passive: false });

stage.addEventListener('keydown', event => {
  if (!picking || busy || event.target !== stage) return;
  if (event.key === 'Escape') {
    startOverview();
    get('add-memory').focus();
    return;
  }
  const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
  if (!direction && event.key !== 'Enter') return;
  event.preventDefault();
  if (direction) {
    keyboardTarget.x = Math.min(1, Math.max(0, keyboardTarget.x + direction[0] * 0.025 / zoom));
    keyboardTarget.y = Math.min(1, Math.max(0, keyboardTarget.y + direction[1] * 0.025 / zoom));
  }
  const index = nearestPoint(current(), keyboardTarget.x, keyboardTarget.y);
  if (event.key === 'Enter') editPoint(index);
  else {
    const point = current().points[index];
    position(cursor, point);
    cursor.hidden = false;
    if (zoom > 1) {
      offset = {
        x: (0.5 - point.x) * stage.clientWidth * zoom,
        y: (0.5 - point.y) * stage.clientHeight * zoom,
      };
      applyView();
    }
  }
});

function startOverview() {
  const previous = selected;
  const wasReading = panel === 'read';
  panel = 'overview';
  selected = null;
  picking = false;
  clearDraft();
  render();
  const marker = wasReading ? get('markers').querySelector(`[data-point="${previous}"]`) : null;
  (marker ?? (mode === 'personal' ? get('add-memory') : get('example-button'))).focus({ preventScroll: true });
}

async function persistMemory(next, success) {
  setBusy(true);
  try {
    await saveArtwork(next);
    personal = next;
    message(success);
    if (activeMemory()) {
      panel = 'read';
      clearDraft();
      render();
      get('close-memory').focus({ preventScroll: true });
    } else {
      startOverview();
    }
  } catch (error) {
    formError(errorMessage(error, 'The memory could not be saved.'));
  } finally {
    setBusy(false);
  }
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (busy || preparingPhoto) return;
  const text = noteInput.value.trim();
  if (!text && !draftPhoto) {
    formError('Add a photo, a note, or both.');
    return;
  }
  formError();
  const known = activeMemory();
  const id = known?.id ?? crypto.randomUUID();
  const record = { id, point: selected, text, photo: draftPhoto };
  const memories = known ? personal.memories.map(item => item.id === id ? record : item)
    : [...personal.memories, record];
  await persistMemory({ ...personal, memories }, known ? 'Memory updated.' : 'Your memory is lit.');
});

photoInput.addEventListener('change', async () => {
  const file = photoInput.files[0];
  if (!file) return;
  const request = ++draftRequest;
  preparingPhoto = true;
  get('save-memory').disabled = true;
  formError();
  try {
    const photo = await validatePhoto(file);
    if (request === draftRequest) {
      draftPhoto = photo;
      updateAttachment();
    }
  } catch (error) {
    if (request === draftRequest) formError(errorMessage(error, 'This photograph could not be opened.'));
  } finally {
    if (request === draftRequest) {
      preparingPhoto = false;
      get('save-memory').disabled = busy;
      photoInput.value = '';
    }
  }
});

get('remove-photo').addEventListener('click', () => {
  draftRequest += 1;
  preparingPhoto = false;
  draftPhoto = null;
  photoInput.value = '';
  get('save-memory').disabled = busy;
  updateAttachment();
});

get('main-photo').addEventListener('change', async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file || busy) return;
  const focusSubject = get('focus-subject').checked;
  setBusy(true);
  message('Preparing your photograph…');
  try {
    const photo = await validatePhoto(file);
    const sampled = await samplePhoto(photo, { focusSubject });
    const next = { ...sampled, photo, memories: [] };
    await saveArtwork(next);
    personal = next;
    changeMode('personal');
    if (focusSubject) message(sampled.points[0]?.f === undefined ? 'The full photograph is ready.' : 'Subject in focus.');
    setBusy(false);
    get('add-memory').focus({ preventScroll: true });
  } catch (error) {
    message(errorMessage(error, 'This photograph could not be opened.'));
  } finally {
    setBusy(false);
  }
});

get('backup-file').addEventListener('change', async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file || busy) return;
  if (personal && !window.confirm('Restore this backup in place of your current photograph and its memories?')) return;
  setBusy(true);
  message('Reading your backup…');
  try {
    const restored = await readBackup(file);
    await saveArtwork(restored);
    personal = restored;
    changeMode('personal');
    message('Your photograph and memories were restored.');
  } catch (error) {
    message(errorMessage(error, 'The backup could not be restored.'));
  } finally {
    setBusy(false);
  }
});

get('export-backup').addEventListener('click', async () => {
  if (!personal || busy) return;
  setBusy(true);
  try {
    const backup = await makeBackup(personal);
    const url = URL.createObjectURL(backup);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'the-warmth-we-keep.json';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    message('Backup ready.');
  } catch (error) {
    message(errorMessage(error, 'The backup could not be created.'));
  } finally {
    setBusy(false);
  }
});

get('example-button').addEventListener('click', () => changeMode('example'));
get('personal-button').addEventListener('click', () => changeMode('personal'));
get('choose-photo').addEventListener('click', () => get('main-photo').click());
get('replace-photo').addEventListener('click', () => {
  if (personal?.memories.length && !window.confirm('Choose a new photograph? This will replace the current photograph and its memories.')) return;
  get('main-photo').click();
});
get('import-backup').addEventListener('click', () => get('backup-file').click());
get('add-memory').addEventListener('click', startPicking);
get('cancel-picking').addEventListener('click', startOverview);
get('close-memory').addEventListener('click', startOverview);
get('cancel-memory').addEventListener('click', () => {
  if (activeMemory()) {
    panel = 'read';
    clearDraft();
    render();
    get('edit-memory').focus();
  } else startOverview();
});
get('edit-memory').addEventListener('click', () => editPoint(selected));
get('delete-memory').addEventListener('click', () => {
  if (busy || !window.confirm('Delete this memory and turn off its light?')) return;
  const memories = personal.memories.filter(item => item.point !== selected);
  void persistMemory({ ...personal, memories }, 'Memory deleted.');
});
get('zoom-in').addEventListener('click', () => changeZoom(zoom * 1.45));
get('zoom-out').addEventListener('click', () => changeZoom(zoom / 1.45));
get('zoom-reset').addEventListener('click', resetView);
for (const [button, value] of Object.entries(lightingButtons)) {
  get(button).addEventListener('click', () => {
    lighting = value;
    selected = null;
    panel = 'overview';
    render();
  });
}
new ResizeObserver(applyView).observe(stage);

setBusy(true);
const [exampleResult, localResult] = await Promise.allSettled([loadExample(), loadArtwork()]);
if (exampleResult.status === 'fulfilled') example = exampleResult.value;
if (localResult.status === 'fulfilled') personal = localResult.value;
setBusy(false);
render();
if (!example) message('The example could not be loaded. You can still try your own photo.');
if (localResult.status === 'rejected') message(errorMessage(localResult.reason, 'Local storage is unavailable.'));
