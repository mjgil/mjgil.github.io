const MAX_PREVIEW_DIM = 1280;

const $ = (id) => document.getElementById(id);

export function mountApp(wasm) {
  const state = {
    sourceName: 'image',
    origCanvas: document.createElement('canvas'),
    previewSrc: null, // { rgba: Uint8ClampedArray, width, height }
    previewOut: null, // Uint8ClampedArray
    regions: [], // normalized { x, y, width, height } in 0..1
    dragRegion: null,
    viewMode: 'after',
    splitPos: 0.5,
    renderTimer: null,
  };

  const statusEl = $('status');
  const fileInput = $('file-input');
  const sampleBtn = $('sample-btn');
  const downloadBtn = $('download-btn');
  const dropzone = $('dropzone');
  const emptyState = $('empty-state');
  const canvasWrap = $('canvas-wrap');
  const previewCanvas = $('preview-canvas');
  const splitHandle = $('split-handle');
  const dimsEl = $('image-dims');
  const regionCountEl = $('region-count');
  const undoRegionBtn = $('undo-region-btn');
  const clearRegionsBtn = $('clear-regions-btn');
  const modeSelect = $('mode-select');
  const formatSelect = $('format-select');
  const qualityGroup = $('quality-group');

  const setStatus = (msg, isError = false) => {
    statusEl.textContent = msg;
    statusEl.classList.toggle('error', isError);
  };

  const readOptions = (width, height) => ({
    mode: modeSelect.value,
    sigma: parseFloat($('sigma-range').value),
    radius: parseInt($('radius-range').value, 10),
    passes: parseInt($('passes-range').value, 10),
    block_size: parseInt($('block-range').value, 10),
    motion_length: parseInt($('motion-len-range').value, 10),
    motion_angle: parseFloat($('motion-angle-range').value),
    radial_strength: parseFloat($('radial-strength-range').value),
    radial_center_x: parseFloat($('radial-cx-range').value),
    radial_center_y: parseFloat($('radial-cy-range').value),
    radial_samples: parseInt($('radial-samples-range').value, 10),
    tilt_focus_y: parseFloat($('tilt-y-range').value),
    tilt_focus_width: parseFloat($('tilt-width-range').value),
    tilt_falloff: parseFloat($('tilt-falloff-range').value),
    tilt_angle: parseFloat($('tilt-angle-range').value),
    solid_color: $('solid-color').value,
    regions: state.regions.map((r) => ({
      x: Math.round(r.x * width),
      y: Math.round(r.y * height),
      width: Math.max(1, Math.round(r.width * width)),
      height: Math.max(1, Math.round(r.height * height)),
    })),
    invert_regions: $('invert-regions').checked,
    feather: parseInt($('feather-range').value, 10),
    format: formatSelect.value,
    quality: parseInt($('quality-range').value, 10),
  });

  const syncLabels = () => {
    $('sigma-val').textContent = parseFloat($('sigma-range').value).toFixed(1);
    $('radius-val').textContent = $('radius-range').value;
    $('passes-val').textContent = $('passes-range').value;
    $('block-val').textContent = $('block-range').value;
    $('motion-len-val').textContent = $('motion-len-range').value;
    $('motion-angle-val').textContent = `${$('motion-angle-range').value}°`;
    $('radial-strength-val').textContent = parseFloat($('radial-strength-range').value).toFixed(2);
    $('radial-cx-val').textContent = `${Math.round(parseFloat($('radial-cx-range').value) * 100)}%`;
    $('radial-cy-val').textContent = `${Math.round(parseFloat($('radial-cy-range').value) * 100)}%`;
    $('radial-samples-val').textContent = $('radial-samples-range').value;
    $('tilt-y-val').textContent = `${Math.round(parseFloat($('tilt-y-range').value) * 100)}%`;
    $('tilt-width-val').textContent = `${Math.round(parseFloat($('tilt-width-range').value) * 100)}%`;
    $('tilt-falloff-val').textContent = `${Math.round(parseFloat($('tilt-falloff-range').value) * 100)}%`;
    $('tilt-angle-val').textContent = `${$('tilt-angle-range').value}°`;
    $('feather-val').textContent = $('feather-range').value;
    $('quality-val').textContent = $('quality-range').value;
  };

  const syncModePanels = () => {
    const mode = modeSelect.value;
    document.querySelectorAll('.mode-controls').forEach((el) => {
      const list = (el.dataset.modes || '').split(/\s+/);
      el.classList.toggle('hidden', !list.includes(mode));
    });
    qualityGroup.classList.toggle('hidden', formatSelect.value !== 'jpeg');
  };

  const syncRegionButtons = () => {
    regionCountEl.textContent = String(state.regions.length);
    const has = state.regions.length > 0;
    undoRegionBtn.disabled = !has;
    clearRegionsBtn.disabled = !has;
  };

  const drawCompositePreview = () => {
    if (!state.previewSrc) return;
    const { width, height, rgba } = state.previewSrc;
    const ctx = previewCanvas.getContext('2d');
    const out = state.previewOut || rgba;

    if (state.viewMode === 'before') {
      ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
    } else if (state.viewMode === 'after') {
      ctx.putImageData(new ImageData(new Uint8ClampedArray(out), width, height), 0, 0);
    } else {
      const splitX = Math.round(state.splitPos * width);
      const merged = new Uint8ClampedArray(out);
      for (let y = 0; y < height; y++) {
        const rowStart = y * width * 4;
        const rowEnd = rowStart + splitX * 4;
        merged.set(rgba.subarray(rowStart, rowEnd), rowStart);
      }
      ctx.putImageData(new ImageData(merged, width, height), 0, 0);
    }

    splitHandle.classList.toggle('hidden', state.viewMode !== 'split');
    splitHandle.style.left = `${state.splitPos * 100}%`;
    splitHandle.setAttribute('aria-valuenow', String(Math.round(state.splitPos * 100)));

    const drawBoxes = [...state.regions];
    if (state.dragRegion) drawBoxes.push(state.dragRegion);
    if (drawBoxes.length > 0) {
      ctx.save();
      ctx.lineWidth = Math.max(2, Math.round(Math.max(width, height) / 360));
      drawBoxes.forEach((r, idx) => {
        const x = r.x * width;
        const y = r.y * height;
        const w = r.width * width;
        const h = r.height * height;
        ctx.strokeStyle = idx === state.regions.length ? '#facc15' : '#38bdf8';
        ctx.setLineDash([6, 4]);
        ctx.strokeRect(x, y, w, h);
        ctx.setLineDash([]);
        if (idx < state.regions.length) {
          ctx.fillStyle = 'rgba(2, 132, 199, 0.85)';
          ctx.fillRect(x, Math.max(0, y - 18), 20, 18);
          ctx.fillStyle = '#fff';
          ctx.font = 'bold 12px system-ui, sans-serif';
          ctx.fillText(String(idx + 1), x + 6, Math.max(13, y - 5));
        }
      });
      ctx.restore();
    }
  };

  const renderBlur = () => {
    if (!state.previewSrc) return;
    const { width, height, rgba } = state.previewSrc;
    const opts = readOptions(width, height);
    const t0 = performance.now();
    try {
      const result = wasm.blur_rgba(rgba, width, height, JSON.stringify(opts));
      state.previewOut = new Uint8ClampedArray(result);
      const ms = (performance.now() - t0).toFixed(1);
      const target = state.regions.length === 0 ? 'full image' : `${state.regions.length} region(s)`;
      setStatus(`Rendered ${opts.mode} blur (${target}) in ${ms} ms.`);
    } catch (err) {
      setStatus(`Blur failed: ${err}`, true);
    }
    drawCompositePreview();
  };

  const scheduleRender = () => {
    if (state.renderTimer) clearTimeout(state.renderTimer);
    state.renderTimer = setTimeout(renderBlur, 25);
  };

  const loadFromCanvas = (canvas, name) => {
    state.sourceName = name.replace(/\.[^.]+$/, '') || 'image';
    state.origCanvas.width = canvas.width;
    state.origCanvas.height = canvas.height;
    state.origCanvas.getContext('2d').drawImage(canvas, 0, 0);

    const scale = Math.min(1, MAX_PREVIEW_DIM / Math.max(canvas.width, canvas.height));
    const pw = Math.max(1, Math.round(canvas.width * scale));
    const ph = Math.max(1, Math.round(canvas.height * scale));
    previewCanvas.width = pw;
    previewCanvas.height = ph;
    const pctx = previewCanvas.getContext('2d', { willReadFrequently: true });
    pctx.drawImage(canvas, 0, 0, pw, ph);
    const imgData = pctx.getImageData(0, 0, pw, ph);
    state.previewSrc = { rgba: new Uint8ClampedArray(imgData.data), width: pw, height: ph };
    state.previewOut = null;
    state.regions = [];
    syncRegionButtons();

    emptyState.classList.add('hidden');
    canvasWrap.classList.remove('hidden');
    downloadBtn.disabled = false;
    dimsEl.textContent = `${canvas.width} × ${canvas.height}` + (scale < 1 ? ` (preview ${pw} × ${ph})` : '');
    renderBlur();
  };

  const loadFile = async (file) => {
    if (!file) return;
    try {
      const bitmap = await createImageBitmap(file);
      const tmp = document.createElement('canvas');
      tmp.width = bitmap.width;
      tmp.height = bitmap.height;
      tmp.getContext('2d').drawImage(bitmap, 0, 0);
      bitmap.close?.();
      loadFromCanvas(tmp, file.name || 'image');
    } catch (err) {
      setStatus(`Failed to load image: ${err?.message || err}`, true);
    }
  };

  const generateSample = () => {
    const c = document.createElement('canvas');
    c.width = 960;
    c.height = 600;
    const ctx = c.getContext('2d');
    const grad = ctx.createLinearGradient(0, 0, 960, 600);
    grad.addColorStop(0, '#0f172a');
    grad.addColorStop(0.45, '#0ea5e9');
    grad.addColorStop(1, '#f59e0b');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 960, 600);

    for (let i = 0; i < 12; i++) {
      ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.16)' : 'rgba(15,23,42,0.22)';
      ctx.beginPath();
      ctx.arc(80 + i * 75, 160 + Math.sin(i) * 90, 36 + (i % 4) * 14, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.fillStyle = '#0f172a';
    ctx.fillRect(60, 340, 420, 170);
    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 34px system-ui, sans-serif';
    ctx.fillText('SAMPLE BADGE', 90, 405);
    ctx.fillStyle = '#38bdf8';
    ctx.font = '24px monospace';
    ctx.fillText('ID: 555-0199-DEMO', 90, 455);
    ctx.fillStyle = '#cbd5e1';
    ctx.font = '18px system-ui, sans-serif';
    ctx.fillText('Drag a box over this card to test redaction.', 90, 490);

    ctx.fillStyle = '#f8fafc';
    for (let y = 70; y < 300; y += 28) {
      for (let x = 580; x < 890; x += 28) {
        if (((x + y) / 28) % 2 === 0) ctx.fillRect(x, y, 22, 22);
      }
    }
    loadFromCanvas(c, 'sample-scene.png');
  };

  const downloadFullRes = () => {
    if (!state.previewSrc) return;
    const w = state.origCanvas.width;
    const h = state.origCanvas.height;
    const opts = readOptions(w, h);
    setStatus('Processing full-resolution export…');
    setTimeout(() => {
      try {
        const origData = state.origCanvas.getContext('2d').getImageData(0, 0, w, h);
        const blurred = wasm.blur_rgba(
          new Uint8ClampedArray(origData.data),
          w,
          h,
          JSON.stringify(opts)
        );
        const encoded = wasm.encode_rgba(
          new Uint8ClampedArray(blurred),
          w,
          h,
          opts.format,
          opts.quality
        );
        const ext = opts.format === 'jpeg' ? 'jpg' : opts.format;
        const mime = opts.format === 'jpeg' ? 'image/jpeg' : `image/${opts.format}`;
        const blob = new Blob([encoded], { type: mime });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${state.sourceName}-${opts.mode}.${ext}`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
        setStatus(`Exported ${ext.toUpperCase()} (${(blob.size / 1024).toFixed(1)} KB).`);
      } catch (err) {
        setStatus(`Export failed: ${err}`, true);
      }
    }, 10);
  };

  // File input, dropzone, paste
  fileInput.addEventListener('change', (e) => loadFile(e.target.files?.[0]));
  sampleBtn.addEventListener('click', generateSample);
  downloadBtn.addEventListener('click', downloadFullRes);

  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('dragover');
  });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    loadFile(e.dataTransfer?.files?.[0]);
  });

  window.addEventListener('paste', (e) => {
    const item = [...(e.clipboardData?.items || [])].find((it) => it.type.startsWith('image/'));
    if (item) loadFile(item.getAsFile());
  });

  // View mode buttons
  document.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.seg-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.viewMode = btn.dataset.view;
      drawCompositePreview();
    });
  });

  // Region drawing on canvas
  const pointerNorm = (e) => {
    const rect = previewCanvas.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)),
    };
  };

  let drawStart = null;
  previewCanvas.addEventListener('pointerdown', (e) => {
    if (!state.previewSrc) return;
    drawStart = pointerNorm(e);
    previewCanvas.setPointerCapture(e.pointerId);
  });
  previewCanvas.addEventListener('pointermove', (e) => {
    if (!drawStart) return;
    const p = pointerNorm(e);
    state.dragRegion = {
      x: Math.min(drawStart.x, p.x),
      y: Math.min(drawStart.y, p.y),
      width: Math.abs(p.x - drawStart.x),
      height: Math.abs(p.y - drawStart.y),
    };
    drawCompositePreview();
  });
  previewCanvas.addEventListener('pointerup', () => {
    if (!drawStart) return;
    if (state.dragRegion && state.dragRegion.width > 0.01 && state.dragRegion.height > 0.01) {
      state.regions.push(state.dragRegion);
      syncRegionButtons();
      renderBlur();
    } else {
      drawCompositePreview();
    }
    drawStart = null;
    state.dragRegion = null;
  });

  // Split divider dragging
  let draggingSplit = false;
  splitHandle.addEventListener('pointerdown', (e) => {
    draggingSplit = true;
    splitHandle.setPointerCapture(e.pointerId);
    e.stopPropagation();
  });
  splitHandle.addEventListener('pointermove', (e) => {
    if (!draggingSplit) return;
    const rect = previewCanvas.getBoundingClientRect();
    state.splitPos = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    drawCompositePreview();
  });
  splitHandle.addEventListener('pointerup', () => { draggingSplit = false; });

  undoRegionBtn.addEventListener('click', () => {
    state.regions.pop();
    syncRegionButtons();
    renderBlur();
  });
  clearRegionsBtn.addEventListener('click', () => {
    state.regions = [];
    syncRegionButtons();
    renderBlur();
  });

  // Controls
  modeSelect.addEventListener('change', () => {
    syncModePanels();
    scheduleRender();
  });
  formatSelect.addEventListener('change', syncModePanels);

  document.querySelectorAll('.controls-panel input').forEach((input) => {
    if (input.id === 'quality-range') {
      input.addEventListener('input', syncLabels);
      return;
    }
    input.addEventListener('input', () => {
      syncLabels();
      scheduleRender();
    });
  });

  $('reset-btn').addEventListener('click', () => {
    modeSelect.value = 'gaussian';
    $('sigma-range').value = '6';
    $('radius-range').value = '8';
    $('passes-range').value = '2';
    $('block-range').value = '12';
    $('motion-len-range').value = '20';
    $('motion-angle-range').value = '0';
    $('radial-strength-range').value = '0.35';
    $('radial-cx-range').value = '0.5';
    $('radial-cy-range').value = '0.5';
    $('radial-samples-range').value = '20';
    $('tilt-y-range').value = '0.5';
    $('tilt-width-range').value = '0.16';
    $('tilt-falloff-range').value = '0.18';
    $('tilt-angle-range').value = '0';
    $('solid-color').value = '#111827';
    $('invert-regions').checked = false;
    $('feather-range').value = '0';
    formatSelect.value = 'png';
    $('quality-range').value = '90';
    state.regions = [];
    syncModePanels();
    syncLabels();
    syncRegionButtons();
    scheduleRender();
  });

  syncModePanels();
  syncLabels();
  syncRegionButtons();
  setStatus(wasm.ready_message());
}
