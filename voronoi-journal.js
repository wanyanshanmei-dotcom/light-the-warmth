(() => {
  'use strict';

  const DATABASE = 'light-the-warmth-voronoi';
  const PHOTOS = 'photos';
  const BACKUP_KIND = 'light-the-warmth-voronoi-journal';
  const { maxRegions } = window.WarmthVoronoi;
  const MIB = 1024 * 1024;
  const MAX_IMAGE_BYTES = 24 * MIB;
  const MAX_ARTWORK_BYTES = 42 * MIB;
  const MAX_BACKUP_BYTES = 256 * MIB;
  const MAX_IMAGE_SIDE = 16384;
  const MAX_IMAGE_PIXELS = 68 * MIB;
  const PHOTO_TYPES = new Set([
    'image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/bmp',
    'image/avif', 'image/heic', 'image/heif',
  ]);

  function openDatabase() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DATABASE, 1);
      let blocked = false;
      request.onupgradeneeded = () => request.result.createObjectStore(PHOTOS, { keyPath: 'id' });
      request.onerror = () => reject(new Error('Local photo storage is unavailable.', { cause: request.error }));
      request.onblocked = () => {
        blocked = true;
        reject(new Error('Close other tabs open to this studio and try again.'));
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

  async function usePhotos(mode, operation) {
    const database = await openDatabase();
    try {
      return await new Promise((resolve, reject) => {
        const transaction = database.transaction(PHOTOS, mode);
        const request = operation(transaction.objectStore(PHOTOS));
        transaction.oncomplete = () => resolve(request.result);
        transaction.onabort = () => reject(new Error('The studio could not read or save on this device.', {
          cause: transaction.error ?? request.error,
        }));
      });
    } finally {
      database.close();
    }
  }

  function identifier() {
    if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
  }

  function isIdentifier(value) {
    return typeof value === 'string' && value.length <= 128 && Boolean(value.trim());
  }

  function isDate(value) {
    return Number.isInteger(value) && value >= 0 && value <= 8.64e15;
  }

  function isRegionCount(value) {
    return Number.isInteger(value) && value >= 1 && value <= maxRegions;
  }

  function photoSize(size) {
    if (size < 1 || size > MAX_IMAGE_BYTES) throw new Error('Each photograph must be no larger than 24 MB.');
    return size;
  }

  function blobSize(photo) {
    if (!(photo instanceof Blob)) throw new Error('A photograph is missing or invalid.');
    return photoSize(photo.size);
  }

  function encodedSize(photo) {
    if (!PHOTO_TYPES.has(photo?.type) || typeof photo.data !== 'string' || photo.data.length % 4) {
      throw new Error('The backup contains an invalid photograph.');
    }
    const padding = photo.data.endsWith('==') ? 2 : Number(photo.data.endsWith('='));
    return photoSize(3 * photo.data.length / 4 - padding);
  }

  function normalize(record, sizeOf) {
    if (!record || !isRegionCount(record.count) || !isDate(record.createdAt)) {
      throw new Error('The photograph has an invalid date or number of regions.');
    }
    const { id, photo, createdAt, count } = record;
    if (id != null && id !== '' && !isIdentifier(id)) throw new Error('The photograph has an invalid identifier.');
    const title = typeof record.title === 'string' ? record.title.trim() : '';
    if (title.length > 120) throw new Error('Use a title of up to 120 characters.');
    const boards = record.layouts ?? {};
    if (typeof boards !== 'object' || Array.isArray(boards)) throw new Error('The region layouts are invalid.');
    let totalBytes = sizeOf(photo);
    let totalText = 0;
    const layouts = {};

    for (const [key, board] of Object.entries(boards)) {
      const amount = Number(key);
      if (String(amount) !== key || !isRegionCount(amount) || !Array.isArray(board?.lit)
        || !Array.isArray(board.memories) || board.lit.length > amount || board.memories.length > amount) {
        throw new Error('The region layouts are invalid.');
      }
      const within = region => Number.isInteger(region) && region >= 0 && region < amount;
      const lit = [...board.lit];
      if (!lit.every(within) || new Set(lit).size !== lit.length) {
        throw new Error('The photograph has invalid or duplicate lit regions.');
      }
      const identifiers = new Set();
      const regions = new Set();
      const memories = board.memories.map(memory => {
        if (!memory || !within(memory.region) || !isIdentifier(memory.id) || !isDate(memory.savedAt)
          || identifiers.has(memory.id) || regions.has(memory.region)
          || typeof memory.text !== 'string' || memory.text.length > 4000) {
          throw new Error('The photograph has an invalid or duplicate memory.');
        }
        const attachment = memory.photo ?? null;
        if (attachment) totalBytes += sizeOf(attachment);
        else if (attachment !== null || !memory.text.trim()) throw new Error('Each memory needs a photograph or a note.');
        totalText += memory.text.length;
        if (totalBytes > MAX_ARTWORK_BYTES || totalText > 2_000_000) {
          throw new Error('The photograph and its memories are too large to store.');
        }
        identifiers.add(memory.id);
        regions.add(memory.region);
        const { id, region, text, savedAt } = memory;
        return { id, region, text, photo: attachment, savedAt };
      });
      layouts[key] = { lit, memories };
    }
    layouts[count] ??= { lit: [], memories: [] };
    return { id: id || undefined, title: title || 'Untitled photograph', photo, createdAt, count, layouts };
  }

  function signatureType(bytes) {
    const word = offset => String.fromCharCode(...bytes.subarray(offset, offset + 4));
    if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
    if ([137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte)) return 'image/png';
    if (word(0) === 'GIF8' && (bytes[4] === 55 || bytes[4] === 57) && bytes[5] === 97) return 'image/gif';
    if (word(0) === 'RIFF' && word(8) === 'WEBP') return 'image/webp';
    if (bytes[0] === 66 && bytes[1] === 77) return 'image/bmp';
    if (bytes.length < 16 || word(4) !== 'ftyp') return null;
    const brands = [word(8)];
    const boxEnd = new DataView(bytes.buffer, bytes.byteOffset).getUint32(0);
    for (let index = 16; index + 4 <= Math.min(bytes.length, boxEnd, 4096); index += 4) brands.push(word(index));
    if (brands.some(brand => brand === 'avif' || brand === 'avis')) return 'image/avif';
    if (brands.some(brand => /^he[iv][cxms]$/.test(brand))) return 'image/heic';
    if (brands.some(brand => ['mif1', 'msf1', 'heif'].includes(brand))) return 'image/heif';
    return null;
  }

  async function checkBrowserImage(photo) {
    const image = new Image();
    const url = URL.createObjectURL(photo);
    try {
      image.src = url;
      await image.decode();
    } catch (error) {
      throw new Error('This browser could not open the photograph.', { cause: error });
    } finally {
      URL.revokeObjectURL(url);
    }
    const { naturalWidth: width, naturalHeight: height } = image;
    if (!width || !height || Math.max(width, height) > MAX_IMAGE_SIDE || width * height > MAX_IMAGE_PIXELS) {
      throw new Error('The photograph has too many pixels to open.');
    }
  }

  async function validatePhoto(file) {
    blobSize(file);
    const type = signatureType(new Uint8Array(await file.slice(0, 4096).arrayBuffer()));
    if (!type) throw new Error('Choose a JPEG, PNG, WebP, GIF, BMP, AVIF, or HEIF photograph.');
    const photo = file.type === type ? file : file.slice(0, file.size, type);
    await checkBrowserImage(photo);
    return photo;
  }

  async function list() {
    const records = await usePhotos('readonly', store => store.getAll());
    return records.sort((left, right) => right.createdAt - left.createdAt);
  }

  async function get(id) {
    if (!isIdentifier(id)) return null;
    return await usePhotos('readonly', store => store.get(id)) ?? null;
  }

  async function save(record) {
    const safe = normalize(record, blobSize);
    const expectedRevision = record.revision;
    const snapshot = { ...safe, id: safe.id ?? identifier(), revision: identifier() };
    let conflict = false;
    await usePhotos('readwrite', store => {
      const request = store.get(snapshot.id);
      request.onsuccess = () => {
        const existing = request.result;
        conflict = existing ? !expectedRevision || expectedRevision !== existing.revision : Boolean(expectedRevision);
        if (!conflict) store.put(snapshot);
      };
      return request;
    });
    if (conflict) throw new Error('This photograph changed in another tab. Reload before saving again.');
    return snapshot;
  }

  async function encodePhoto(photo) {
    const bytes = new Uint8Array(await photo.arrayBuffer());
    const type = signatureType(bytes);
    if (!type) throw new Error('A photograph uses an unsupported format.');
    const parts = [];
    const chunkSize = 3 * 8192;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      parts.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))));
    }
    return { type, data: parts.join('') };
  }

  async function decodePhoto(photo) {
    let bytes;
    try {
      const binary = atob(photo.data);
      bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
    } catch (error) {
      throw new Error('The backup contains a damaged photograph.', { cause: error });
    }
    photoSize(bytes.length);
    if (signatureType(bytes) !== photo.type) throw new Error('The backup contains a damaged or unsupported photograph.');
    const blob = new Blob([bytes], { type: photo.type });
    await checkBrowserImage(blob);
    return blob;
  }

  async function convertPhotos(record, convert) {
    record.photo = await convert(record.photo);
    for (const board of Object.values(record.layouts)) {
      for (const memory of board.memories) {
        if (memory.photo) memory.photo = await convert(memory.photo);
      }
    }
  }

  async function backup() {
    const header = `{"kind":"${BACKUP_KIND}","version":1,"photos":[`;
    const parts = [header];
    let size = header.length + 2;
    for (const record of await list()) {
      const safe = normalize(record, blobSize);
      await convertPhotos(safe, encodePhoto);
      const part = new Blob([parts.length > 1 ? ',' : '', JSON.stringify(safe)]);
      size += part.size;
      if (size > MAX_BACKUP_BYTES) throw new Error('The journal is too large to back up.');
      parts.push(part);
    }
    parts.push(']}');
    return new Blob(parts, { type: 'application/json' });
  }

  async function restore(file) {
    if (!(file instanceof Blob) || file.size < 1 || file.size > MAX_BACKUP_BYTES) {
      throw new Error('Choose a valid journal backup of up to 256 MB.');
    }
    let parsed;
    try {
      parsed = JSON.parse(await file.text());
    } catch (error) {
      throw new Error('The backup could not be read as JSON.', { cause: error });
    }
    if (parsed?.kind !== BACKUP_KIND || parsed.version !== 1 || !Array.isArray(parsed.photos)) {
      throw new Error('Choose a backup made by this Voronoi studio.');
    }
    const records = parsed.photos.map(record => normalize(record, encodedSize));
    const ids = records.map(record => record.id).filter(Boolean);
    if (new Set(ids).size !== ids.length) throw new Error('The backup contains duplicate photographs.');
    for (const record of records) await convertPhotos(record, decodePhoto);

    const restored = [];
    await usePhotos('readwrite', store => {
      const request = store.getAllKeys();
      request.onsuccess = () => {
        const occupied = new Set(request.result);
        for (const record of records) {
          let id = record.id ?? identifier();
          while (occupied.has(id)) id = identifier();
          occupied.add(id);
          const copy = { ...record, id, revision: identifier() };
          store.add(copy);
          restored.push(copy);
        }
      };
      return request;
    });
    return restored;
  }

  window.WarmthJournal = { list, get, save, backup, restore, validatePhoto };
})();
