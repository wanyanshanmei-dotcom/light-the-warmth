(() => {
  'use strict';

  const maxEdge = 800;
  const minRegions = 1;
  const maxRegions = 5000;
  const defaultRegions = 100;
  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

  function seedCoordinate(slot, slots, length, jitter) {
    const left = Math.floor(slot * length / slots);
    const right = Math.floor((slot + 1) * length / slots) - 1;
    const pixel = Math.floor((slot + .5 + jitter) * length / slots);
    return clamp(pixel, left, right) + .5;
  }

  function seedPositions(count, width, height) {
    // Place one seed per slot. Bound row capacity for very small or narrow images.
    const idealRows = Math.round(Math.sqrt(count * height / width));
    const rows = clamp(idealRows, Math.ceil(count / width), Math.min(count, height));
    const seeds = [];
    for (let row = 0; row < rows; row++) {
      const columns = Math.floor(count / rows) + Number(row < count % rows);
      for (let column = 0; column < columns; column++) {
        const ordinal = seeds.length + 1;
        const jitterX = (ordinal * .61803398875 % 1 - .5) * .48;
        const jitterY = (ordinal * .41421356237 % 1 - .5) * .48;
        seeds.push([
          seedCoordinate(column, columns, width, jitterX),
          seedCoordinate(row, rows, height, jitterY),
        ]);
      }
    }
    return seeds;
  }

  function nearestInEachRow(seeds, width, height) {
    const rows = Array.from({ length: height }, () => []);
    const seedColumns = Uint16Array.from(seeds, ([x, y], index) => {
      rows[Math.floor(y)].push(index);
      return Math.floor(x);
    });
    const rowLabels = new Uint16Array(width * height);
    const occupiedRows = [];
    for (let y = 0; y < height; y++) {
      const row = rows[y];
      if (!row.length) continue;
      occupiedRows.push(y);
      let closest = 0;
      for (let x = 0; x < width; x++) {
        // Each row inherits increasing x and original seed order. At the midpoint, keep the earlier seed.
        while (closest + 1 < row.length &&
          2 * x > seedColumns[row[closest]] + seedColumns[row[closest + 1]]) {
          closest++;
        }
        rowLabels[y * width + x] = row[closest];
      }
    }
    return { rowLabels, seedColumns, occupiedRows };
  }

  function partition(count, width, height) {
    const seeds = seedPositions(count, width, height);
    const { rowLabels, seedColumns, occupiedRows } = nearestInEachRow(seeds, width, height);
    const labels = new Uint16Array(width * height);
    const counts = new Uint32Array(count);
    const envelopeRows = new Uint16Array(occupiedRows.length);
    const starts = new Uint16Array(occupiedRows.length);
    for (let x = 0; x < width; x++) {
      let length = 0;
      // In each column a candidate row costs (y - row)^2 plus its horizontal squared distance.
      // Keep only the parabolas that win somewhere and the first integer pixel where each wins.
      for (const row of occupiedRows) {
        const seed = rowLabels[row * width + x];
        const dx = x - seedColumns[seed];
        let start = 0;
        while (length > 0) {
          const previousRow = envelopeRows[length - 1];
          const previousSeed = rowLabels[previousRow * width + x];
          const previousDx = x - seedColumns[previousSeed];
          const crossing = (row * row + dx * dx - previousRow * previousRow - previousDx * previousDx) /
            (2 * (row - previousRow));
          // At an exact crossing, the lower seed index wins, even if it is on a later row.
          start = seed < previousSeed ? Math.ceil(crossing) : Math.floor(crossing) + 1;
          if (start > starts[length - 1]) break;
          length--;
        }
        if (length === 0) start = 0;
        if (start >= height) continue;
        envelopeRows[length] = row;
        starts[length] = start;
        length++;
      }

      let winner = 0;
      for (let y = 0; y < height; y++) {
        if (winner + 1 < length && y === starts[winner + 1]) winner++;
        const seed = rowLabels[envelopeRows[winner] * width + x];
        labels[y * width + x] = seed;
        counts[seed]++;
      }
    }
    return { seeds, labels, counts };
  }

  function uniformVeil(original) {
    const { width, height, data } = original;
    const radius = Math.max(1, Math.round(Math.min(width, height) * .015));
    const windowSize = 2 * radius + 1;
    const horizontal = new Float32Array(data.length);
    const vertical = new Float32Array(data.length);
    const clampX = x => clamp(x, 0, width - 1);
    const clampY = y => clamp(y, 0, height - 1);
    let input = data;

    for (let pass = 0; pass < 3; pass++) {
      for (let y = 0; y < height; y++) {
        const row = y * width;
        for (let channel = 0; channel < 3; channel++) {
          let sum = 0;
          for (let step = -radius; step <= radius; step++) {
            sum += input[4 * (row + clampX(step)) + channel];
          }
          for (let x = 0; x < width; x++) {
            horizontal[4 * (row + x) + channel] = sum / windowSize;
            sum += input[4 * (row + clampX(x + radius + 1)) + channel] -
              input[4 * (row + clampX(x - radius)) + channel];
          }
        }
      }
      for (let x = 0; x < width; x++) {
        for (let channel = 0; channel < 3; channel++) {
          let sum = 0;
          for (let step = -radius; step <= radius; step++) {
            sum += horizontal[4 * (clampY(step) * width + x) + channel];
          }
          for (let y = 0; y < height; y++) {
            vertical[4 * (y * width + x) + channel] = sum / windowSize;
            sum += horizontal[4 * (clampY(y + radius + 1) * width + x) + channel] -
              horizontal[4 * (clampY(y - radius) * width + x) + channel];
          }
        }
      }
      input = vertical;
    }

    const muted = new ImageData(width, height);
    const veil = .22;
    const unlitBrightness = .76;
    for (let i = 0; i < data.length; i += 4) {
      const r = vertical[i];
      const g = vertical[i + 1];
      const b = vertical[i + 2];
      const gray = .2126 * r + .7152 * g + .0722 * b;
      muted.data[i] = unlitBrightness * ((.70 * r + .30 * gray) * (1 - veil) + 232 * veil);
      muted.data[i + 1] = unlitBrightness * ((.70 * g + .30 * gray) * (1 - veil) + 214 * veil);
      muted.data[i + 2] = unlitBrightness * ((.70 * b + .30 * gray) * (1 - veil) + 189 * veil);
      muted.data[i + 3] = data[i + 3];
    }
    return muted;
  }

  function withRegionCount(model, count) {
    const { width, height, original, muted } = model;
    const limit = Math.min(maxRegions, width * height);
    const regionCount = clamp(Number.isInteger(count) ? count : defaultRegions, minRegions, limit);
    if (model.seeds?.length === regionCount) return model;
    return {
      width, height, original, muted,
      ...partition(regionCount, width, height),
      reveal: null,
      outline: null,
    };
  }

  function create(sourceImage, count = defaultRegions) {
    const sourceWidth = sourceImage.naturalWidth ?? sourceImage.width;
    const sourceHeight = sourceImage.naturalHeight ?? sourceImage.height;
    if (sourceWidth < 1 || sourceHeight < 1) throw new Error('This photograph could not be read.');
    const scale = Math.min(1, maxEdge / Math.max(sourceWidth, sourceHeight));
    const width = Math.max(1, Math.round(sourceWidth * scale));
    const height = Math.max(1, Math.round(sourceHeight * scale));
    const buffer = document.createElement('canvas');
    buffer.width = width;
    buffer.height = height;
    const context = buffer.getContext('2d');
    context.imageSmoothingQuality = 'high';
    context.drawImage(sourceImage, 0, 0, width, height);
    const original = context.getImageData(0, 0, width, height);
    const muted = uniformVeil(original);
    return withRegionCount({ width, height, original, muted }, count);
  }

  function pointAt(model, normalizedX, normalizedY) {
    const { width, height, labels } = model;
    const x = clamp(Math.floor(normalizedX * width), 0, width - 1);
    const y = clamp(Math.floor(normalizedY * height), 0, height - 1);
    return labels[y * width + x];
  }

  function gaussianMask({ width, height, labels, seeds }, active) {
    // Small cells need a narrower blend to show the photograph clearly at their center.
    const sigma = clamp(Math.sqrt(labels.length / seeds.length) / 5, .5, 4);
    const radius = Math.ceil(3 * sigma);
    const kernel = Float64Array.from({ length: 2 * radius + 1 }, (_, i) =>
      Math.exp(-.5 * ((i - radius) / sigma) ** 2));
    const kernelTotal = kernel.reduce((total, weight) => total + weight, 0);
    for (let i = 0; i < kernel.length; i++) kernel[i] /= kernelTotal;

    const horizontal = new Float32Array(labels.length);
    const weights = new Float32Array(labels.length);
    const sampleColumns = Array.from({ length: width }, (_, x) =>
      kernel.map((_, i) => clamp(x + i - radius, 0, width - 1)));
    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        let sum = 0;
        const columns = sampleColumns[x];
        for (let i = 0; i < kernel.length; i++) {
          sum += kernel[i] * active[labels[row + columns[i]]];
        }
        horizontal[row + x] = sum;
      }
    }
    for (let y = 0; y < height; y++) {
      const sampleRows = kernel.map((_, i) => clamp(y + i - radius, 0, height - 1) * width);
      for (let x = 0; x < width; x++) {
        let sum = 0;
        for (let i = 0; i < kernel.length; i++) sum += kernel[i] * horizontal[sampleRows[i] + x];
        weights[y * width + x] = sum;
      }
    }
    return weights;
  }

  function portraitImage(model, litSet) {
    const { original, muted } = model;
    const active = new Uint8Array(model.seeds.length);
    for (const region of litSet) active[region] = 1;
    if (!active.some(Boolean)) return muted;
    if (active.every(Boolean)) return original;
    if (model.reveal && active.every((value, index) => value === model.reveal.active[index])) {
      return model.reveal.image;
    }

    // Feather the union of selected regions so adjoining regions share no visual seam.
    const weights = gaussianMask(model, active);
    const image = new ImageData(model.width, model.height);
    for (let i = 0; i < weights.length; i++) {
      const pixel = 4 * i;
      for (let channel = 0; channel < 4; channel++) {
        const p = pixel + channel;
        image.data[p] = muted.data[p] + (original.data[p] - muted.data[p]) * weights[i];
      }
    }
    model.reveal = { active, image };
    return image;
  }

  function regionOutlines({ width, height, labels, seeds }) {
    const full = new Path2D();
    const paths = Array.from({ length: seeds.length }, () => new Path2D());
    function line(x1, y1, x2, y2, first, second) {
      full.moveTo(x1, y1);
      full.lineTo(x2, y2);
      paths[first].moveTo(x1, y1);
      paths[first].lineTo(x2, y2);
      if (second === undefined) return;
      paths[second].moveTo(x1, y1);
      paths[second].lineTo(x2, y2);
    }
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const pixel = y * width + x;
        const current = labels[pixel];
        if (x === 0) line(0, y, 0, y + 1, current);
        if (y === 0) line(x, 0, x + 1, 0, current);
        if (x === width - 1) line(width, y, width, y + 1, current);
        else if (labels[pixel + 1] !== current) line(x + 1, y, x + 1, y + 1, current, labels[pixel + 1]);
        if (y === height - 1) line(x, height, x + 1, height, current);
        else if (labels[pixel + width] !== current) line(x, y + 1, x + 1, y + 1, current, labels[pixel + width]);
      }
    }
    return { full, paths };
  }

  function draw(canvas, model, litSet = [], showGeometry = false, selected = null) {
    if (canvas.width !== model.width) canvas.width = model.width;
    if (canvas.height !== model.height) canvas.height = model.height;
    const context = canvas.getContext('2d');
    context.putImageData(portraitImage(model, litSet), 0, 0);
    if (!showGeometry) return;

    model.outline ??= regionOutlines(model);
    context.lineWidth = 1;
    context.strokeStyle = '#f5deb080';
    context.stroke(model.outline.full);
    if (model.outline.paths[selected]) {
      context.lineWidth = 1.5;
      context.strokeStyle = '#ffe7b1';
      context.stroke(model.outline.paths[selected]);
    }
    for (const [x, y] of model.seeds) {
      context.beginPath();
      context.arc(x, y, 2.7, 0, 2 * Math.PI);
      context.fillStyle = '#191c16';
      context.fill();
      context.beginPath();
      context.arc(x, y, 1.65, 0, 2 * Math.PI);
      context.fillStyle = '#fff0c6';
      context.fill();
    }
  }

  window.WarmthVoronoi = Object.freeze({ create, withRegionCount, pointAt, draw, minRegions, maxRegions, defaultRegions });
})();
