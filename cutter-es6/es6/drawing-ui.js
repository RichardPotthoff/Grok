import { galleryListing } from "./gallery.js"; // v108g
/**
 * anyui views for the drawing REPL.
 * State lives on the model so Tab remount does not drop it.
 */

import { walkPath, boundsOf } from "./path-utils.js";

const INK = {
  ink: "#2a241c",
  accent: "#3d6b64",
  muted: "#8a8478",
  danger: "#a33c3c",
  paper: "#f3ead8",
};

/**
 * v108o: add one arc to the current canvas path with native ctx.arc (exact at any zoom, no tessellation).
 * The arc starts at (x, y) heading hd, arc length s, turn da (radians, + = left). Centre is R = s / da to the
 * left of the start (R < 0: right); the canvas angle of the start point is hd -/+ 90 deg. Nearly straight or
 * huge-radius arcs become a line. Turns over 180 deg are split into equal pieces of at most 180 deg, so a full
 * circle (or more) never collapses because its start and end canvas angles coincide.
 */
function traceArc(ctx, x, y, hd, s, da) {
  const ang = da || 0;
  const R = s / ang;
  if (Math.abs(ang) < 1e-6 || Math.abs(s) < 1e-9 || Math.abs(R) > 1e5) {
    ctx.lineTo(x + s * Math.cos(hd), y + s * Math.sin(hd));
    return;
  }
  const cx = x - R * Math.sin(hd);
  const cy = y + R * Math.cos(hd);
  const a0 = R > 0 ? hd - Math.PI / 2 : hd + Math.PI / 2;
  const n = Math.max(1, Math.ceil(Math.abs(ang) / Math.PI - 1e-12));
  for (let i = 1; i <= n; i++) {
    const f0 = a0 + (ang * (i - 1)) / n;
    const f1 = a0 + (ang * i) / n;
    ctx.arc(cx, cy, Math.abs(R), f0, f1, ang < 0);
  }
}

function stepTo(x, y, hd, s, da) {
  const ang = da || 0;
  if (Math.abs(ang) < 1e-12) return [x + s * Math.cos(hd), y + s * Math.sin(hd), hd];
  const half = ang / 2;
  const chord = (s * Math.sin(half)) / half;
  const mid = hd + half;
  return [x + chord * Math.cos(mid), y + chord * Math.sin(mid), hd + ang];
}

function paintUse(ctx, use, cam) {
  const base = {
    stroke: use.stroke || "ink",
    width: use.width == null ? null : use.width,
    fill: use.fill || null,
    dash: null,
  };
  const root = use.root;
  if (!root || typeof root.arcs !== "function") {
    drawRun(ctx, iterPoints(use, 0.04), base, cam);
    return;
  }
  const tol = 0.04;
  fillPass(ctx, root, use, base, tol);
  strokePass(ctx, root, use, base, cam, tol);
}

function fillPass(ctx, root, use, base, tol) {
  let x = (use.startPoint || [0, 0])[0];
  let y = (use.startPoint || [0, 0])[1];
  let hd = use.startAngle || 0;
  let open = false;
  let fill = null;
  let moved = false; // v108c: a pen-up move happened inside the open fill path
  const close = () => {
    if (open && fill) ctx.fill();
    open = false;
  };
  // v108c: pen-up moves do not end the fill path; the next pen-down arc starts a new subpath
  // (moveTo), so opposite-wound loops (glyph holes) are punched out by the nonzero fill rule.
  // The path is filled when a pen-down arc changes the fill colour, or at the end.
  for (const [s, da, extra] of root.arcs({ paint: base })) {
    const src = extra || {};
    const w = src.width != null ? src.width : base.width;
    const penUp = w === 0 && !src.dash;
    if (penUp) {
      moved = true;
    } else {
      const next = src.fill != null ? src.fill : base.fill;
      if (open && next !== fill) close();
      fill = next;
      if (fill) {
        if (!open) {
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.fillStyle = INK[fill] || fill;
          open = true;
        } else if (moved) {
          ctx.moveTo(x, y);
        }
        traceArc(ctx, x, y, hd, s, da, tol);
      }
      moved = false;
    }
    [x, y, hd] = stepTo(x, y, hd, s, da);
  }
  close();
}

function strokePass(ctx, root, use, base, cam, tol) {
  let x = (use.startPoint || [0, 0])[0];
  let y = (use.startPoint || [0, 0])[1];
  let hd = use.startAngle || 0;
  let open = false;
  let stroke = base.stroke;
  let width = base.width;
  let dash = base.dash;
  const strokeNow = () => {
    if (!open) return;
    applyStyle(ctx, stroke, width, null, dash, cam);
    if (!(width === 0 && !dash)) ctx.stroke();
    open = false;
  };
  for (const [s, da, extra] of root.arcs({ paint: base })) {
    const src = extra || {};
    const ns = src.stroke != null ? src.stroke : base.stroke;
    const nw = src.width != null ? src.width : base.width;
    const nd = src.dash != null ? src.dash : base.dash;
    if (open && (ns !== stroke || nw !== width || nd !== dash)) strokeNow();
    stroke = ns;
    width = nw;
    dash = nd;
    const penUp = width === 0 && !dash;
    if (!open) {
      ctx.beginPath();
      ctx.moveTo(x, y);
      open = true;
    }
    if (!penUp) traceArc(ctx, x, y, hd, s, da, tol);
    [x, y, hd] = stepTo(x, y, hd, s, da);
    if (penUp) strokeNow();
  }
  strokeNow();
}

function dashPattern(dash) {
  if (!dash || dash === "solid") return [];
  if (Array.isArray(dash)) return dash.map(Number);
  if (dash === "dotted" || dash === "dot") return [0.15, 0.55];
  return [1.1, 0.7];
}

function drawRun(ctx, pts, style, cam) {
  if (!pts || pts.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  applyStyle(ctx, style.stroke, style.width, style.fill, style.dash, cam);
  if (style.fill) ctx.fill();
  if (!(style.width === 0 && !style.dash)) ctx.stroke();
  ctx.setLineDash([]);
}
function applyStyle(ctx, stroke, width, fill, dash, cam) {
  const debugMove = width === 0 && dash;
  const penUp = width === 0 && !debugMove;
  ctx.strokeStyle = INK[stroke] || stroke || "#111";
  const hair = 1.25 / (cam.scale || 1);
  ctx.lineWidth = penUp ? 0 : debugMove ? hair : width == null ? hair : width;
  ctx.setLineDash(dashPattern(dash));
  if (fill && (INK[fill] || fill)) ctx.fillStyle = INK[fill] || fill;
}
/** Axis-aligned box of one use. Only the two corners are kept. */
function boundsOfUse(use) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const add = (x, y) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };
  const x0 = (use.startPoint || [0, 0])[0];
  const y0 = (use.startPoint || [0, 0])[1];
  add(x0, y0);
  if (use.root && typeof use.root.arcs === "function") {
    let x = x0, y = y0, hd = use.startAngle || 0;
    for (const [s, da] of use.root.arcs()) {
      const ang = da || 0;
      if (Math.abs(ang) < 1e-9) {
        x += s * Math.cos(hd);
        y += s * Math.sin(hd);
        add(x, y);
        continue;
      }
      const R = s / ang;
      const cx = x - R * Math.sin(hd);
      const cy = y + R * Math.cos(hd);
      const end = stepTo(x, y, hd, s, ang);
      add(end[0], end[1]);
      const lo = Math.min(0, ang);
      const hi = Math.max(0, ang);
      for (let k = -4; k <= 4; k++) {
        const a = k * Math.PI / 2 - hd;
        if (a > lo + 1e-9 && a < hi - 1e-9) {
          const t = hd + a;
          add(cx + R * Math.sin(t), cy - R * Math.cos(t));
        }
      }
      x = end[0];
      y = end[1];
      hd = end[2];
    }
  }
  if (!Number.isFinite(minX)) return { minX: -1, minY: -1, maxX: 1, maxY: 1, cx: 0, cy: 0, w: 2, h: 2 };
  return {
    minX, minY, maxX, maxY,
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2,
    w: Math.max(maxX - minX, 1e-6),
    h: Math.max(maxY - minY, 1e-6),
  };
}

function iterPoints(use, tol) {
  const pts = [];
  const samples = walkPath(use, { scale: 1, tol, returnStart: true });
  for (const row of samples) pts.push(row.point);
  if (!pts.length) pts.push((use.startPoint || [0, 0]).slice());
  return pts;
}

function fmt(n) {
  if (!Number.isFinite(n)) return "?";
  return Math.abs(n) >= 10 ? n.toFixed(1) : n.toFixed(2);
}

export function renderStage({ model, el }) {
  el.replaceChildren();
  el.classList.add("stage-slot");
  el.style.display = "flex";
  el.style.flex = "1 1 auto";
  el.style.minWidth = "0";
  el.style.minHeight = "0";
  el.style.width = "100%";
  el.style.height = "100%";
  el.style.position = "relative";

  const canvas = document.createElement("canvas");
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  canvas.style.display = "block";
  canvas.style.touchAction = "none";
  el.append(canvas);

  const cam = { x: 0, y: 0, scale: 24 };
  let dragging = null;
  let fitted = false;

  function strokes() {
    return model.get("strokes") || [];
  }

  function syncSize() {
    const r = canvas.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) return canvas.width > 8 && canvas.height > 8;
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.floor(r.width * dpr));
    const h = Math.max(1, Math.floor(r.height * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    return canvas.width > 8 && canvas.height > 8;
  }

  function paint() {
    if (!syncSize()) return;
    const ctx = canvas.getContext("2d");
    const { width: W, height: H } = canvas;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.setTransform(cam.scale, 0, 0, -cam.scale, W / 2 - cam.x * cam.scale, H / 2 + cam.y * cam.scale);
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.strokeStyle = "rgba(0,0,0,0.15)";
    ctx.lineWidth = 1 / cam.scale;
    ctx.beginPath();
    ctx.moveTo(-200, 0);
    ctx.lineTo(200, 0);
    ctx.moveTo(0, -200);
    ctx.lineTo(0, 200);
    ctx.stroke();
    for (const use of strokes()) paintUse(ctx, use, cam);
  }

  function fit() {
    if (!syncSize()) return false;
    const view = window.drawingRepl && window.drawingRepl.repl && window.drawingRepl.repl.viewSize;
    if (view && view.w > 0 && view.h > 0) {
      const pad = 0.18;
      const sx = canvas.width / (view.w * (1 + pad));
      const sy = canvas.height / (view.h * (1 + pad));
      cam.scale = Math.max(4, Math.min(sx, sy) || 24);
      cam.x = 0;
      cam.y = 0;
      fitted = true;
      paint();
      return true;
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const use of strokes()) {
      const b = boundsOfUse(use);
      if (b.minX < minX) minX = b.minX;
      if (b.minY < minY) minY = b.minY;
      if (b.maxX > maxX) maxX = b.maxX;
      if (b.maxY > maxY) maxY = b.maxY;
    }
    if (!Number.isFinite(minX)) {
      minX = -1; minY = -1; maxX = 1; maxY = 1;
    }
    const w = Math.max(maxX - minX, 1e-6);
    const h = Math.max(maxY - minY, 1e-6);
    const pad = 0.18;
    const sx = canvas.width / (w * (1 + pad));
    const sy = canvas.height / (h * (1 + pad));
    cam.scale = Math.max(4, Math.min(sx, sy) || 24);
    cam.x = (minX + maxX) / 2;
    cam.y = (minY + maxY) / 2;
    fitted = true;
    paint();
    return true;
  }

  model._fit = fit;
  model._paint = paint;

  const ro = new ResizeObserver(() => {
    const changed = syncSize();
    if (!changed) return;
    if (!fitted) fit();
    else paint();
  });
  ro.observe(el);

  function canvasPx(ev) {
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const r = canvas.getBoundingClientRect();
    return [(ev.clientX - r.left) * dpr, (ev.clientY - r.top) * dpr];
  }
  canvas.addEventListener("pointerdown", (ev) => {
    canvas.setPointerCapture(ev.pointerId);
    const [px, py] = canvasPx(ev);
    dragging = { id: ev.pointerId, px, py, cx: cam.x, cy: cam.y };
  });
  canvas.addEventListener("pointermove", (ev) => {
    if (!dragging || dragging.id !== ev.pointerId) return;
    const [px, py] = canvasPx(ev);
    cam.x = dragging.cx - (px - dragging.px) / cam.scale;
    cam.y = dragging.cy + (py - dragging.py) / cam.scale;
    paint();
  });
  const endDrag = (ev) => {
    if (dragging && dragging.id === ev.pointerId) dragging = null;
  };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);
  canvas.addEventListener(
    "wheel",
    (ev) => {
      ev.preventDefault();
      cam.scale = Math.max(4, Math.min(400, cam.scale * (ev.deltaY < 0 ? 1.12 : 1 / 1.12)));
      paint();
    },
    { passive: false },
  );

  const onStrokes = () => {
    fitted = false;
    fit();
  };
  model.on("change:strokes", onStrokes);

  requestAnimationFrame(() => requestAnimationFrame(() => fit()));

  return () => {
    model.off("change:strokes", onStrokes);
    ro.disconnect();
    model._fit = null;
    model._paint = null;
  };
}

export function renderScript({ model, el }) {
  el.replaceChildren();
  el.style.display = "flex";
  el.style.flex = "1 1 auto";
  el.style.minHeight = "0";
  el.style.minWidth = "0";
  el.style.width = "100%";
  el.style.height = "100%";
  const ta = document.createElement("textarea");
  ta.className = "script-field";
  ta.spellcheck = false;
  ta.autocapitalize = "off";
  ta.autocomplete = "off";
  ta.autocorrect = "off";
  ta.value = model.get("value") || "";
  // v108f: read-only Examples. The textarea is genuinely readOnly (scroll / select / copy still work); an edit
  // attempt (typing, paste, cut, drop) is reported to the app, which offers "Save copy". One report per attempt.
  let lastAttempt = -Infinity;
  const attempt = (ev) => {
    if (!ta.readOnly) return;
    if (ev && ev.cancelable) ev.preventDefault();
    const now = Date.now();
    if (now - lastAttempt < 800) return;
    lastAttempt = now;
    model.send({ event: "editAttempt" });
  };
  const NAV_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown",
    "Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock", "Escape", "Tab", "Dead", "Unidentified"]);
  ta.addEventListener("beforeinput", attempt);
  for (const t of ["paste", "cut", "drop"]) ta.addEventListener(t, attempt);
  ta.addEventListener("keydown", (ev) => {
    if (!ta.readOnly || ev.metaKey || ev.ctrlKey) return; // copy / select all / Cmd+Enter (Run) stay as they are
    if (NAV_KEYS.has(ev.key)) return;
    attempt(ev);
  });
  const applyReadOnly = () => {
    ta.readOnly = model.get("readOnly") === true;
  };
  applyReadOnly();
  model.on("change:readOnly", applyReadOnly);
  ta.addEventListener("input", () => {
    model.set("value", ta.value);
    model.save_changes();
  });
  ta.addEventListener("keydown", (ev) => {
    if ((ev.metaKey || ev.ctrlKey) && ev.key === "Enter") {
      ev.preventDefault();
      model.send({ event: "run" });
    }
  });
  const onValue = () => {
    const next = model.get("value") || "";
    if (ta.value !== next) ta.value = next;
  };
  model.on("change:value", onValue);
  el.appendChild(ta);
  return () => {
    model.off("change:value", onValue);
    model.off("change:readOnly", applyReadOnly);
    ta.remove();
  };
}

export function renderLog({ model, el }) {
  el.style.display = "flex";
  el.style.flexDirection = "column";
  el.style.flex = "1 1 auto";
  el.style.minHeight = "0";
  el.style.minWidth = "0";
  el.style.width = "100%";
  el.style.height = "100%";
  const pre = document.createElement("pre");
  pre.className = "log-field";
  const paint = () => {
    const lines = model.get("lines") || [];
    pre.innerHTML = "";
    for (const line of lines) {
      const div = document.createElement("div");
      if (String(line).startsWith("err ")) div.className = "err";
      div.textContent = line;
      pre.appendChild(div);
    }
    pre.scrollTop = pre.scrollHeight;
  };
  model.on("change:lines", paint);
  paint();
  el.appendChild(pre);
  return () => {
    model.off("change:lines", paint);
    pre.remove();
  };
}

// v108g: Gallery (replaces the Objects panel). Folder mode like Files: subfolders that hold registered
// items, and thumbnail cards of the items in the current folder. Model: items [{path, thumb}], cwd.
export function renderGallery({ model, el }) {
  el.style.display = "flex";
  el.style.flexDirection = "column";
  el.style.flex = "1 1 auto";
  el.style.minHeight = "0";
  el.style.minWidth = "0";
  el.style.width = "100%";
  el.style.height = "100%";
  el.style.overflow = "auto";
  const box = document.createElement("div");
  box.className = "gallery-view";
  const paint = () => {
    const items = model.get("items") || [];
    const cwd = model.get("cwd") || "";
    const byPath = new Map(items.map((it) => [it.path, it]));
    box.innerHTML = "";
    if (!items.length) {
      const empty = document.createElement("div");
      empty.className = "gallery-empty";
      empty.textContent = "No gallery objects yet. Run a script whose result has gallery: true (or renderGalleryPreview) and it appears here.";
      box.appendChild(empty);
      return;
    }
    const { folders, files } = galleryListing([...byPath.keys()], cwd);
    if (cwd) {
      const up = document.createElement("button");
      up.type = "button";
      up.className = "gallery-folder gallery-up";
      up.textContent = "↑ .. (" + cwd + ")";
      up.addEventListener("click", () => model.send({ event: "navigate", id: cwd.includes("/") ? cwd.slice(0, cwd.lastIndexOf("/")) : "" }));
      box.appendChild(up);
    }
    for (const f of folders) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "gallery-folder";
      btn.textContent = "▸ " + f.slice(f.lastIndexOf("/") + 1);
      btn.title = f;
      btn.addEventListener("click", () => model.send({ event: "navigate", id: f }));
      box.appendChild(btn);
    }
    if (files.length) {
      const grid = document.createElement("div");
      grid.className = "gallery-grid";
      for (const p of files) {
        const it = byPath.get(p);
        const card = document.createElement("button");
        card.type = "button";
        card.className = "gallery-card";
        card.title = p;
        card.dataset.path = p;
        if (it.thumb) {
          const img = document.createElement("img");
          img.src = it.thumb;
          img.alt = p;
          card.appendChild(img);
        } else {
          const ph = document.createElement("div");
          ph.className = "gallery-nothumb";
          ph.textContent = p.slice(p.lastIndexOf("/") + 1);
          card.appendChild(ph);
        }
        // v108o: the name is drawn on the thumbnail (halo-stroked ISO label), card.title / img.alt keep it
        if (it.tag) {
          const tag = document.createElement("span");
          tag.className = "gallery-method";
          tag.textContent = it.tag;
          tag.style.cssText = "font:11px system-ui,sans-serif;color:#6b6255;padding:2px 1px 0;text-align:left;";
          card.appendChild(tag);
        }
        card.addEventListener("click", () => model.send({ event: "pick", path: p }));
        grid.appendChild(card);
      }
      box.appendChild(grid);
    }
  };
  model.on("change:items", paint);
  model.on("change:cwd", paint);
  paint();
  el.appendChild(box);
  return () => {
    model.off("change:items", paint);
    model.off("change:cwd", paint);
    box.remove();
  };
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&")
    .replace(/</g, "<")
    .replace(/>/g, ">");
}
