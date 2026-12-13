(() => {
  'use strict';

  const get = id => document.getElementById(id);
  const portrait = window.WarmthVoronoi;
  const journal = window.WarmthJournal;
  const status = get('status');
  if (!portrait || !journal) {
    status.textContent = 'The studio could not start. Open the preview with its files in the same folder.';
    return;
  }

  const stage = get('stage');
  const canvas = get('picture');
  const layer = get('image-layer');
  const progress = get('photo-progress');
  const mainPhoto = get('main-photo');
  const photoDialog = get('photo-dialog');
  const photoForm = get('photo-form');
  const goalInput = get('photo-goal');
  const dialog = get('memory-dialog');
  const editor = get('memory-form');
  const note = get('memory-text');
  const attachmentInput = get('memory-file');
  const regionForm = get('region-settings');
  const regionCount = get('region-count');
  const paperEdge = .025;
  stage.style.setProperty('--paper-edge', '2.5%');
  layer.dataset.style = 'ink';

  let photos = [];
  let current = null;
  let model = null;
  let selected = null;
  let editingRegion = null;
  let attachment = null;
  let attachmentUrl = '';
  let originalUrl = '';
  let listUrls = [];
  let busy = true;
  let validatingAttachment = false;
  let attachmentVersion = 0;
  let showGeometry = false;
  let zoom = 1;
  let pan = {x:0, y:0};
  let drag = null;
  let dragged = false;
  let keyboardPoint = {x:.5, y:.5};

  const layout = () => current?.layouts[current.count];
  const currentMemories = () => layout()?.memories ?? [];
  const editedMemory = () => currentMemories().find(memory => memory.region === editingRegion);
  const formattedCount = new Intl.NumberFormat('en');
  const countText = count => formattedCount.format(count) + (count === 1 ? ' memory' : ' memories');
  const date = new Intl.DateTimeFormat('en', {dateStyle:'medium'});
  const message = (text = '') => { status.textContent = text; };
  const photoMessage = (text = '') => { get('photo-form-status').textContent = text; };
  const formError = (text = '') => { get('form-error').textContent = text; };
  const failureText = error => error instanceof Error ? error.message : 'This action could not be completed.';

  function updateSave() {
    get('save-memory').disabled = busy || validatingAttachment || (!note.value.trim() && !attachment);
  }

  function setBusy(value) {
    busy = value;
    stage.setAttribute('aria-busy', String(value));
    for (const id of ['choose-photo', 'main-photo', 'backup-file', 'import-backup', 'export-backup', 'region-count',
      'photo-goal', 'pick-photo', 'cancel-photo', 'cancel-memory', 'delete-memory',
      'memory-file', 'remove-photo']) get(id).disabled = value;
    for (const button of document.querySelectorAll('#journal-photos button, #memory-items button, #region-settings button')) {
      button.disabled = value;
    }
    updateSave();
  }

  async function run(action, onError = message) {
    if (busy) return;
    setBusy(true);
    try {
      await action();
    } catch (error) {
      onError(failureText(error));
    } finally {
      setBusy(false);
    }
  }

  function setAttachment(photo) {
    if (attachmentUrl) URL.revokeObjectURL(attachmentUrl);
    attachment = photo;
    attachmentUrl = photo ? URL.createObjectURL(photo) : '';
    const image = get('attachment-preview');
    if (attachmentUrl) image.src = attachmentUrl;
    else image.removeAttribute('src');
    get('attachment').hidden = !attachment;
  }

  function closeEditor() {
    attachmentVersion++;
    validatingAttachment = false;
    editingRegion = null;
    editor.reset();
    if (dialog.open) dialog.close();
    setAttachment(null);
    formError();
  }

  function canLeaveEditor() {
    if (!dialog.open) return true;
    const previous = editedMemory();
    const dirty = note.value !== (previous?.text ?? '') || attachment !== (previous?.photo ?? null) || validatingAttachment;
    return !dirty || window.confirm('Discard the unsaved changes to this memory?');
  }

  function applyView() {
    const limitX = stage.clientWidth * (zoom - 1) / 2;
    const limitY = stage.clientHeight * (zoom - 1) / 2;
    pan.x = Math.max(-limitX, Math.min(limitX, pan.x));
    pan.y = Math.max(-limitY, Math.min(limitY, pan.y));
    layer.style.transform = 'translate(' + pan.x + 'px,' + pan.y + 'px) scale(' + zoom + ')';
    stage.dataset.zoomed = String(zoom > 1);
    get('zoom-level').textContent = Math.round(zoom * 100) + '%';
    get('zoom-in').disabled = zoom >= 5;
    get('zoom-out').disabled = get('zoom-reset').disabled = zoom <= 1;
  }

  function setZoom(next) {
    zoom = Math.max(1, Math.min(5, next));
    if (zoom === 1) pan = {x:0,y:0};
    applyView();
  }

  function renderPortrait() {
    if (!model) return;
    const lit = new Set(currentMemories().map(memory => memory.region));
    const savedCount = lit.size;
    if (editingRegion !== null) lit.add(editingRegion);
    portrait.draw(canvas, model, lit, showGeometry, selected);
    get('portrait-help').hidden = lit.size > 0;
    get('lit-progress').textContent = savedCount + ' / ' + current.count + ' regions lit';
  }

  function photoThumbnail(photo, alt, className) {
    const image = document.createElement('img');
    image.alt = alt;
    if (className) image.className = className;
    image.loading = 'lazy';
    image.src = URL.createObjectURL(photo);
    listUrls.push(image.src);
    return image;
  }

  function openEditor(region, focusNote = true) {
    if (busy || dialog.open || photoDialog.open) return;
    closeEditor();
    selected = editingRegion = region;
    const memory = editedMemory();
    note.value = memory?.text ?? '';
    setAttachment(memory?.photo ?? null);
    get('memory-title').textContent = memory ? 'Edit memory' : 'Add a memory';
    get('save-memory').textContent = memory ? 'Save' : 'Save & light';
    get('delete-memory').hidden = !memory;
    renderPortrait();
    renderPanels();
    dialog.showModal();
    if (focusNote) note.focus({preventScroll:true});
  }

  function makeMemoryCard(memory, index) {
    const entry = document.createElement('li');
    entry.className = 'journal-entry';
    entry.classList.toggle('is-highlighted', memory.region === selected);
    entry.dataset.region = memory.region;
    const heading = document.createElement('div');
    heading.className = 'entry-heading';
    const time = document.createElement('time');
    time.dateTime = new Date(memory.savedAt).toISOString();
    time.textContent = date.format(memory.savedAt);
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'text-button';
    edit.textContent = 'Edit';
    edit.setAttribute('aria-label','Edit memory ' + (index + 1));
    edit.addEventListener('click', () => openEditor(memory.region));
    heading.append(time,edit);
    entry.append(heading);
    if (memory.text) {
      const paragraph = document.createElement('p');
      paragraph.className = 'memory-text';
      paragraph.textContent = memory.text;
      entry.append(paragraph);
    }
    if (memory.photo) entry.append(photoThumbnail(memory.photo,'Photograph attached to this memory','entry-photo'));
    return entry;
  }

  function renderPanels() {
    for (const url of listUrls) URL.revokeObjectURL(url);
    listUrls = [];
    const list = get('journal-photos');
    list.replaceChildren();
    for (const photo of photos) {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'photo-option';
      button.classList.toggle('is-current', photo.id === current?.id);
      button.setAttribute('aria-pressed', String(photo.id === current?.id));
      const label = document.createElement('span');
      const title = document.createElement('strong');
      title.textContent = photo.title;
      const count = document.createElement('small');
      count.textContent = countText(photo.layouts[photo.count].memories.length);
      label.append(title,count);
      button.append(photoThumbnail(photo.photo,''),label);
      button.disabled = busy;
      button.addEventListener('click', () => {
        if (photo.id !== current?.id && canLeaveEditor()) void run(async () => {
          const record = await journal.get(photo.id);
          if (!record) throw new Error('This photograph is no longer available.');
          await openPhoto(record);
        });
      });
      item.append(button);
      list.append(item);
    }

    const memories = currentMemories();
    get('photo-count').hidden = !memories.length;
    get('photo-count').textContent = countText(memories.length);
    const entries = get('memory-items');
    entries.replaceChildren(...memories.map(makeMemoryCard));
    get('export-backup').hidden = !photos.length;
    regionForm.hidden = !current;
    setBusy(busy);
  }

  function remember(record) {
    const index = photos.findIndex(item => item.id === record.id);
    if (index < 0) photos.unshift(record);
    else photos[index] = record;
    current = record;
  }

  async function commitMemories(memories) {
    const record = await journal.save({
      ...current,
      layouts: {...current.layouts, [current.count]:{lit:memories.map(memory => memory.region),memories}}
    });
    remember(record);
  }

  function reveal(region, fromKeyboard = false) {
    if (!model || busy || dialog.open) return;
    message();
    if (!currentMemories().some(memory => memory.region === region)) {
      openEditor(region, fromKeyboard || !window.matchMedia('(pointer: coarse)').matches);
      return;
    }
    selected = region;
    renderPortrait();
    renderPanels();
    get('memory-items').querySelector('[data-region="' + region + '"]')
      ?.scrollIntoView({block:'nearest'});
  }

  async function readImage(photo) {
    const url = URL.createObjectURL(photo);
    const image = new Image();
    try {
      image.src = url;
      await image.decode();
      return image;
    } catch {
      throw new Error('This photograph could not be opened.');
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function emptyLayout() {
    return {lit:[],memories:[]};
  }

  async function openPhoto(record, readyModel = null) {
    const nextModel = readyModel ?? portrait.create(await readImage(record.photo),record.count);
    current = record;
    model = nextModel;
    selected = null;
    closeEditor();
    if (originalUrl) URL.revokeObjectURL(originalUrl);
    originalUrl = URL.createObjectURL(record.photo);
    get('original-photo').src = originalUrl;
    get('original-photo').alt = 'Original photograph for ' + record.title;
    get('original-preview').hidden = false;
    get('portrait-view').hidden = false;
    get('photo-title').textContent = record.title;
    stage.style.setProperty('--image-ratio',String(model.width / model.height / (1 - 2 * paperEdge)));
    regionCount.max = String(Math.min(portrait.maxRegions, model.width * model.height));
    regionCount.value = String(record.count);
    keyboardPoint = {x:.5,y:.5};
    get('portrait-cursor').hidden = true;
    setZoom(1);
    renderPortrait();
    renderPanels();
  }

  goalInput.min = String(portrait.minRegions);
  goalInput.max = String(portrait.maxRegions);
  get('photo-goal-range').textContent = goalInput.min + '–' + formattedCount.format(portrait.maxRegions);

  get('choose-photo').addEventListener('click', () => {
    if (busy || photoDialog.open || dialog.open) return;
    goalInput.value = String(portrait.defaultRegions);
    photoMessage();
    photoDialog.showModal();
    if (!window.matchMedia('(pointer: coarse)').matches) {
      goalInput.focus();
      goalInput.select();
    }
  });

  photoForm.addEventListener('submit', event => {
    event.preventDefault();
    if (busy || !photoDialog.open) return;
    photoMessage();
    mainPhoto.click();
  });

  function dismissPhotoDialog() {
    if (!busy) photoDialog.close();
  }

  get('cancel-photo').addEventListener('click', dismissPhotoDialog);
  photoDialog.addEventListener('cancel', event => {
    event.preventDefault();
    dismissPhotoDialog();
  });
  photoDialog.addEventListener('click', event => {
    if (event.target === photoDialog) dismissPhotoDialog();
  });

  mainPhoto.addEventListener('change', () => {
    const file = mainPhoto.files[0];
    mainPhoto.value = '';
    if (!file || busy || !photoDialog.open || !goalInput.reportValidity()) return;
    const requestedCount = goalInput.valueAsNumber;
    void run(async () => {
      message();
      progress.hidden = false;
      progress.value = 10;
      photoMessage('Reading your photograph…');
      try {
        const photo = await journal.validatePhoto(file);
        const image = await readImage(photo);
        progress.value = 45;
        photoMessage('Dividing your photograph…');
        await new Promise(requestAnimationFrame);
        const nextModel = portrait.create(image, requestedCount);
        const count = nextModel.seeds.length;
        progress.value = 80;
        const title = file.name.replace(/\.[^.]+$/,'').replace(/[_-]+/g,' ').trim().slice(0,120);
        const record = await journal.save({
          title:title || 'Untitled photograph', photo, createdAt:Date.now(),
          count, layouts:{[count]:emptyLayout()}
        });
        remember(record);
        await openPhoto(record,nextModel);
        progress.value = 100;
        photoDialog.close();
        message(count < requestedCount ? 'This small photo can hold ' + countText(count) + '.' : '');
        canvas.focus();
      } finally {
        progress.hidden = true;
      }
    }, photoMessage);
  });

  async function changeRegionCount(count) {
    if (count === current.count) return;
    const nextModel = portrait.withRegionCount(model, count);
    const updated = await journal.save({
      ...current, count,
      layouts:{...current.layouts, [count]:current.layouts[count] ?? emptyLayout()}
    });
    remember(updated);
    model = nextModel;
    selected = null;
    regionCount.value = String(updated.count);
    renderPortrait();
    renderPanels();
    message();
  }

  regionForm.addEventListener('submit', event => {
    event.preventDefault();
    if (!model || busy || dialog.open || !regionCount.checkValidity()) return;
    void run(() => changeRegionCount(regionCount.valueAsNumber));
  });

  canvas.addEventListener('click', event => {
    if (!model || busy || dragged) return;
    get('portrait-cursor').hidden = true;
    const rect = canvas.getBoundingClientRect();
    reveal(portrait.pointAt(model,(event.clientX - rect.left) / rect.width,(event.clientY - rect.top) / rect.height));
  });

  canvas.addEventListener('pointerdown', event => {
    dragged = false;
    if (zoom <= 1 || event.button !== 0 || busy) return;
    drag = {id:event.pointerId, x:event.clientX,y:event.clientY,panX:pan.x,panY:pan.y};
  });
  canvas.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!dragged && Math.hypot(dx,dy) < 5) return;
    if (!dragged) canvas.setPointerCapture(event.pointerId);
    dragged = true;
    pan = {x:drag.panX + dx,y:drag.panY + dy};
    applyView();
  });
  for (const type of ['pointerup','pointercancel','lostpointercapture']) {
    canvas.addEventListener(type, () => { drag = null; });
  }

  canvas.addEventListener('keydown', event => {
    if (!model || busy) return;
    const move = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      reveal(portrait.pointAt(model, keyboardPoint.x, keyboardPoint.y), true);
    } else if (Object.hasOwn(move,event.key)) {
      event.preventDefault();
      const [dx,dy] = move[event.key];
      const cellStep = Math.sqrt(model.width * model.height / current.count) / 4;
      function moveAxis(point, delta, length) {
        const step = event.shiftKey ? 1 : Math.max(1, Math.round(Math.min(cellStep, length * .025)));
        const pixel = Math.floor(point * length) + delta * step;
        return (Math.min(length - 1, Math.max(0, pixel)) + .5) / length;
      }
      keyboardPoint.x = moveAxis(keyboardPoint.x, dx, model.width);
      keyboardPoint.y = moveAxis(keyboardPoint.y, dy, model.height);
      const indicator = get('portrait-cursor');
      indicator.style.left = (paperEdge + (1-2*paperEdge)*keyboardPoint.x)*100 + '%';
      indicator.style.top = keyboardPoint.y*100 + '%';
      indicator.hidden = false;
    }
  });
  canvas.addEventListener('blur', () => { get('portrait-cursor').hidden = true; });

  get('zoom-in').addEventListener('click', () => setZoom(zoom * 1.45));
  get('zoom-out').addEventListener('click', () => setZoom(zoom / 1.45));
  get('zoom-reset').addEventListener('click', () => setZoom(1));
  window.addEventListener('resize',applyView);
  get('show-regions').addEventListener('click', () => {
    showGeometry = !showGeometry;
    get('show-regions').setAttribute('aria-pressed',String(showGeometry));
    get('diagram-help').hidden = !showGeometry;
    renderPortrait();
  });

  note.addEventListener('input',updateSave);
  editor.addEventListener('submit', event => {
    event.preventDefault();
    if (busy || validatingAttachment || editingRegion === null) return;
    const text = note.value.trim();
    if (!text && !attachment) {
      formError('Write a note or attach a photo to keep this region lit.');
      return;
    }
    const previous = editedMemory();
    const record = {id:previous?.id ?? crypto.randomUUID(), region:editingRegion, text,
      photo:attachment, savedAt:previous?.savedAt ?? Date.now()};
    const memories = previous ? currentMemories().map(memory => memory.id === previous.id ? record : memory)
      : [...currentMemories(),record];
    void run(async () => {
      await commitMemories(memories);
      selected = record.region;
      closeEditor();
      message();
      renderPortrait();
      renderPanels();
      canvas.focus({preventScroll:true});
    },formError);
  });

  attachmentInput.addEventListener('change', async () => {
    const file = attachmentInput.files[0];
    attachmentInput.value = '';
    if (!file) return;
    const version = ++attachmentVersion;
    validatingAttachment = true;
    formError();
    setBusy(busy);
    try {
      const photo = await journal.validatePhoto(file);
      if (version === attachmentVersion) setAttachment(photo);
    } catch (error) {
      if (version === attachmentVersion) formError(failureText(error));
    } finally {
      if (version === attachmentVersion) {
        validatingAttachment = false;
        setBusy(busy);
      }
    }
  });
  get('remove-photo').addEventListener('click', () => {
    attachmentVersion++;
    validatingAttachment = false;
    setAttachment(null);
    setBusy(busy);
  });
  function dismissEditor() {
    if (busy || !canLeaveEditor()) return;
    if (!editedMemory()) selected = null;
    closeEditor();
    renderPortrait();
    renderPanels();
    canvas.focus({preventScroll:true});
  }

  get('cancel-memory').addEventListener('click',dismissEditor);
  dialog.addEventListener('cancel',event => {
    event.preventDefault();
    dismissEditor();
  });
  dialog.addEventListener('click',event => {
    if (event.target === dialog) dismissEditor();
  });
  get('delete-memory').addEventListener('click', () => {
    const memory = editedMemory();
    if (!memory || busy || !window.confirm('Delete this memory?')) return;
    void run(async () => {
      await commitMemories(currentMemories().filter(item => item.id !== memory.id));
      selected = null;
      closeEditor();
      message();
      renderPortrait();
      renderPanels();
      canvas.focus({preventScroll:true});
    },formError);
  });

  const backupInput = get('backup-file');
  get('import-backup').addEventListener('click', () => backupInput.click());
  backupInput.addEventListener('change', () => {
    const file = backupInput.files[0];
    backupInput.value = '';
    if (!file || !canLeaveEditor()) return;
    void run(async () => {
      const imported = await journal.restore(file);
      photos = await journal.list();
      if (imported.length) await openPhoto(imported[0]);
      else renderPanels();
      message(imported.length ? 'Backup imported.' : 'The backup contains no photographs.');
    });
  });
  get('export-backup').addEventListener('click', () => {
    void run(async () => {
      const url = URL.createObjectURL(await journal.backup());
      const link = document.createElement('a');
      link.href = url;
      link.download = 'the-warmth-we-keep-regions.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url),30_000);
    });
  });

  (async () => {
    try {
      photos = await journal.list();
      if (photos.length) await openPhoto(photos[0]);
      else renderPanels();
    } catch (error) {
      message(failureText(error));
    } finally {
      setBusy(false);
    }
  })();
})();
