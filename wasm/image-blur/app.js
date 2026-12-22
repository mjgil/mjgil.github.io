import {
  drawRadialCrosshair,
  drawRegionOverlays,
  drawTiltShiftGuide,
  hitTestHandle,
  hitTestRadialCenter,
  hitTestRegion,
} from './overlays.js';

const MAX_PREVIEW_DIM = 1280;
const $ = (id) => document.getElementById(id);

export function mountApp({ wasmEntryUrl, fallbackReady }) {
  const state = {
    sourceName: 'image',
    origCanvas: document.createElement('canvas'),
    previewSrc: null,
    previewOut: null,
    regions: [], // normalized { x, y, width, height, shape, mode, strength }
    brushes: [], // normalized { x, y, radius }
    dragRegion: null,
    selectedRegionIndex: -1,
    drawTool: 'rect', // 'rect' | 'ellipse' | 'brush'
    viewMode: 'after',
    splitPos: 0.5,
    showBrushOverlay: false,
    workerReady: false,
    inFlight: false,
    pendingRender: false,
    nextReqId: 1,
    latestBlurId: 0,
    exportCallback: null,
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
  const modeSelect = $('mode-select');
  const formatSelect = $('format-select');
  const qualityGroup = $('quality-group');
  const inspector = $('region-inspector');

  const setStatus = (msg, isError = false) => {
    statusEl.textContent = msg;
    statusEl.classList.toggle('error', isError);
  };

  const worker = new Worker('./worker.js', { type: 'module' });
  worker.addEventListener('message', (event) => {
    const msg = event.data;
    if (msg.type === 'ready') {
      state.workerReady = true;
      setStatus(msg.message || fallbackReady);
      if (state.pendingRender) requestRender();
      return;
    }
    if (msg.type === 'blur_ok') {
      state.inFlight = false;
      if (msg.id === state.latestBlurId) {
        state.previewOut = new Uint8ClampedArray(msg.rgba);
        const masks = state.regions.length + (state.brushes.length ? 1 : 0);
        const target = masks === 0 ? 'full image' : `${state.regions.length} region(s), ${state.brushes.length} brush stamp(s)`;
        setStatus(`Rendered ${modeSelect.value} blur (${target}) in ${msg.ms.toFixed(1)} ms.`);
        drawCompositePreview();
      }
      if (state.pendingRender) {
        state.pendingRender = false;
        requestRender();
      }
      return;
    }
    if (msg.type === 'export_ok') {
      const ext = msg.format === 'jpeg' ? 'jpg' : 'webp';
      const mime = msg.format === 'jpeg' ? 'image/jpeg' : msg.format === 'png' ? 'image/png' : 'image/webp';
      const finalExt = msg.format === 'png' ? 'png' : ext;
      finishDownload(new Blob([msg.bytes], { type: mime }), finalExt);
      return;
    }
    if (msg.type === 'export_rgba') {
      const c = document.createElement('canvas');
      c.width = msg.width;
      c.height = msg.height;
      c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(msg.rgba), msg.width, msg.height), 0, 0);
      const q = parseInt($('quality-range').value, 10) / 100;
      c.toBlob((blob) => {
        if (blob) finishDownload(blob, 'webp');
        else setStatus('Lossy WebP export failed in this browser.', true);
      }, 'image/webp', q);
      return;
    }
    if (msg.type === 'error') {
      if (msg.stage === 'blur') state.inFlight = false;
      setStatus(`Error (${msg.stage}): ${msg.error}`, true);
    }
  });
  worker.postMessage({ type: 'init', wasmUrl: wasmEntryUrl });

  const finishDownload = (blob, ext) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${state.sourceName}-${modeSelect.value}.${ext}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    setStatus(`Exported ${ext.toUpperCase()} (${(blob.size / 1024).toFixed(1)} KB).`);
  };

  const readOptions = (width, height) => {
    const minDim = Math.min(width, height);
    return {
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
        shape: r.shape || 'rect',
        mode: r.mode || null,
        strength: r.strength ?? null,
      })),
      brushes: state.brushes.map((b) => ({
        x: Math.round(b.x * width),
        y: Math.round(b.y * height),
        radius: Math.max(1, Math.round(b.radius * minDim)),
      })),
      invert_regions: $('invert-regions').checked,
      feather: parseInt($('feather-range').value, 10),
      format: formatSelect.value === 'webp_lossless' || formatSelect.value === 'webp_lossy' ? 'webp' : formatSelect.value,
      quality: parseInt($('quality-range').value, 10),
    };
  };

  const syncLabels = () => {
    $('brush-size-val').textContent = $('brush-size-range').value;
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
      el.classList.toggle('hidden', !(el.dataset.modes || '').split(/\s+/).includes(mode));
    });
    $('brush-size-group').classList.toggle('hidden', state.drawTool !== 'brush');
    qualityGroup.classList.toggle('hidden', !['jpeg', 'webp_lossy'].includes(formatSelect.value));
    drawCompositePreview();
  };

  const syncRegionUI = () => {
    $('region-count').textContent = String(state.regions.length);
    $('brush-count').textContent = String(state.brushes.length);
    const hasAny = state.regions.length > 0 || state.brushes.length > 0;
    $('undo-region-btn').disabled = !hasAny;
    $('clear-regions-btn').disabled = !hasAny;
    const sel = state.regions[state.selectedRegionIndex];
    inspector.classList.toggle('hidden', !sel);
    if (sel) {
      $('sel-region-num').textContent = String(state.selectedRegionIndex + 1);
      $('sel-shape').value = sel.shape || 'rect';
      $('sel-mode').value = sel.mode || '';
    }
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
        const rs = y * width * 4;
        merged.set(rgba.subarray(rs, rs + splitX * 4), rs);
      }
      ctx.putImageData(new ImageData(merged, width, height), 0, 0);
    }

    splitHandle.classList.toggle('hidden', state.viewMode !== 'split');
    splitHandle.style.left = `${state.splitPos * 100}%`;
    splitHandle.setAttribute('aria-valuenow', String(Math.round(state.splitPos * 100)));

    drawRegionOverlays(ctx, width, height, state);
    const opts = readOptions(width, height);
    if (opts.mode === 'tilt_shift') drawTiltShiftGuide(ctx, width, height, opts);
    if (opts.mode === 'radial') drawRadialCrosshair(ctx, width, height, opts);
  };

  const requestRender = () => {
    if (!state.previewSrc) return;
    if (!state.workerReady || state.inFlight) {
      state.pendingRender = true;
      return;
    }
    const { width, height, rgba } = state.previewSrc;
    const copy = new Uint8ClampedArray(rgba);
    const id = state.nextReqId++;
    state.latestBlurId = id;
    state.inFlight = true;
    state.pendingRender = false;
    worker.postMessage(
      { type: 'blur', id, rgba: copy.buffer, width, height, optionsJson: JSON.stringify(readOptions(width, height)) },
      [copy.buffer]
    );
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
    state.previewSrc = { rgba: new Uint8ClampedArray(pctx.getImageData(0, 0, pw, ph).data), width: pw, height: ph };
    state.previewOut = null;
    state.regions = [];
    state.brushes = [];
    state.selectedRegionIndex = -1;
    syncRegionUI();

    emptyState.classList.add('hidden');
    canvasWrap.classList.remove('hidden');
    downloadBtn.disabled = false;
    dimsEl.textContent = `${canvas.width} × ${canvas.height}` + (scale < 1 ? ` (preview ${pw} × ${ph})` : '');
    requestRender();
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
    ctx.fillText('Drag a box, ellipse, or brush over this card.', 90, 490);
    ctx.fillStyle = '#f8fafc';
    for (let y = 70; y < 300; y += 28) {
      for (let x = 580; x < 890; x += 28) {
        if (((x + y) / 28) % 2 === 0) ctx.fillRect(x, y, 22, 22);
      }
    }
    loadFromCanvas(c, 'sample-scene.png');
  };

  fileInput.addEventListener('change', (e) => loadFile(e.target.files?.[0]));
  sampleBtn.addEventListener('click', generateSample);
  downloadBtn.addEventListener('click', () => {
    if (!state.previewSrc || !state.workerReady) return;
    const w = state.origCanvas.width;
    const h = state.origCanvas.height;
    const copy = new Uint8ClampedArray(state.origCanvas.getContext('2d').getImageData(0, 0, w, h).data);
    const fmt = formatSelect.value;
    setStatus('Exporting full-resolution image in worker…');
    worker.postMessage(
      {
        type: 'export',
        id: state.nextReqId++,
        rgba: copy.buffer,
        width: w,
        height: h,
        optionsJson: JSON.stringify(readOptions(w, h)),
        format: fmt,
        quality: parseInt($('quality-range').value, 10),
      },
      [copy.buffer]
    );
  });

  dropzone.addEventListener('dragover', (e) => { e.preventDefault(); dropzone.classList.add('dragover'); });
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

  document.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.seg-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.viewMode = btn.dataset.view;
      drawCompositePreview();
    });
  });

  document.querySelectorAll('.tool-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tool-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.drawTool = btn.dataset.tool;
      syncModePanels();
    });
  });

  // Pointer interaction: radial crosshair, resize, move, draw rect/ellipse, brush
  let interaction = null;
  const pointerNorm = (e) => {
    const rect = previewCanvas.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)),
    };
  };

  previewCanvas.addEventListener('pointerdown', (e) => {
    if (!state.previewSrc) return;
    const p = pointerNorm(e);
    const { width, height } = state.previewSrc;
    previewCanvas.setPointerCapture(e.pointerId);

    if (modeSelect.value === 'radial') {
      const cx = parseFloat($('radial-cx-range').value);
      const cy = parseFloat($('radial-cy-range').value);
      if (hitTestRadialCenter(p.x, p.y, cx, cy, width, height)) {
        interaction = { kind: 'radial' };
        return;
      }
    }

    if (state.drawTool === 'brush') {
      state.showBrushOverlay = true;
      const radNorm = parseInt($('brush-size-range').value, 10) / Math.min(width, height);
      state.brushes.push({ x: p.x, y: p.y, radius: radNorm });
      interaction = { kind: 'brush', radNorm };
      syncRegionUI();
      drawCompositePreview();
      return;
    }

    const sel = state.regions[state.selectedRegionIndex];
    const handle = hitTestHandle(p.x, p.y, sel, width, height);
    if (handle) {
      interaction = { kind: 'resize', handle, orig: { ...sel } };
      return;
    }

    const hitIdx = hitTestRegion(p.x, p.y, state.regions);
    if (hitIdx >= 0) {
      state.selectedRegionIndex = hitIdx;
      interaction = { kind: 'move', start: p, orig: { ...state.regions[hitIdx] } };
      syncRegionUI();
      drawCompositePreview();
      return;
    }

    state.selectedRegionIndex = -1;
    interaction = { kind: 'draw', start: p };
    syncRegionUI();
  });

  previewCanvas.addEventListener('pointermove', (e) => {
    if (!interaction || !state.previewSrc) return;
    const p = pointerNorm(e);

    if (interaction.kind === 'radial') {
      $('radial-cx-range').value = p.x.toFixed(2);
      $('radial-cy-range').value = p.y.toFixed(2);
      syncLabels();
      requestRender();
      return;
    }
    if (interaction.kind === 'brush') {
      const prev = state.brushes[state.brushes.length - 1];
      const dx = p.x - prev.x;
      const dy = p.y - prev.y;
      if (dx * dx + dy * dy > 0.0001) {
        state.brushes.push({ x: p.x, y: p.y, radius: interaction.radNorm });
        drawCompositePreview();
      }
      return;
    }
    if (interaction.kind === 'move') {
      const r = state.regions[state.selectedRegionIndex];
      r.x = Math.min(1 - r.width, Math.max(0, interaction.orig.x + (p.x - interaction.start.x)));
      r.y = Math.min(1 - r.height, Math.max(0, interaction.orig.y + (p.y - interaction.start.y)));
      drawCompositePreview();
      return;
    }
    if (interaction.kind === 'resize') {
      const r = state.regions[state.selectedRegionIndex];
      const o = interaction.orig;
      let x0 = o.x, y0 = o.y, x1 = o.x + o.width, y1 = o.y + o.height;
      if (interaction.handle.includes('w')) x0 = Math.min(x1 - 0.02, p.x);
      if (interaction.handle.includes('e')) x1 = Math.max(x0 + 0.02, p.x);
      if (interaction.handle.includes('n')) y0 = Math.min(y1 - 0.02, p.y);
      if (interaction.handle.includes('s')) y1 = Math.max(y0 + 0.02, p.y);
      r.x = x0; r.y = y0; r.width = x1 - x0; r.height = y1 - y0;
      drawCompositePreview();
      return;
    }
    if (interaction.kind === 'draw') {
      state.dragRegion = {
        x: Math.min(interaction.start.x, p.x),
        y: Math.min(interaction.start.y, p.y),
        width: Math.abs(p.x - interaction.start.x),
        height: Math.abs(p.y - interaction.start.y),
        shape: state.drawTool,
        mode: null,
        strength: null,
      };
      drawCompositePreview();
    }
  });

  previewCanvas.addEventListener('pointerup', () => {
    if (!interaction) return;
    if (interaction.kind === 'draw' && state.dragRegion && state.dragRegion.width > 0.01 && state.dragRegion.height > 0.01) {
      state.regions.push(state.dragRegion);
      state.selectedRegionIndex = state.regions.length - 1;
    }
    if (interaction.kind === 'brush') state.showBrushOverlay = false;
    state.dragRegion = null;
    interaction = null;
    syncRegionUI();
    requestRender();
  });

  let draggingSplit = false;
  splitHandle.addEventListener('pointerdown', (e) => { draggingSplit = true; splitHandle.setPointerCapture(e.pointerId); e.stopPropagation(); });
  splitHandle.addEventListener('pointermove', (e) => {
    if (!draggingSplit) return;
    const rect = previewCanvas.getBoundingClientRect();
    state.splitPos = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    drawCompositePreview();
  });
  splitHandle.addEventListener('pointerup', () => { draggingSplit = false; });

  window.addEventListener('keydown', (e) => {
    if ((e.key === 'Delete' || e.key === 'Backspace') && state.selectedRegionIndex >= 0 && document.activeElement?.tagName !== 'INPUT') {
      state.regions.splice(state.selectedRegionIndex, 1);
      state.selectedRegionIndex = -1;
      syncRegionUI();
      requestRender();
    }
  });

  $('delete-region-btn').addEventListener('click', () => {
    if (state.selectedRegionIndex < 0) return;
    state.regions.splice(state.selectedRegionIndex, 1);
    state.selectedRegionIndex = -1;
    syncRegionUI();
    requestRender();
  });
  $('sel-shape').addEventListener('change', (e) => {
    const sel = state.regions[state.selectedRegionIndex];
    if (!sel) return;
    sel.shape = e.target.value;
    requestRender();
  });
  $('sel-mode').addEventListener('change', (e) => {
    const sel = state.regions[state.selectedRegionIndex];
    if (!sel) return;
    sel.mode = e.target.value || null;
    requestRender();
  });
  $('undo-region-btn').addEventListener('click', () => {
    if (state.drawTool === 'brush' && state.brushes.length) state.brushes.pop();
    else if (state.regions.length) {
      state.regions.pop();
      if (state.selectedRegionIndex >= state.regions.length) state.selectedRegionIndex = -1;
    } else if (state.brushes.length) state.brushes.pop();
    syncRegionUI();
    requestRender();
  });
  $('clear-regions-btn').addEventListener('click', () => {
    state.regions = [];
    state.brushes = [];
    state.selectedRegionIndex = -1;
    syncRegionUI();
    requestRender();
  });

  modeSelect.addEventListener('change', () => { syncModePanels(); requestRender(); });
  formatSelect.addEventListener('change', syncModePanels);
  document.querySelectorAll('.controls-panel input').forEach((input) => {
    if (input.id === 'quality-range' || input.id === 'brush-size-range') {
      input.addEventListener('input', syncLabels);
      return;
    }
    input.addEventListener('input', () => { syncLabels(); requestRender(); });
  });

  $('reset-btn').addEventListener('click', () => {
    modeSelect.value = 'gaussian';
    $('sigma-range').value = '6'; $('radius-range').value = '8'; $('passes-range').value = '2';
    $('block-range').value = '12'; $('motion-len-range').value = '20'; $('motion-angle-range').value = '0';
    $('radial-strength-range').value = '0.35'; $('radial-cx-range').value = '0.5'; $('radial-cy-range').value = '0.5';
    $('radial-samples-range').value = '20'; $('tilt-y-range').value = '0.5'; $('tilt-width-range').value = '0.16';
    $('tilt-falloff-range').value = '0.18'; $('tilt-angle-range').value = '0'; $('solid-color').value = '#111827';
    $('invert-regions').checked = false; $('feather-range').value = '0';
    formatSelect.value = 'png'; $('quality-range').value = '90';
    state.regions = []; state.brushes = []; state.selectedRegionIndex = -1;
    syncModePanels(); syncLabels(); syncRegionUI(); requestRender();
  });

  syncModePanels();
  syncLabels();
  syncRegionUI();
  setStatus(fallbackReady);
}
