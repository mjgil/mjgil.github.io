export function getHandles(region) {
  return [
    { name: 'nw', x: region.x, y: region.y },
    { name: 'ne', x: region.x + region.width, y: region.y },
    { name: 'sw', x: region.x, y: region.y + region.height },
    { name: 'se', x: region.x + region.width, y: region.y + region.height },
  ];
}

export function hitTestHandle(nx, ny, region, width, height) {
  if (!region) return null;
  const tolX = 12 / Math.max(1, width);
  const tolY = 12 / Math.max(1, height);
  for (const h of getHandles(region)) {
    if (Math.abs(nx - h.x) <= tolX && Math.abs(ny - h.y) <= tolY) {
      return h.name;
    }
  }
  return null;
}

export function hitTestRegion(nx, ny, regions) {
  for (let i = regions.length - 1; i >= 0; i--) {
    const r = regions[i];
    if (nx >= r.x && nx <= r.x + r.width && ny >= r.y && ny <= r.y + r.height) {
      return i;
    }
  }
  return -1;
}

export function hitTestRadialCenter(nx, ny, cx, cy, width, height) {
  const dx = (nx - cx) * width;
  const dy = (ny - cy) * height;
  return dx * dx + dy * dy <= 18 * 18;
}

export function drawRegionOverlays(ctx, width, height, state) {
  const lineW = Math.max(2, Math.round(Math.max(width, height) / 380));
  const list = [...state.regions];
  if (state.dragRegion) list.push({ ...state.dragRegion, _preview: true });

  ctx.save();
  ctx.lineWidth = lineW;

  list.forEach((r, idx) => {
    const x = r.x * width;
    const y = r.y * height;
    const w = r.width * width;
    const h = r.height * height;
    const isSelected = !r._preview && idx === state.selectedRegionIndex;

    ctx.strokeStyle = r._preview ? '#facc15' : isSelected ? '#f97316' : '#38bdf8';
    ctx.setLineDash(isSelected ? [] : [6, 4]);

    if (r.shape === 'ellipse') {
      ctx.beginPath();
      ctx.ellipse(x + w / 2, y + h / 2, Math.max(1, w / 2), Math.max(1, h / 2), 0, 0, Math.PI * 2);
      ctx.stroke();
    } else {
      ctx.strokeRect(x, y, w, h);
    }

    ctx.setLineDash([]);
    if (!r._preview) {
      const label = r.mode ? `${idx + 1}:${r.mode}` : String(idx + 1);
      ctx.font = 'bold 12px system-ui, sans-serif';
      const tw = ctx.measureText(label).width;
      ctx.fillStyle = isSelected ? 'rgba(234, 88, 12, 0.92)' : 'rgba(2, 132, 199, 0.88)';
      ctx.fillRect(x, Math.max(0, y - 18), tw + 10, 18);
      ctx.fillStyle = '#fff';
      ctx.fillText(label, x + 5, Math.max(13, y - 5));
    }

    if (isSelected) {
      const hs = Math.max(8, lineW * 3.5);
      for (const pt of getHandles(r)) {
        const hx = pt.x * width;
        const hy = pt.y * height;
        ctx.fillStyle = '#fff';
        ctx.strokeStyle = '#ea580c';
        ctx.fillRect(hx - hs / 2, hy - hs / 2, hs, hs);
        ctx.strokeRect(hx - hs / 2, hy - hs / 2, hs, hs);
      }
    }
  });

  if (state.showBrushOverlay && state.brushes.length > 0) {
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
    ctx.fillStyle = 'rgba(56, 189, 248, 0.14)';
    ctx.lineWidth = 1;
    for (const b of state.brushes) {
      ctx.beginPath();
      ctx.arc(b.x * width, b.y * height, Math.max(1, b.radius * Math.min(width, height)), 0, Math.PI * 2);
      ctx.fill();
    }
  }

  ctx.restore();
}

export function drawTiltShiftGuide(ctx, width, height, opts) {
  const rad = (opts.tilt_angle * Math.PI) / 180;
  const cx = width * 0.5;
  const cy = height * opts.tilt_focus_y;
  const tx = Math.cos(rad);
  const ty = Math.sin(rad);
  const nx = -Math.sin(rad);
  const ny = Math.cos(rad);
  const span = Math.hypot(width, height);
  const bandPx = opts.tilt_focus_width * Math.max(width, height) * (height / Math.max(width, height));
  const fallPx = opts.tilt_falloff * height;

  const drawLine = (offset, color, dash) => {
    const ox = cx + nx * offset;
    const oy = cy + ny * offset;
    ctx.strokeStyle = color;
    ctx.setLineDash(dash);
    ctx.beginPath();
    ctx.moveTo(ox - tx * span, oy - ty * span);
    ctx.lineTo(ox + tx * span, oy + ty * span);
    ctx.stroke();
  };

  ctx.save();
  ctx.lineWidth = 1.5;
  drawLine(0, 'rgba(250, 204, 21, 0.9)', [4, 4]);
  drawLine(-bandPx, 'rgba(56, 189, 248, 0.85)', [8, 5]);
  drawLine(bandPx, 'rgba(56, 189, 248, 0.85)', [8, 5]);
  drawLine(-(bandPx + fallPx), 'rgba(148, 163, 184, 0.65)', [3, 6]);
  drawLine(bandPx + fallPx, 'rgba(148, 163, 184, 0.65)', [3, 6]);
  ctx.restore();
}

export function drawRadialCrosshair(ctx, width, height, opts) {
  const cx = opts.radial_center_x * width;
  const cy = opts.radial_center_y * height;
  ctx.save();
  ctx.strokeStyle = '#facc15';
  ctx.fillStyle = 'rgba(15, 23, 42, 0.65)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(cx, cy, 12, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx - 20, cy);
  ctx.lineTo(cx + 20, cy);
  ctx.moveTo(cx, cy - 20);
  ctx.lineTo(cx, cy + 20);
  ctx.stroke();
  ctx.restore();
}
