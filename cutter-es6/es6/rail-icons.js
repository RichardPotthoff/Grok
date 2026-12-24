/**
 * Rail and editor-bar icons drawn with the same arc API as the page (v108e).
 *
 * Each icon is a Block built from seq / seg / turn and separate strokes placed with placeat.
 * strokesOf(block) walks block.arcs() like the 2D preview: it tracks the pose (x, y, heading) and starts a
 * new stroke after every pen-up travel (extra.width === 0, the rows placeat emits), so placeat jumps never
 * draw a connecting line. block.arcs() turns are radians; tool-icons turtle strokes are degrees, so the
 * angles are converted. drawingToSvg then draws the strokes as exact SVG arcs.
 */

import { Arc, Seq, placeat } from "./blocks.js";
import { drawingToSvg } from "./tool-icons.js";

const DEG = Math.PI / 180;
const R2D = 180 / Math.PI;
const seg = (s, dtheta = 0) => new Arc(s, dtheta);
const turn = (deg) => new Arc(0, deg * DEG);
const seq = (...items) => new Seq(items.flat());

// ---------- block -> separate strokes ----------
function step(x, y, hd, s, da) {            // same as drawing-ui.js stepTo (radians)
  if (Math.abs(da) < 1e-12) return [x + s * Math.cos(hd), y + s * Math.sin(hd), hd];
  const half = da / 2, chord = (s * Math.sin(half)) / half, mid = hd + half;
  return [x + chord * Math.cos(mid), y + chord * Math.sin(mid), hd + da];
}

export function strokesOf(block, opts = {}) {
  const width = opts.width ?? 1.3;
  const strokes = [];
  let x = 0, y = 0, th = 0;
  let cur = null, penUpBefore = true;
  for (const row of block.arcs()) {
    const s = Number(row[0]) || 0, da = Number(row[1]) || 0, ex = row[2] || {};
    const penUp = ex.width === 0 && !ex.dash;
    if (penUp) { cur = null; penUpBefore = true; }
    else {
      if (!cur || penUpBefore) {
        cur = { startPoint: [x, y], startAngle: th * R2D, turtlePath: [], stroke: "ink", width, fill: null };
        strokes.push(cur);
      }
      cur.turtlePath.push([s, da * R2D]);
      penUpBefore = false;
    }
    [x, y, th] = step(x, y, th, s, da);
  }
  return strokes.filter((st) => st.turtlePath.some(([s]) => Math.abs(s) > 1e-9));
}

// ---------- geometry helpers (all return placeat-wrapped strokes) ----------
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/** Polyline through absolute points; turtle path starts at pts[0] heading toward pts[1]. */
export function poly(pts, closed = false) {
  const P = closed ? [...pts, pts[0]] : pts;
  const h0 = Math.atan2(P[1][1] - P[0][1], P[1][0] - P[0][0]);
  const items = [];
  let h = h0;
  for (let i = 1; i < P.length; i++) {
    const dx = P[i][0] - P[i - 1][0], dy = P[i][1] - P[i - 1][1];
    const d = Math.hypot(dx, dy);
    if (d < 1e-9) continue;
    const dir = Math.atan2(dy, dx), t = wrap(dir - h);
    if (Math.abs(t) > 1e-12) items.push(new Arc(0, t));
    items.push(new Arc(d, 0));
    h = dir;
  }
  return placeat([P[0][0], P[0][1], h0], new Seq(items));
}
export const line = (x1, y1, x2, y2) => poly([[x1, y1], [x2, y2]]);

/** Closed polygon with rounded corners of radius r (0 = sharp). */
export function rpoly(pts, r = 0) {
  if (!r) return poly(pts, true);
  const n = pts.length, items = [];
  const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  const dir = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0]);
  // corner data: incoming direction, turn, tangent cut
  const C = pts.map((p, i) => {
    const a = pts[(i + n - 1) % n], b = pts[(i + 1) % n];
    const inDir = dir(a, p), outDir = dir(p, b), t = wrap(outDir - inDir);
    const cut = Math.min(r * Math.tan(Math.abs(t) / 2), 0.5 * dist(a, p), 0.5 * dist(p, b));
    return { inDir, t, cut, rr: cut / Math.tan(Math.abs(t) / 2) };
  });
  // start in the middle of edge pts[n-1] -> pts[0]
  const start = [(pts[n - 1][0] + pts[0][0]) / 2, (pts[n - 1][1] + pts[0][1]) / 2];
  const h0 = dir(pts[n - 1], pts[0]);
  for (let i = 0; i < n; i++) {
    const p = pts[i], prev = pts[(i + n - 1) % n], c = C[i];
    const edgeLen = i === 0 ? dist(start, p) : dist(prev, p) - C[i - 1].cut;
    const lenIn = edgeLen - c.cut;
    if (lenIn > 1e-9) items.push(new Arc(lenIn, 0));
    items.push(new Arc(c.rr * Math.abs(c.t), c.t));
    if (i === n - 1) {
      const lenOut = dist(p, start) - c.cut;
      if (lenOut > 1e-9) items.push(new Arc(lenOut, 0));
    }
  }
  return placeat([start[0], start[1], h0], new Seq(items));
}

export function circle(cx, cy, r) {
  return placeat([cx + r, cy, Math.PI / 2], new Arc(2 * Math.PI * r, 2 * Math.PI));
}
/** Smooth curve through points given as cubic-free "bulge" chain: list of [x, y, bulge] like bulgePolyline. */
export function bulges(v) {
  const items = [];
  let h = null, h0 = 0;
  for (let i = 0; i + 1 < v.length; i++) {
    const [x0, y0, b] = v[i], [x1, y1] = v[i + 1];
    const chord = Math.hypot(x1 - x0, y1 - y0), ch = Math.atan2(y1 - y0, x1 - x0);
    const th = 4 * Math.atan(b || 0);              // sweep
    const tan0 = ch - th / 2;                      // start tangent
    if (h === null) { h = tan0; h0 = tan0; }
    const t = wrap(tan0 - h);
    if (Math.abs(t) > 1e-12) items.push(new Arc(0, t));
    const s = Math.abs(th) < 1e-12 ? chord : (chord * th) / (2 * Math.sin(th / 2));
    items.push(new Arc(s, th));
    h = tan0 + th;
  }
  return placeat([v[0][0], v[0][1], h0], new Seq(items));
}
const rect = (x0, y0, x1, y1, r = 0) => rpoly([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], r);

// ---------- side-rail icons (about 16-18 units) ----------
export const ICON_BLOCKS = {
  // closed folder: body + top tab, one outline with a step
  files: seq(
    poly([[-8, -5.5], [8, -5.5], [8, 4], [-1.5, 4], [-3, 6], [-8, 6]], true),
  ),
  // open folder: back panel with tab, slanted front flap in front of it
  filesOpen: seq(
    poly([[-8, -5.5], [-8, 6], [-3.2, 6], [-1.8, 4.2], [6.2, 4.2], [6.2, 1.2]]),
    poly([[-8, -5.5], [-4.6, 2.2], [9, 2.2], [5.6, -5.5]], true),
  ),
  // page with folded top-right corner + 3 text lines
  editor: seq(
    poly([[-6, -8], [6, -8], [6, 4.5], [2.5, 8], [-6, 8]], true),
    poly([[2.5, 8], [2.5, 4.5], [6, 4.5]]),
    line(-3.3, 1.6, 3.3, 1.6),
    line(-3.3, -1.4, 3.3, -1.4),
    line(-3.3, -4.4, 0.8, -4.4),
  ),
  // console frame with ">_" prompt
  log: seq(
    rect(-8.5, -6.5, 8.5, 6.5, 1.4),
    poly([[-5.4, 3], [-2.2, 0.4], [-5.4, -2.2]]),
    line(0, -2.4, 5.2, -2.4),
  ),
  // Gallery panel (v108g, replaces Objects): 2 x 2 grid of preview tiles
  gallery: seq(
    rect(-7.6, 0.9, -0.9, 7.2, 1.2),
    rect(0.9, 0.9, 7.6, 7.2, 1.2),
    rect(-7.6, -7.2, -0.9, -0.9, 1.2),
    rect(0.9, -7.2, 7.6, -0.9, 1.2),
  ),
  // 2D preview: frame with a smooth S-curve path inside, not touching the frame
  preview: seq(
    rect(-8.5, -6.5, 8.5, 6.5, 1.2),
    bulges([[-5.6, -3.2, 0.42], [0, 0.2, -0.42], [5.6, 3.2]]),
  ),
  // isometric cube: hexagon + 3 edges from the centre
  preview3d: seq(
    poly([[0, 8], [7, 4], [7, -4], [0, -8], [-7, -4], [-7, 4]], true),
    line(0, 0, 0, 8),
    line(0, 0, 7, -4),
    line(0, 0, -7, -4),
  ),
  // printer: gantry frame, cross beam, print head + nozzle, bed with a small printed object
  printer: seq(
    poly([[-8, -7.5], [-8, 7.5], [8, 7.5], [8, -7.5]]),
    line(-8, 4.6, 8, 4.6),
    rect(-2.6, 1.2, 2.6, 4.6),
    poly([[-1.3, 1.2], [1.3, 1.2], [0, -0.8]], true),
    line(-6, -5.6, 6, -5.6),
    line(-2.2, -3.9, 2.2, -3.9),
  ),
  // v110: params: three sliders with knobs
  params: seq(
    line(-8, 5, 8, 5),
    line(-8, 0, 8, 0),
    line(-8, -5, 8, -5),
    circle(-3, 5, 1.8),
    circle(3.5, 0, 1.8),
    circle(-0.5, -5, 1.8),
  ),
  hideLeft: poly([[2.6, 5.6], [-2.6, 0], [2.6, -5.6]]),
  hideRight: poly([[-2.6, 5.6], [2.6, 0], [-2.6, -5.6]]),

  // ---------- editor bar icons, converted from ED_ICON (24x24, y down -> y up) ----------
  send: seq(
    poly([[3, 13], [21, 21], [13, 3], [11, 11]], true),
    line(11, 11, 21, 21),
  ),
  download: seq(
    line(12, 21, 12, 9),
    poly([[7, 14], [12, 9], [17, 14]]),
    line(4, 5, 20, 5),
  ),
  simulate: seq(
    line(4, 4, 20, 4),
    line(6, 8, 18, 8),
    poly([[9, 20], [16, 15], [9, 10]], true),
  ),
};

function iconSvg(block, opts) {
  return drawingToSvg({ paths: strokesOf(block, { width: opts.width }) }, {
    size: opts.size,
    theme: "dark",
    background: false,
    currentColor: true,
    pad: opts.pad,
  });
}

const RAIL_KEYS = ["files", "filesOpen", "editor", "log", "gallery", "preview", "preview3d", "printer", "params", "hideLeft", "hideRight"];
const ED_KEYS = ["send", "download", "simulate"];

/** Side-rail icons, 20 px (drawing_anyui_main.js RAIL.*). */
export const RAIL = Object.fromEntries(RAIL_KEYS.map((k) => [k, iconSvg(ICON_BLOCKS[k], { size: 20, width: 1.3, pad: 1.6 })]));

/** Editor bar icons of printable scripts: send, download, simulate; 18 px, like the former inline SVGs. */
export const ED_ICON = Object.fromEntries(ED_KEYS.map((k) => [k, iconSvg(ICON_BLOCKS[k], { size: 18, width: 1.7, pad: 2.2 })]));
