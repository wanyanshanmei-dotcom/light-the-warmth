const DATABASE = 'light-the-warmth';
const STORE = 'artwork';
const JOURNAL = 'journal';
const BACKUP_KIND = 'light-the-warmth-journal';
const LEGACY_BACKUP_KIND = 'light-the-warmth-artwork';

const MIB = 1024 * 1024;
const MAX_IMAGE_BYTES = 24 * MIB;
const MAX_ARTWORK_IMAGE_BYTES = 42 * MIB;
const MAX_LEGACY_BACKUP_BYTES = 64 * MIB;
const MAX_BACKUP_BYTES = 256 * MIB;
const MAX_POINTS = 50000;
const MAX_IMAGE_SIDE = 16384;
const MAX_IMAGE_PIXELS = 68 * 1024 * 1024;
const MAX_MEMORY_TEXT = 100000;
const MAX_TOTAL_TEXT = 2000000;
const MAX_TITLE = 120;

const RASTER_TYPES = new Set([
  'image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/bmp',
  'image/avif', 'image/heic', 'image/heif',
]);

function openDatabase() {
  return new Promise((resolve, reject) => {
    let request;
    try {
      request = indexedDB.open(DATABASE, 2);
    } catch (error) {
      reject(new Error('This browser is not allowing local photo storage.', { cause: error }));
      return;
    }
    let abandoned = false;
    const timer = setTimeout(() => {
      fail(new Error('Local photo storage is taking too long to open. Reload this page to try again.'));
    }, 12_000);

    function fail(error) {
      clearTimeout(timer);
      abandoned = true;
      reject(error);
    }

    request.onupgradeneeded = (event) => {
      const journal = request.result.createObjectStore(JOURNAL);
      if (event.oldVersion === 0) {
        request.result.createObjectStore(STORE);
        return;
      }

      const store = request.transaction.objectStore(STORE);
      const previous = store.get('current');
      previous.onsuccess = () => {
        if (previous.result === undefined) return;
        const artwork = { ...previous.result, id: 'first-photo', title: 'First photo', createdAt: null };
        store.add(artwork, artwork.id);
        journal.add(journalEntry(artwork), artwork.id);
        store.delete('current');
      };
    };
    request.onerror = () => fail(new Error('Local photo storage is unavailable.', { cause: request.error }));
    request.onblocked = () => fail(new Error('Close other tabs open to this artwork and try again.'));
    request.onsuccess = () => {
      clearTimeout(timer);
      const database = request.result;
      if (abandoned) {
        database.close();
        return;
      }
      database.onversionchange = () => database.close();
      resolve(database);
    };
  });
}

async function useStores(stores, mode, operation) {
  const database = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(stores, mode);
      const request = operation(transaction);
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => {
        reject(new Error('The artwork could not be saved or read on this device.', {
          cause: transaction.error ?? request.error,
        }));
      };
    });
  } finally {
    database.close();
  }
}

function journalEntry({ id, title, createdAt, photo, memories }) {
  return { id, title, createdAt, photo, memoryCount: memories.length };
}

function validateDate(value) {
  if (value == null) return null;
  if (!Number.isInteger(value) || value < 0 || value > 8.64e15) {
    throw new Error('The journal contains an invalid date.');
  }
  return value;
}

function normalizeEntry({ id, title, createdAt }) {
  const name = typeof title === 'string' ? title.trim() : '';
  if (name.length > MAX_TITLE) throw new Error('Use a photo title of up to 120 characters.');
  if (id !== undefined && (typeof id !== 'string' || !id.trim() || id.length > 128 || id === 'current')) {
    throw new Error('The journal contains an invalid photo identifier.');
  }
  return { id, title: name || 'Untitled photo', createdAt: validateDate(createdAt) };
}

function checkPhotoSize(size) {
  if (size < 1 || size > MAX_IMAGE_BYTES) {
    throw new Error('Each image must be between 1 byte and 24 MB.');
  }
  return size;
}

function blobSize(photo) {
  if (!(photo instanceof Blob)) throw new Error('A saved photograph is missing or invalid.');
  return checkPhotoSize(photo.size);
}

function encodedSize(photo) {
  if (!photo || !RASTER_TYPES.has(photo.type) || typeof photo.data !== 'string') {
    throw new Error('The backup contains an unsupported photograph.');
  }
  const { data } = photo;
  if (!data.length || data.length % 4 !== 0) {
    throw new Error('The backup contains invalid photograph data.');
  }
  const padding = data.endsWith('==') ? 2 : Number(data.endsWith('='));
  const size = checkPhotoSize(data.length / 4 * 3 - padding);
  if (/[^A-Za-z0-9+/]/.test(data.slice(0, data.length - padding))) {
    throw new Error('The backup contains invalid photograph data.');
  }
  return size;
}

function normalizeToneField(field) {
  const { width, height, data } = field ?? {};
  const bytes = width * height * 3;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1
    || width > 128 || height > 128 || typeof data !== 'string'
    || data.length !== bytes * 4 / 3 || !/^[A-Za-z0-9+/]+$/.test(data)) {
    throw new Error('The artwork has an invalid tone layer.');
  }
  return { width, height, data };
}

function normalizeArtwork(value, photoSize) {
  if (!value || !Number.isInteger(value.width) || !Number.isInteger(value.height)
    || value.width < 1 || value.height < 1
    || value.width > MAX_IMAGE_SIDE || value.height > MAX_IMAGE_SIDE) {
    throw new Error('The artwork has invalid dimensions.');
  }
  if (!Array.isArray(value.points) || !value.points.length || value.points.length > MAX_POINTS) {
    throw new Error('The artwork has an invalid number of points.');
  }
  if (!Array.isArray(value.memories) || value.memories.length > value.points.length) {
    throw new Error('The artwork has an invalid memory list.');
  }

  const points = Array.from(value.points, (point) => {
    const { x, y, t, f, e, h, r } = point ?? {};
    const optionals = { f, e, h, r };
    const entries = Object.entries(optionals).filter(([, coordinate]) => coordinate !== undefined);
    if (![x, y, t, ...entries.map(([, coordinate]) => coordinate)].every(isNormalized)
      || (r !== undefined && r < 0.45)) {
      throw new Error('The artwork has an invalid point.');
    }
    return { x, y, t, ...Object.fromEntries(entries) };
  });

  const memoryPoints = new Set();
  const identifiers = new Set();
  let imageBytes = photoSize(value.photo);
  let textLength = 0;
  const memories = Array.from(value.memories, (memory) => {
    if (!memory || !Number.isInteger(memory.point) || memory.point < 0
      || memory.point >= points.length || memoryPoints.has(memory.point)) {
      throw new Error('A memory has a missing or duplicate point.');
    }
    const { id, photo, point, text } = memory;
    if (typeof id !== 'string' || !id.trim() || id.length > 128 || identifiers.has(id)) {
      throw new Error('A memory has a missing or duplicate identifier.');
    }
    if (typeof text !== 'string' || text.length > MAX_MEMORY_TEXT) {
      throw new Error('A memory has invalid text.');
    }
    if (!text.trim() && photo === null) {
      throw new Error('Each memory needs a photograph or some text.');
    }
    if (photo !== null) imageBytes += photoSize(photo);
    if (imageBytes > MAX_ARTWORK_IMAGE_BYTES) {
      throw new Error('The artwork can contain up to 42 MB of photographs in total.');
    }
    textLength += text.length;
    if (textLength > MAX_TOTAL_TEXT) throw new Error('The artwork contains too much memory text.');
    memoryPoints.add(point);
    identifiers.add(id);
    const savedAt = validateDate(memory.savedAt);
    const entry = { point, text, photo, id };
    if (savedAt !== null) entry.savedAt = savedAt;
    return entry;
  });

  const artwork = { photo: value.photo, width: value.width, height: value.height, points, memories };
  if (value.crop !== undefined) {
    const { left, top, right, bottom } = value.crop ?? {};
    if (![left, top, right, bottom].every(isNormalized) || right - left < 0.10 || bottom - top < 0.10) {
      throw new Error('The artwork has an invalid photograph crop.');
    }
    artwork.crop = { left, top, right, bottom };
  }
  if (value.frame !== undefined) {
    const { width, height } = value.frame ?? {};
    if (!artwork.crop || !Number.isInteger(width) || !Number.isInteger(height)
      || Math.min(width, height) < 1 || Math.max(width, height) > MAX_IMAGE_SIDE) {
      throw new Error('The artwork has an invalid original frame.');
    }
    artwork.frame = { width, height };
  }
  if (value.toneField !== undefined) artwork.toneField = normalizeToneField(value.toneField);
  if (value.style === 'ink') artwork.style = value.style;
  if (value.memoryOrder === 'eye-first') artwork.memoryOrder = value.memoryOrder;
  if (value.eyeGuides !== undefined) {
    if (!Array.isArray(value.eyeGuides) || value.eyeGuides.length > 8) {
      throw new Error('The artwork has invalid eye guides.');
    }
    artwork.eyeGuides = Array.from(value.eyeGuides, guide => {
      const { x, y } = guide ?? {};
      if (!isNormalized(x) || !isNormalized(y)) throw new Error('The artwork has an invalid eye guide.');
      return { x, y };
    });
  }
  return artwork;
}

function isNormalized(value) {
  return Number.isFinite(value) && value >= 0 && value <= 1;
}

export async function listArtworks() {
  const entries = await useStores([JOURNAL], 'readonly', (transaction) => transaction.objectStore(JOURNAL).getAll());
  return entries.sort((left, right) => (right.createdAt ?? 0) - (left.createdAt ?? 0));
}

export async function loadArtwork(id) {
  const key = id ?? (await listArtworks())[0]?.id;
  if (key === undefined) return null;
  const value = await useStores([STORE], 'readonly', (transaction) => transaction.objectStore(STORE).get(key));
  return value === undefined ? null : {
    ...normalizeArtwork(value, blobSize),
    ...normalizeEntry(value),
    revision: value.revision,
  };
}

export async function saveArtwork(artwork, expectedRevision) {
  const entry = normalizeEntry(artwork);
  const snapshot = {
    ...normalizeArtwork(artwork, blobSize),
    ...entry,
    id: entry.id ?? crypto.randomUUID(),
    createdAt: entry.id === undefined ? entry.createdAt ?? Date.now() : entry.createdAt,
    revision: crypto.randomUUID(),
  };
  let conflict = false;
  await useStores([STORE, JOURNAL], 'readwrite', (transaction) => {
    const store = transaction.objectStore(STORE);
    const journal = transaction.objectStore(JOURNAL);
    const metadata = journalEntry(snapshot);
    if (entry.id === undefined) {
      journal.add(metadata, snapshot.id);
      return store.add(snapshot, snapshot.id);
    }
    const request = store.get(snapshot.id);
    request.onsuccess = () => {
      conflict = request.result === undefined || request.result.revision !== expectedRevision;
      if (conflict) return;
      store.put(snapshot, snapshot.id);
      journal.put(metadata, snapshot.id);
    };
    return request;
  });
  if (conflict) throw new Error('This artwork changed in another tab. Keep a copy of any new note, then reload before making another change.');
  return snapshot;
}

function signatureType(bytes) {
  const four = (offset) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte)) {
    return 'image/png';
  }
  if (four(0) === 'GIF8' && (bytes[4] === 55 || bytes[4] === 57) && bytes[5] === 97) {
    return 'image/gif';
  }
  if (four(0) === 'RIFF' && four(8) === 'WEBP') return 'image/webp';
  if (bytes[0] === 66 && bytes[1] === 77) return 'image/bmp';
  if (bytes.length < 16 || four(4) !== 'ftyp') return null;

  const brands = [four(8)];
  const ftypSize = new DataView(bytes.buffer, bytes.byteOffset).getUint32(0);
  for (let offset = 16; offset + 4 <= Math.min(bytes.length, ftypSize, 4096); offset += 4) {
    brands.push(four(offset));
  }
  if (brands.some((brand) => ['avif', 'avis'].includes(brand))) return 'image/avif';
  if (brands.some((brand) => /^hei[cxms]$|^hev[cxms]$/.test(brand))) return 'image/heic';
  if (brands.some((brand) => ['mif1', 'msf1', 'heif'].includes(brand))) return 'image/heif';
  return null;
}

function encodeBase64(bytes) {
  if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
  const chunks = [];
  const chunkSize = 3 * 8192;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))));
  }
  return chunks.join('');
}

function decodeBase64(data) {
  if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(data);
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < bytes.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function encodePhoto(photo) {
  const bytes = new Uint8Array(await photo.arrayBuffer());
  const type = signatureType(bytes);
  if (!type) throw new Error('The artwork contains an unsupported photograph.');
  return { type, data: encodeBase64(bytes) };
}

function checkBrowserImage(photo) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    const source = URL.createObjectURL(photo);
    image.onload = () => {
      URL.revokeObjectURL(source);
      const { naturalWidth: width, naturalHeight: height } = image;
      if (!width || !height || width > MAX_IMAGE_SIDE || height > MAX_IMAGE_SIDE
        || width * height > MAX_IMAGE_PIXELS) {
        reject(new Error('The photograph has too many pixels to open.'));
        return;
      }
      resolve();
    };
    image.onerror = () => {
      URL.revokeObjectURL(source);
      reject(new Error('This browser could not open the photograph.'));
    };
    image.src = source;
  });
}

export async function validatePhoto(file) {
  blobSize(file);
  const prefix = new Uint8Array(await file.slice(0, 4096).arrayBuffer());
  const type = signatureType(prefix);
  if (!type) throw new Error('Choose a JPEG, PNG, WebP, GIF, BMP, AVIF, or HEIF photograph.');
  const photo = file.type === type ? file : file.slice(0, file.size, type);
  await checkBrowserImage(photo);
  return photo;
}

async function restorePhoto(entry) {
  let bytes;
  try {
    bytes = decodeBase64(entry.data);
  } catch (error) {
    throw new Error('The backup contains invalid photograph data.', { cause: error });
  }
  if (signatureType(bytes) !== entry.type) {
    throw new Error('The backup contains an unsupported or damaged photograph.');
  }
  const photo = new Blob([bytes], { type: entry.type });
  await checkBrowserImage(photo);
  return photo;
}

export async function makeBackup() {
  const artworks = await useStores([STORE], 'readonly', (transaction) => transaction.objectStore(STORE).getAll());
  const header = `{"kind":"${BACKUP_KIND}","version":2,"artworks":[`;
  const parts = [header];
  let size = header.length + 2;
  for (const [index, artwork] of artworks.entries()) {
    const data = { ...normalizeArtwork(artwork, blobSize), ...normalizeEntry(artwork) };
    data.photo = await encodePhoto(data.photo);
    for (const memory of data.memories) {
      if (memory.photo !== null) memory.photo = await encodePhoto(memory.photo);
    }
    const part = new Blob([index ? ',' : '', JSON.stringify(data)]);
    size += part.size;
    if (size > MAX_BACKUP_BYTES) throw new Error('The journal is too large to back up.');
    parts.push(part);
  }
  parts.push(']}');
  return new Blob(parts, { type: 'application/json' });
}

async function readBackup(file) {
  if (!(file instanceof Blob) || !file.size || file.size > MAX_BACKUP_BYTES) {
    throw new Error('Choose a valid journal backup of up to 256 MB.');
  }

  let parsed;
  try {
    parsed = JSON.parse(await file.text());
  } catch (error) {
    throw new Error('The backup could not be read as JSON.', { cause: error });
  }
  let entries;
  if (parsed?.kind === LEGACY_BACKUP_KIND && parsed.version === 1) {
    if (file.size > MAX_LEGACY_BACKUP_BYTES) throw new Error('Choose an older photo backup of up to 64 MB.');
    entries = [parsed.artwork];
  } else if (parsed?.kind === BACKUP_KIND && parsed.version === 2 && Array.isArray(parsed.artworks)) {
    entries = parsed.artworks;
  } else {
    throw new Error('This file is not a supported The Warmth We Keep backup.');
  }

  // Validate the entire layout and media budget before attempting any image decode.
  const identifiers = new Set();
  const artworks = entries.map((artwork) => {
    const data = { ...normalizeArtwork(artwork, encodedSize), ...normalizeEntry(artwork) };
    if (data.id !== undefined) {
      if (identifiers.has(data.id)) throw new Error('The backup contains a duplicate photo.');
      identifiers.add(data.id);
    }
    return data;
  });
  for (const artwork of artworks) {
    artwork.photo = await restorePhoto(artwork.photo);
    for (const memory of artwork.memories) {
      if (memory.photo !== null) memory.photo = await restorePhoto(memory.photo);
    }
  }
  return artworks;
}

export async function restoreBackup(file) {
  const artworks = await readBackup(file);
  const added = [];
  await useStores([STORE, JOURNAL], 'readwrite', (transaction) => {
    const store = transaction.objectStore(STORE);
    const journal = transaction.objectStore(JOURNAL);
    const request = journal.getAllKeys();
    request.onsuccess = () => {
      const occupied = new Set(request.result);
      for (const artwork of artworks) {
        // Preserve both copies if this photo has already been edited in this browser.
        const id = artwork.id === undefined || occupied.has(artwork.id) ? crypto.randomUUID() : artwork.id;
        const restored = { ...artwork, id, revision: crypto.randomUUID() };
        const metadata = journalEntry(restored);
        occupied.add(id);
        store.add(restored, id);
        journal.add(metadata, id);
        added.push(metadata);
      }
    };
    return request;
  });
  return added;
}
