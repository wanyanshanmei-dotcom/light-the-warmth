import { drawArtwork, pointInPhoto } from './artwork.js?v=original-composition';
import { orderLightingPoints } from './lighting.js?v=memory-spark';
import { listArtworks, loadArtwork, makeBackup, restoreBackup, saveArtwork, validatePhoto } from './storage.js?v=original-composition';

const get = id => document.getElementById(id);
const stage = get('stage');
const layer = get('image-layer');
const canvas = get('picture');
const spark = get('memory-spark');
const form = get('memory-form');
const noteInput = get('memory-text');
const photoInput = get('memory-file');
const mainPhoto = get('main-photo');
const photoProgress = get('photo-progress');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const dateFormat = new Intl.DateTimeFormat('en', { dateStyle: 'medium' });
const PAPER_EDGE = 0.025;
stage.style.setProperty('--paper-edge', `${PAPER_EDGE * 100}%`);

let personal = null;
let journals = [];
let highlightedPoint = null;
let editingPoint = null;
let draftPhoto = null;
let draftUrl = null;
let originalUrl = null;
let photoUrls = [];
let entryUrls = [];
let busy = false;
let preparingPhoto = false;
let zoom = 1;
let offset = { x: 0, y: 0 };
let gesture = null;
let draftRequest = 0;
let artworkOnCanvas = null;
let retryPhoto = null;
let sparklingMarker = null;
let progressFrame = 0;
let progressStage = null;
let lastProgressFrame = 0;

const editedMemory = () => personal?.memories.find(memory => memory.point === editingPoint);
const message = (text = '') => { get('status').textContent = text; };
const errorMessage = (error, fallback) => error instanceof Error ? error.message : fallback;
const formError = (text = '') => { get('form-error').textContent = text; };
const memoryCount = count => `${count} ${count === 1 ? 'memory' : 'memories'}`;

function showPhotoProgress(stage, pass = 0) {
  const stages = {
    reading: [4, 12, 'Reading your photograph…'],
    framing: [13, 26, 'Checking the composition and subject outline…'],
    analyzing: [27, 54, 'Finding the subject and eyes…'],
    sampling: [55, 69, 'Generating the first dot positions…'],
    pass: [70 + pass * 6, Math.min(96, 75 + pass * 6),
      pass < 4 ? `Refining the dot pattern (${pass + 1} of 4)…` : 'Drawing your portrait…'],
    saving: [97, 99, 'Saving your portrait…'],
  };
  const [start, limit, label] = stages[stage];
  progressStage = { start, limit, since: performance.now() };
  if (reducedMotion.matches) photoProgress.value = start;
  photoProgress.setAttribute('aria-valuetext', label);
  message(label);
}

function animatePhotoProgress(now) {
  const { start, limit, since } = progressStage;
  // Advance within the current stage while its work runs, without reaching the next stage early.
  const elapsed = Math.max(0, now - since);
  const target = start + (limit - start) * elapsed / (elapsed + 2800);
  const step = Math.min(now - lastProgressFrame, 50);
  if (!reducedMotion.matches && step > 0) {
    const value = photoProgress.value;
    photoProgress.value = value + Math.max(0, target - value) * (1 - Math.exp(-step / 360));
  }
  lastProgressFrame = now;
  progressFrame = requestAnimationFrame(animatePhotoProgress);
}

async function finishPhotoProgress() {
  if (reducedMotion.matches || document.hidden) {
    photoProgress.value = 100;
    return;
  }
  const from = photoProgress.value;
  const started = performance.now();
  const finish = now => {
    const fraction = Math.max(0, Math.min(1, (now - started) / 300));
    photoProgress.value = from + (100 - from) * (1 - (1 - fraction) ** 2);
    if (fraction < 1) progressFrame = requestAnimationFrame(finish);
  };
  cancelAnimationFrame(progressFrame);
  progressFrame = requestAnimationFrame(finish);
  await new Promise(resolve => setTimeout(resolve, 400));
  photoProgress.value = 100;
}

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

function closeDraft() {
  draftRequest += 1;
  preparingPhoto = false;
  editingPoint = null;
  form.reset();
  form.hidden = true;
  draftPhoto = null;
  updateAttachment();
  formError();
  get('save-memory').disabled = busy;
}

function canLeaveDraft() {
  if (form.hidden) return true;
  const old = editedMemory();
  const dirty = noteInput.value !== (old?.text ?? '') || draftPhoto !== (old?.photo ?? null) || preparingPhoto;
  return !dirty || window.confirm('Discard the unsaved changes to this memory?');
}

function setBusy(value) {
  busy = value;
  stage.setAttribute('aria-busy', String(value));
  for (const id of ['add-memory', 'save-memory', 'cancel-memory', 'delete-memory',
    'refresh-photo', 'export-backup', 'import-backup', 'focus-subject', 'main-photo', 'backup-file',
    'retry-focus', 'retry-full', 'apply-focus']) {
    get(id).disabled = value;
  }
  for (const button of document.querySelectorAll('#journal-photos button, #memory-items button, #markers button')) {
    button.disabled = value;
  }
  get('save-memory').disabled = value || preparingPhoto;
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
  positionSpark();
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
}

function flash(element) {
  if (element.classList.contains('is-flashing')) {
    element.classList.remove('is-flashing');
    // Let a second click restart an animation that is still running.
    void element.offsetWidth;
  }
  element.classList.add('is-flashing');
}

function markerCenter(marker) {
  const dot = marker.getBoundingClientRect();
  const portrait = stage.getBoundingClientRect();
  return {
    x: dot.left + dot.width / 2 - portrait.left - stage.clientLeft,
    y: dot.top + dot.height / 2 - portrait.top - stage.clientTop,
  };
}

function stopSpark() {
  spark.classList.remove('is-flashing');
  sparklingMarker = null;
}

function positionSpark() {
  if (!sparklingMarker) return;
  if (!sparklingMarker.isConnected) {
    stopSpark();
    return;
  }
  const { x, y } = markerCenter(sparklingMarker);
  spark.style.left = `${x}px`;
  spark.style.top = `${y}px`;
  spark.style.visibility = x < -1 || x > stage.clientWidth + 1 || y < -1 || y > stage.clientHeight + 1
    ? 'hidden' : 'visible';
}

spark.addEventListener('animationend', ({ pseudoElement }) => {
  if (pseudoElement === '::after') stopSpark();
});
get('memory-items').addEventListener('animationend', ({ target, pseudoElement }) => {
  if (pseudoElement === '::after') target.classList.remove('is-flashing');
});

function openMemory(point) {
  if (busy) return;
  const item = get('memory-items').querySelector(`[data-point="${point}"]`);
  if (!item) return;
  highlightedPoint = point;
  for (const entry of get('memory-items').children) {
    entry.classList.toggle('is-highlighted', entry === item);
  }
  for (const dot of get('markers').children) {
    dot.setAttribute('aria-pressed', String(Number(dot.dataset.point) === point));
  }
  item.focus({ preventScroll: true });
  item.scrollIntoView({ block: 'nearest' });
  flash(item);
}

function renderPortrait() {
  get('original-preview').hidden = !personal;
  get('portrait-empty').hidden = !!personal;
  get('portrait-view').hidden = !personal;
  get('photo-title').hidden = !personal;
  get('photo-title').textContent = personal?.title ?? '';
  get('focus-reminder').hidden = !personal || personal.points[0].f !== undefined || !form.hidden;
  const markers = get('markers');
  markers.replaceChildren();
  stopSpark();
  if (!personal) return;

  const frame = personal.frame ?? personal;
  stage.style.setProperty('--image-ratio', String(frame.width / frame.height / (1 - 2 * PAPER_EDGE)));
  layer.dataset.style = personal.style ?? '';
  if (personal !== artworkOnCanvas) {
    drawArtwork(canvas, personal);
    artworkOnCanvas = personal;
  }
  applyView();

  for (const [index, entry] of personal.memories.entries()) {
    const { x, y } = pointInPhoto(personal, personal.points[entry.point]);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'memory-dot';
    button.dataset.point = entry.point;
    button.style.left = `${x * 100}%`;
    button.style.top = `${y * 100}%`;
    button.setAttribute('aria-label', `Read memory ${index + 1}`);
    button.setAttribute('aria-pressed', String(entry.point === highlightedPoint));
    button.addEventListener('click', () => openMemory(entry.point));
    markers.append(button);
  }
}

function showOriginal() {
  const image = get('original-photo');
  originalUrl = setPicture(image, personal?.photo, originalUrl);
  image.alt = personal ? `Original photograph for ${personal.title}` : '';
}

function renderMemoriesAndPhotos() {
  for (const url of [...photoUrls, ...entryUrls]) URL.revokeObjectURL(url);
  photoUrls = [];
  entryUrls = [];
  const list = get('journal-photos');
  list.replaceChildren();
  for (const photo of journals) {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'photo-option';
    button.title = photo.title;
    button.dataset.photo = photo.id;
    button.setAttribute('aria-pressed', String(personal?.id === photo.id));
    const image = document.createElement('img');
    image.alt = '';
    image.loading = 'lazy';
    image.src = URL.createObjectURL(photo.photo);
    photoUrls.push(image.src);
    const label = document.createElement('span');
    const title = document.createElement('strong');
    title.textContent = photo.title;
    const count = document.createElement('small');
    count.textContent = memoryCount(photo.memoryCount);
    label.append(title, count);
    button.append(image, label);
    button.addEventListener('click', () => void selectPhoto(photo.id));
    item.append(button);
    list.append(item);
  }

  get('refresh-photo').hidden = !personal || !form.hidden;
  get('export-backup').hidden = !journals.length;
  get('add-memory').hidden = !personal || personal.memories.length >= personal.points.length || !form.hidden;
  get('photo-count').hidden = !personal;
  get('photo-count').textContent = memoryCount(personal?.memories.length ?? 0);
  get('entries-empty').hidden = !!personal?.memories.length || !form.hidden;
  get('entries-empty').textContent = personal
    ? 'Add a note or photo to light the first dot.'
    : 'Memories for your selected photograph will appear here.';
  const entries = get('memory-items');
  entries.replaceChildren();

  for (const [index, memory] of (personal?.memories ?? []).entries()) {
    const item = document.createElement('li');
    item.className = 'journal-entry';
    item.tabIndex = -1;
    item.dataset.memory = memory.id;
    item.dataset.point = memory.point;
    item.classList.toggle('is-highlighted', memory.point === highlightedPoint);
    const header = document.createElement('div');
    header.className = 'entry-heading';
    const label = document.createElement(memory.savedAt ? 'time' : 'span');
    const name = `Memory ${index + 1}`;
    if (memory.savedAt) {
      label.dateTime = new Date(memory.savedAt).toISOString();
      label.textContent = dateFormat.format(memory.savedAt);
    } else {
      label.textContent = name;
    }
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'text-button';
    edit.textContent = 'Edit';
    edit.setAttribute('aria-label', `Edit ${name.toLowerCase()}`);
    edit.addEventListener('click', () => {
      if (!busy && canLeaveDraft()) editPoint(memory.point);
    });
    header.append(label, edit);
    item.append(header);
    if (memory.text) {
      const note = document.createElement('p');
      note.className = 'memory-text';
      note.textContent = memory.text;
      item.append(note);
    }
    if (memory.photo) {
      const image = document.createElement('img');
      image.className = 'entry-photo';
      image.alt = 'Photograph attached to this memory';
      image.loading = 'lazy';
      image.src = URL.createObjectURL(memory.photo);
      entryUrls.push(image.src);
      item.append(image);
    }
    entries.append(item);
  }
}

function render() {
  get('photo-retry').hidden = !retryPhoto;
  renderPortrait();
  renderMemoriesAndPhotos();
  setBusy(busy);
}

function openPhoto(artwork) {
  personal = artwork;
  highlightedPoint = null;
  retryPhoto = null;
  resetView();
  closeDraft();
  showOriginal();
  render();
}

async function selectPhoto(id) {
  if (busy || !canLeaveDraft()) return;
  setBusy(true);
  message();
  try {
    const [artwork, photos] = await Promise.all([loadArtwork(id), listArtworks()]);
    if (!artwork) throw new Error('This photograph is unavailable.');
    journals = photos;
    openPhoto(artwork);
    setBusy(false);
    get('journal-photos').querySelector('button[aria-pressed="true"]')?.focus({ preventScroll: true });
  } catch (error) {
    message(errorMessage(error, 'This photograph could not be opened.'));
  } finally {
    setBusy(false);
  }
}

function addMemory() {
  if (busy || !personal) return;
  const occupied = new Set(personal.memories.map(memory => memory.point));
  const next = orderLightingPoints(personal).find(point => !occupied.has(point));
  if (next !== undefined) editPoint(next);
}

function editPoint(point) {
  closeDraft();
  editingPoint = point;
  const memory = editedMemory();
  draftPhoto = memory?.photo ?? null;
  noteInput.value = memory?.text ?? '';
  updateAttachment();
  get('form-title').textContent = memory ? 'Edit memory' : 'Add a memory';
  get('save-memory').textContent = memory ? 'Save changes' : 'Light the next dot';
  get('delete-memory').hidden = !memory;
  form.hidden = false;
  render();
  noteInput.focus({ preventScroll: true });
  form.scrollIntoView({ block: 'nearest' });
}

function rememberPhoto(artwork) {
  const { id, title, photo, createdAt } = artwork;
  const summary = { id, title, photo, createdAt, memoryCount: artwork.memories.length };
  const index = journals.findIndex(item => item.id === id);
  if (index === -1) journals.unshift(summary);
  else journals[index] = summary;
  personal = artwork;
}

function showNewLight(point) {
  const marker = get('markers').querySelector(`[data-point="${point}"]`);
  if (!marker) return;
  if (zoom > 1) {
    const { x, y } = markerCenter(marker);
    if (x < 8 || x > stage.clientWidth - 8) offset.x += stage.clientWidth / 2 - x;
    if (y < 8 || y > stage.clientHeight - 8) offset.y += stage.clientHeight / 2 - y;
    applyView();
  }
  marker.focus({ preventScroll: true });
  sparklingMarker = marker;
  positionSpark();
  spark.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  flash(spark);
}

async function persistMemory(memories, success, focusId, newPoint = null) {
  setBusy(true);
  try {
    rememberPhoto(await saveArtwork({ ...personal, memories }, personal.revision));
    highlightedPoint = personal.memories.find(memory => memory.id === focusId)?.point ?? null;
    closeDraft();
    message(success);
    render();
    setBusy(false);
    if (newPoint !== null) {
      showNewLight(newPoint);
    } else {
      const saved = [...get('memory-items').children].find(item => item.dataset.memory === focusId);
      (saved?.querySelector('button') ?? get('add-memory')).focus();
    }
  } catch (error) {
    formError(errorMessage(error, 'The memory could not be saved.'));
  } finally {
    setBusy(false);
  }
}

form.addEventListener('submit', event => {
  event.preventDefault();
  if (busy || preparingPhoto || editingPoint === null) return;
  const text = noteInput.value.trim();
  if (!text && !draftPhoto) {
    formError('Add a photo, a note, or both.');
    return;
  }
  const known = editedMemory();
  const id = known?.id ?? crypto.randomUUID();
  const record = {
    ...(known ?? { id, point: editingPoint, savedAt: Date.now() }),
    text,
    photo: draftPhoto,
  };
  const memories = known ? personal.memories.map(item => item.id === id ? record : item)
    : [...personal.memories, record];
  void persistMemory(memories, known ? 'Memory updated.' : 'Your memory is lit.', id, known ? null : record.point);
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

async function prepareArtwork(file, previous = null) {
  if (!file || busy || !canLeaveDraft()) return;
  const focusSubject = get('focus-subject').checked;
  retryPhoto = null;
  get('photo-retry').hidden = true;
  let photo;
  setBusy(true);
  photoProgress.value = 0;
  photoProgress.hidden = false;
  showPhotoProgress('reading');
  lastProgressFrame = performance.now();
  if (!reducedMotion.matches) progressFrame = requestAnimationFrame(animatePhotoProgress);
  try {
    photo = previous ? file : await validatePhoto(file);
    const anchors = previous?.memories.map(memory => previous.points[memory.point]) ?? [];
    const { samplePhoto } = await import('./stipple.js?v=photo-progress').catch(error => {
      throw new Error('Photo processing could not load. Check your connection and reload this page.', { cause: error });
    });
    const sampled = await samplePhoto(photo, {
      focusSubject, anchors, autoCrop: !previous?.crop, crop: previous?.crop,
      previousCrop: previous?.crop, verifyCrop: !!previous?.crop && !previous.frame, onProgress: showPhotoProgress,
    });
    const firstAnchor = sampled.points.length - anchors.length;
    const memories = previous?.memories.map((memory, index) => ({ ...memory, point: firstAnchor + index })) ?? [];
    const title = file.name?.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim().slice(0, 120) || 'Untitled photograph';
    const next = { ...previous, ...sampled, crop: sampled.crop, frame: sampled.frame,
      photo, memories, title: previous?.title ?? title };
    showPhotoProgress('saving');
    await journalReady;
    rememberPhoto(await saveArtwork(next, previous?.revision));
    openPhoto(personal);
    await finishPhotoProgress();
    if (previous) message('Photograph updated. Saved memories are in the same places.');
    else message(sampled.crop ? 'Photograph added with portrait framing.' : 'Photograph added.');
    setBusy(false);
    get('add-memory').focus({ preventScroll: true });
  } catch (error) {
    message(errorMessage(error, 'This photograph could not be opened.'));
    if (photo && error?.name === 'SubjectFocusError') {
      retryPhoto = { file, previous };
      get('photo-retry').hidden = false;
    }
  } finally {
    cancelAnimationFrame(progressFrame);
    photoProgress.hidden = true;
    setBusy(false);
  }
}

function readSelectedPhoto() {
  const file = mainPhoto.files[0];
  mainPhoto.value = '';
  void prepareArtwork(file);
}
mainPhoto.addEventListener('change', readSelectedPhoto);

get('backup-file').addEventListener('change', async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file || busy || !canLeaveDraft()) return;
  setBusy(true);
  message('Reading your backup…');
  try {
    await journalReady;
    const imported = await restoreBackup(file);
    journals = await listArtworks();
    openPhoto(await loadArtwork(imported[0]?.id ?? personal?.id ?? journals[0]?.id));
    message(imported.length ? 'Your backup was added to your photographs.' : 'There were no photographs in this backup.');
  } catch (error) {
    message(errorMessage(error, 'The backup could not be opened.'));
  } finally {
    setBusy(false);
  }
});

get('export-backup').addEventListener('click', async () => {
  if (!journals.length || busy) return;
  setBusy(true);
  try {
    const url = URL.createObjectURL(await makeBackup());
    const link = document.createElement('a');
    link.href = url;
    link.download = 'the-warmth-we-keep-journal.json';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    message('Backup ready.');
  } catch (error) {
    message(errorMessage(error, 'Your photographs could not be backed up.'));
  } finally {
    setBusy(false);
  }
});

stage.addEventListener('pointerdown', event => {
  if (busy || !personal || zoom <= 1 || event.button !== 0 || event.target.closest('button')) return;
  gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, origin: { ...offset }, moved: false };
  stage.setPointerCapture(event.pointerId);
});
stage.addEventListener('pointermove', event => {
  if (gesture?.id !== event.pointerId || zoom <= 1) return;
  const dx = event.clientX - gesture.x;
  const dy = event.clientY - gesture.y;
  gesture.moved ||= Math.hypot(dx, dy) > 5;
  if (!gesture.moved) return;
  stage.dataset.dragging = 'true';
  offset = { x: gesture.origin.x + dx, y: gesture.origin.y + dy };
  applyView();
});
for (const eventType of ['pointerup', 'pointercancel']) stage.addEventListener(eventType, event => {
  if (gesture?.id !== event.pointerId) return;
  gesture = null;
  stage.dataset.dragging = 'false';
});
stage.addEventListener('wheel', event => {
  if (!personal || !(event.ctrlKey || event.metaKey)) return;
  event.preventDefault();
  const rect = stage.getBoundingClientRect();
  changeZoom(zoom * Math.exp(-event.deltaY * 0.007),
    event.clientX - rect.left - rect.width / 2, event.clientY - rect.top - rect.height / 2);
}, { passive: false });

for (const [button, focus] of [['retry-focus', true], ['retry-full', false]]) {
  get(button).addEventListener('click', () => {
    if (!retryPhoto) return;
    get('focus-subject').checked = focus;
    void prepareArtwork(retryPhoto.file, retryPhoto.previous);
  });
}
get('apply-focus').addEventListener('click', () => {
  if (busy || !personal) return;
  get('focus-subject').checked = true;
  void prepareArtwork(personal.photo, personal);
});
get('refresh-photo').addEventListener('click', () => {
  if (personal && form.hidden) void prepareArtwork(personal.photo, personal);
});
get('import-backup').addEventListener('click', () => get('backup-file').click());
get('add-memory').addEventListener('click', addMemory);
get('cancel-memory').addEventListener('click', () => {
  closeDraft();
  render();
  get('add-memory').focus({ preventScroll: true });
});
get('delete-memory').addEventListener('click', () => {
  if (busy || !editedMemory() || !window.confirm('Delete this memory and turn off its light?')) return;
  void persistMemory(personal.memories.filter(item => item.point !== editingPoint), 'Memory deleted.');
});
get('zoom-in').addEventListener('click', () => changeZoom(zoom * 1.45));
get('zoom-out').addEventListener('click', () => changeZoom(zoom / 1.45));
get('zoom-reset').addEventListener('click', () => { resetView(); applyView(); });
const updateView = () => { if (personal) applyView(); };
if (typeof ResizeObserver === 'function') new ResizeObserver(updateView).observe(stage);
else window.addEventListener('resize', updateView);

const journalReady = (async () => {
  try {
    journals = await listArtworks();
    if (journals.length) personal = await loadArtwork(journals[0].id);
    showOriginal();
  } finally {
    render();
  }
})().catch(error => {
  if (!busy) message(errorMessage(error, 'Saved photographs could not be opened.'));
});
readSelectedPhoto();
