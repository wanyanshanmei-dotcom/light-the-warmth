(() => {
  'use strict';

  const totalRegions = 100;
  const frame = document.getElementById('example-picture');
  const canvas = document.getElementById('example-canvas');
  const cursor = document.getElementById('example-cursor');
  const count = document.getElementById('example-count');
  const geometryButton = document.getElementById('example-geometry');
  const resetButton = document.getElementById('example-reset');
  const engine = window.WarmthVoronoi;
  let portrait;
  let lit;
  let initial;
  let showGeometry = false;
  let selected = null;
  let cursorX = .5;
  let cursorY = .5;

  function startingRegions(model) {
    const ranking = model.seeds.map(([x, y], id) => ({
      x, id, front: x + .025 * model.width * Math.sin(2 * Math.PI * y / model.height),
    })).sort((a, b) => a.front - b.front || a.id - b.id);
    const middle = model.width / 2;
    const left = ranking.filter(region => region.x < middle).slice(0, 45);
    const right = ranking.filter(region => region.x >= middle).slice(0, 5);
    return new Set([...left, ...right].map(region => region.id));
  }

  function render() {
    engine.draw(canvas, portrait, lit, showGeometry, selected);
    count.value = `${lit.size} / ${totalRegions} areas lit`;
  }

  function lightAt(x, y) {
    selected = engine.pointAt(portrait, x, y);
    lit.add(selected);
    render();
  }

  function showCursor() {
    cursor.style.left = `${cursorX * 100}%`;
    cursor.style.top = `${cursorY * 100}%`;
    cursor.hidden = false;
  }

  async function start() {
    const image = new Image();
    image.src = frame.dataset.source;
    await image.decode();
    portrait = engine.create(image, totalRegions);
    initial = startingRegions(portrait);
    lit = new Set(initial);
    render();

    canvas.addEventListener('click', event => {
      const bounds = canvas.getBoundingClientRect();
      cursor.hidden = true;
      lightAt((event.clientX - bounds.left) / bounds.width, (event.clientY - bounds.top) / bounds.height);
    });
    canvas.addEventListener('keydown', event => {
      const step = 1 / 20;
      const movement = {
        ArrowDown: [0, step], ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step],
      }[event.key];
      if (movement) {
        event.preventDefault();
        cursorX = Math.max(.01, Math.min(.99, cursorX + movement[0]));
        cursorY = Math.max(.01, Math.min(.99, cursorY + movement[1]));
        showCursor();
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        showCursor();
        lightAt(cursorX, cursorY);
      }
    });
    canvas.addEventListener('blur', () => { cursor.hidden = true; });

    geometryButton.addEventListener('click', () => {
      showGeometry = !showGeometry;
      geometryButton.setAttribute('aria-pressed', String(showGeometry));
      geometryButton.textContent = showGeometry ? 'Hide regions' : 'Show regions';
      render();
    });
    resetButton.addEventListener('click', () => {
      lit = new Set(initial);
      selected = null;
      render();
    });

    canvas.hidden = false;
    document.getElementById('example-still').hidden = true;
    document.getElementById('example-actions').hidden = false;
  }

  start().catch(() => {
    const status = document.getElementById('example-status');
    status.textContent = 'The interactive photograph could not load.';
    status.hidden = false;
    document.getElementById('example-instructions').hidden = true;
  });
})();
