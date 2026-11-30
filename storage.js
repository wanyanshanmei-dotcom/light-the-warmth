const DATABASE = 'light-the-warmth';
const STORE = 'artwork';
const ARTWORK_KEY = 'current';
const BACKUP_KIND = 'light-the-warmth-artwork';
const BACKUP_VERSION = 1;

const MIB = 1024 * 1024;
const MAX_IMAGE_BYTES = 24 * MIB;
const MAX_ARTWORK_IMAGE_BYTES = 42 * MIB;
const MAX_BACKUP_BYTES = 64 * MIB;
const MAX_POINTS = 50000;
const MAX_IMAGE_SIDE = 16384;
const MAX_IMAGE_PIXELS = 68 * 1024 * 1024;
const MAX_MEMORY_TEXT = 100000;
const MAX_TOTAL_TEXT = 2000000;

const RASTER_TYPES = new Set([
  'image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/bmp',
  'image/avif', 'image/heic', 'image/heif',
]);

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    let blocked = false;
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onerror = () => reject(new Error('Local storage is unavailable.', { cause: request.error }));
    request.onblocked = () => {
      blocked = true;
      reject(new Error('Close other tabs open to this artwork and try again.'));
    };
    request.onsuccess = () => {
      const database = request.result;
      if (blocked) {
        database.close();
        return;
      }
      database.onversionchange = () => database.close();
      resolve(database);
    };
  });
}

async function useArtworkStore(mode, operation) {
  const database = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(STORE, mode);
      const request = operation(transaction.objectStore(STORE));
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
    const coordinates = point ? [point.x, point.y, point.t] : [];
    if (point?.f !== undefined) coordinates.push(point.f);
    if (!point || !coordinates.every((coordinate) => (
      Number.isFinite(coordinate) && coordinate >= 0 && coordinate <= 1
    ))) {
      throw new Error('The artwork has an invalid point.');
    }
    const { x, y, t, f } = point;
    return f === undefined ? { x, y, t } : { x, y, t, f };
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
    return { point, text, photo, id };
  });

  const artwork = { photo: value.photo, width: value.width, height: value.height, points, memories };
  if (value.toneField !== undefined) artwork.toneField = normalizeToneField(value.toneField);
  if (value.style === 'ink') artwork.style = value.style;
  return artwork;
}

export async function loadArtwork() {
  const value = await useArtworkStore('readonly', (store) => store.get(ARTWORK_KEY));
  return value === undefined ? null : { ...normalizeArtwork(value, blobSize), revision: value.revision };
}

export async function saveArtwork(artwork, expectedRevision) {
  const snapshot = { ...normalizeArtwork(artwork, blobSize), revision: crypto.randomUUID() };
  let conflict = false;
  await useArtworkStore('readwrite', (store) => {
    const request = store.get(ARTWORK_KEY);
    request.onsuccess = () => {
      conflict = request.result?.revision !== expectedRevision;
      if (!conflict) store.put(snapshot, ARTWORK_KEY);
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

export async function makeBackup(artwork) {
  const data = normalizeArtwork(artwork, blobSize);
  data.photo = await encodePhoto(data.photo);
  for (const memory of data.memories) {
    if (memory.photo !== null) memory.photo = await encodePhoto(memory.photo);
  }
  const backup = new Blob([JSON.stringify({ kind: BACKUP_KIND, version: BACKUP_VERSION, artwork: data })], {
    type: 'application/json',
  });
  if (backup.size > MAX_BACKUP_BYTES) throw new Error('The artwork is too large to back up.');
  return backup;
}

export async function readBackup(file) {
  if (!(file instanceof Blob) || !file.size || file.size > MAX_BACKUP_BYTES) {
    throw new Error('Choose a valid backup of up to 64 MB.');
  }

  let parsed;
  try {
    parsed = JSON.parse(await file.text());
  } catch (error) {
    throw new Error('The backup could not be read as JSON.', { cause: error });
  }
  if (!parsed || parsed.kind !== BACKUP_KIND || parsed.version !== BACKUP_VERSION) {
    throw new Error('This file is not a supported Light the Warmth backup.');
  }

  // Validate the entire layout and media budget before attempting any image decode.
  const data = normalizeArtwork(parsed.artwork, encodedSize);
  data.photo = await restorePhoto(data.photo);
  for (const memory of data.memories) {
    if (memory.photo !== null) memory.photo = await restorePhoto(memory.photo);
  }
  return data;
}
