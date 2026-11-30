import { drawArtwork, loadExample } from './artwork.js';
import { orderLightingPoints } from './lighting.js?v=journal-1';
import { samplePhoto } from './stipple.js?v=journal-focus';
import { listArtworks, loadArtwork, makeBackup, restoreBackup, saveArtwork, validatePhoto } from './storage.js?v=journal-1';

const get = id => document.getElementById(id);
const stage = get('stage');
const layer = get('image-layer');
const canvas = get('picture');
const form = get('memory-form');
const noteInput = get('memory-text');
const photoInput = get('memory-file');
const galleryPhoto = get('gallery-photo');
const dateFormat = new Intl.DateTimeFormat('en', { dateStyle: 'medium' });

let example = null;
let personal = null;
let journals = [];
let mode = location.hash === '#journal' ? 'journal' : 'gallery';
let galleryChoice = '';
let readingPoint = null;
let editingPoint = null;
let draftPhoto = null;
let draftUrl = null;
let readingUrl = null;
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

const galleryArtwork = () => galleryChoice ? personal : example;
const editedMemory = () => personal?.memories.find(memory => memory.point === editingPoint);
const message = (text = '') => { get('status').textContent = text; };
const errorMessage = (error, fallback) => error instanceof Error ? error.message : fallback;
const formError = (text = '') => { get('form-error').textContent = text; };
const memoryCount = count => `${count} ${count === 1 ? 'memory' : 'memories'}`;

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
  for (const id of ['gallery-button', 'journal-button', 'gallery-photo', 'choose-photo', 'open-journal',
    'open-gallery', 'add-memory', 'save-memory', 'cancel-memory', 'delete-memory',
    'refresh-photo', 'export-backup', 'import-backup', 'focus-subject', 'main-photo', 'backup-file',
    'retry-focus', 'retry-full', 'apply-focus']) {
    get(id).disabled = value;
  }
  for (const button of document.querySelectorAll('#journal-photos button, #memory-items button')) {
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

function openMemory(point) {
  if (busy) return;
  readingPoint = point;
  renderGallery();
  get('close-memory').focus({ preventScroll: true });
  if (window.innerWidth <= 840) get('reading').scrollIntoView({ block: 'nearest' });
}

function renderGallery() {
  const artwork = galleryArtwork();
  const memory = artwork?.memories.find(memory => memory.point === readingPoint);
  galleryPhoto.replaceChildren(
    new Option('The artist’s example', ''),
    ...journals.map(photo => new Option(photo.title, photo.id)),
  );
  galleryPhoto.value = galleryChoice;
  get('gallery-switch').hidden = !journals.length;
  layer.hidden = !artwork;
  get('stage-tools').hidden = !artwork;
  if (artwork) {
    stage.style.setProperty('--image-ratio', String(artwork.width / artwork.height));
    if (artwork !== artworkOnCanvas) {
      drawArtwork(canvas, artwork);
      artworkOnCanvas = artwork;
    }
  }

  const markers = get('markers');
  markers.replaceChildren();
  for (const [index, entry] of (artwork?.memories ?? []).entries()) {
    const { x, y } = artwork.points[entry.point];
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'memory-dot';
    button.dataset.point = entry.point;
    button.style.left = `${x * 100}%`;
    button.style.top = `${y * 100}%`;
    button.setAttribute('aria-label', artwork.isExample ? 'Open example memory' : `Open memory ${index + 1}`);
    button.setAttribute('aria-pressed', String(entry.point === readingPoint));
    button.addEventListener('click', () => openMemory(entry.point));
    markers.append(button);
  }
  get('overview').hidden = !!memory;
  get('overview-title').textContent = artwork?.title ?? 'The artist’s example';
  get('overview-note').textContent = artwork?.isExample
    ? 'The artist’s family dog. Open the light to read an example memory.'
    : artwork ? `${memoryCount(artwork.memories.length)}. Open any light to read its memory.`
      : 'Open Journal to add a photograph.';
  if (artwork && !artwork.isExample && !artwork.memories.length) {
    get('overview-note').textContent = 'Add your first memory in Journal to light a dot.';
  }
  get('reading').hidden = !memory;
  get('reading-title').textContent = artwork?.isExample ? 'Example memory' : 'Memory';
  get('reading-text').textContent = memory?.text ?? '';
  get('reading-text').hidden = !memory?.text;
  readingUrl = setPicture(get('reading-photo'), memory?.photo, readingUrl);
  applyView();
}

function renderJournal() {
  for (const url of [...photoUrls, ...entryUrls]) URL.revokeObjectURL(url);
  photoUrls = [];
  entryUrls = [];
  const list = get('journal-photos');
  list.replaceChildren();
  for (const photo of journals) {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'journal-photo';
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

  get('journal-empty').hidden = !!personal;
  get('journal-entries').hidden = !personal;
  get('focus-reminder').hidden = !personal || personal.points[0].f !== undefined || !form.hidden;
  get('refresh-photo').hidden = !personal || !form.hidden;
  get('export-backup').hidden = !journals.length;
  get('add-memory').hidden = !personal || personal.memories.length >= personal.points.length || !form.hidden;
  get('photo-title').textContent = personal?.title ?? '';
  get('photo-count').textContent = memoryCount(personal?.memories.length ?? 0);
  get('entries-empty').hidden = !!personal?.memories.length || !form.hidden;
  const entries = get('memory-items');
  entries.replaceChildren();

  for (const [index, memory] of (personal?.memories ?? []).entries()) {
    const item = document.createElement('li');
    item.className = 'journal-entry';
    item.dataset.memory = memory.id;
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
  setBusy(busy);
}

function render() {
  const showJournal = mode === 'journal';
  get('gallery-button').setAttribute('aria-pressed', String(!showJournal));
  get('journal-button').setAttribute('aria-pressed', String(showJournal));
  get('gallery').hidden = showJournal;
  get('journal').hidden = !showJournal;
  get('photo-retry').hidden = !showJournal || !retryPhoto;
  if (showJournal) renderJournal();
  else renderGallery();
}

function switchMode(next) {
  mode = next;
  readingPoint = null;
  closeDraft();
  if (next === 'gallery') {
    readingUrl = setPicture(get('reading-photo'), null, readingUrl);
    resetView();
  }
  const path = location.pathname + location.search + (mode === 'journal' ? '#journal' : '');
  history.replaceState(history.state, '', path);
  render();
}

function showMode(next, showCurrent = false) {
  if (busy || !canLeaveDraft()) return;
  if (next === 'gallery' && (mode === 'journal' || showCurrent)) galleryChoice = personal?.id ?? '';
  if (next !== mode) retryPhoto = null;
  message();
  switchMode(next);
  get(next + '-button').focus({ preventScroll: true });
}

async function selectPhoto(id) {
  if (busy || !canLeaveDraft()) {
    if (mode === 'gallery') galleryPhoto.value = galleryChoice;
    return;
  }
  if (!id) {
    galleryChoice = '';
    readingPoint = null;
    resetView();
    render();
    return;
  }
  retryPhoto = null;
  setBusy(true);
  message();
  try {
    const [artwork, photos] = await Promise.all([loadArtwork(id), listArtworks()]);
    if (!artwork) throw new Error('This photograph is unavailable.');
    journals = photos;
    personal = artwork;
    galleryChoice = artwork.id;
    readingPoint = null;
    closeDraft();
    resetView();
    render();
    setBusy(false);
    if (mode === 'journal') {
      [...get('journal-photos').querySelectorAll('button')].find(button => button.dataset.photo === id)?.focus();
    } else {
      galleryPhoto.focus();
    }
  } catch (error) {
    render();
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
  renderJournal();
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

async function persistMemory(memories, success, focusId) {
  setBusy(true);
  try {
    rememberPhoto(await saveArtwork({ ...personal, memories }, personal.revision));
    closeDraft();
    message(success);
    renderJournal();
    setBusy(false);
    const saved = [...get('memory-items').children].find(item => item.dataset.memory === focusId);
    (saved?.querySelector('button') ?? get('add-memory')).focus();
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
  void persistMemory(memories, known ? 'Memory updated.' : 'Your memory is lit.', id);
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
  message(focusSubject ? 'Preparing your photograph. The first portrait may take longer while subject focus loads.' : 'Preparing your photograph…');
  try {
    photo = previous ? file : await validatePhoto(file);
    const anchors = previous?.memories.map(memory => previous.points[memory.point]) ?? [];
    const sampled = await samplePhoto(photo, { focusSubject, anchors });
    const firstAnchor = sampled.points.length - anchors.length;
    const memories = previous?.memories.map((memory, index) => ({ ...memory, point: firstAnchor + index })) ?? [];
    const title = file.name?.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim().slice(0, 120) || 'Untitled photograph';
    const next = { ...previous, ...sampled, photo, memories, title: previous?.title ?? title };
    rememberPhoto(await saveArtwork(next, previous?.revision));
    galleryChoice = personal.id;
    switchMode('journal');
    message(previous ? 'Photograph updated. Saved memories are in the same places.' : 'Photograph added.');
    setBusy(false);
    get('add-memory').focus({ preventScroll: true });
  } catch (error) {
    message(errorMessage(error, 'This photograph could not be opened.'));
    if (photo && error?.name === 'SubjectFocusError') {
      retryPhoto = { file, previous };
      get('photo-retry').hidden = false;
    }
  } finally {
    setBusy(false);
  }
}

get('main-photo').addEventListener('change', event => {
  const file = event.target.files[0];
  event.target.value = '';
  void prepareArtwork(file);
});

get('backup-file').addEventListener('change', async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file || busy || !canLeaveDraft()) return;
  setBusy(true);
  message('Reading your backup…');
  try {
    const imported = await restoreBackup(file);
    journals = await listArtworks();
    personal = await loadArtwork(imported[0]?.id ?? personal?.id ?? journals[0]?.id);
    galleryChoice = personal?.id ?? '';
    switchMode('journal');
    message(imported.length ? 'Your backup was added to the journal.' : 'There were no photographs in this backup.');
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
    message('Journal backup ready.');
  } catch (error) {
    message(errorMessage(error, 'The journal could not be backed up.'));
  } finally {
    setBusy(false);
  }
});

stage.addEventListener('pointerdown', event => {
  if (busy || !galleryArtwork() || zoom <= 1 || event.button !== 0 || event.target.closest('button')) return;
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
  if (!galleryArtwork() || !(event.ctrlKey || event.metaKey)) return;
  event.preventDefault();
  const rect = stage.getBoundingClientRect();
  changeZoom(zoom * Math.exp(-event.deltaY * 0.007),
    event.clientX - rect.left - rect.width / 2, event.clientY - rect.top - rect.height / 2);
}, { passive: false });

get('gallery-button').addEventListener('click', () => showMode('gallery'));
get('open-gallery').addEventListener('click', () => showMode('gallery', true));
get('journal-button').addEventListener('click', () => showMode('journal'));
get('open-journal').addEventListener('click', () => showMode('journal'));
galleryPhoto.addEventListener('change', () => void selectPhoto(galleryPhoto.value));
get('choose-photo').addEventListener('click', () => get('main-photo').click());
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
  if (mode === 'journal' && personal && form.hidden) void prepareArtwork(personal.photo, personal);
});
get('import-backup').addEventListener('click', () => get('backup-file').click());
get('add-memory').addEventListener('click', addMemory);
get('close-memory').addEventListener('click', () => {
  const previous = readingPoint;
  readingPoint = null;
  renderGallery();
  get('markers').querySelector(`[data-point="${previous}"]`)?.focus({ preventScroll: true });
});
get('cancel-memory').addEventListener('click', () => {
  closeDraft();
  renderJournal();
  get('add-memory').focus({ preventScroll: true });
});
get('delete-memory').addEventListener('click', () => {
  if (busy || !editedMemory() || !window.confirm('Delete this memory and turn off its light?')) return;
  void persistMemory(personal.memories.filter(item => item.point !== editingPoint), 'Memory deleted.');
});
get('zoom-in').addEventListener('click', () => changeZoom(zoom * 1.45));
get('zoom-out').addEventListener('click', () => changeZoom(zoom / 1.45));
get('zoom-reset').addEventListener('click', () => { resetView(); applyView(); });
new ResizeObserver(() => { if (mode === 'gallery') applyView(); }).observe(stage);

setBusy(true);
const [exampleResult, localResult] = await Promise.allSettled([loadExample(), listArtworks()]);
if (exampleResult.status === 'fulfilled') example = exampleResult.value;
if (localResult.status === 'fulfilled') {
  journals = localResult.value;
  if (journals.length) personal = await loadArtwork(journals[0].id).catch(error => {
    message(errorMessage(error, 'Saved photographs could not be opened.'));
    return null;
  });
}
setBusy(false);
render();
if (!example) message('The example could not be loaded. You can still add a photo in Journal.');
if (localResult.status === 'rejected') message(errorMessage(localResult.reason, 'Local storage is unavailable.'));
