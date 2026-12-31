import { composeInto, startPoseOf, arcIface } from "./blocks.js";
// v110a: Helpers for copying Params snippets and inserting them into printable Plate scripts.
// Pure ES6 (no DOM dependencies) so both the app and Node tests can use them directly.

function fmtNum(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return "0";
  return String(Number(n.toPrecision(12)));
}

/** Fallback JS object literal snippet when a script does not provide snippet(values). */
export function defaultSnippet(values = {}) {
  const entries = Object.entries(values || {}).map(([k, v]) => {
    const val = typeof v === "boolean" ? String(v) : typeof v === "number" ? fmtNum(v) : JSON.stringify(v);
    return `${k}: ${val}`;
  });
  return `{ ${entries.join(", ")} }`;
}

/** Produce a paste-ready snippet from a script's optional snippet(values) or defaultSnippet(values). */
export function makeSnippet(values = {}, snippetFn = null) {
  if (typeof snippetFn === "function") {
    const out = snippetFn({ ...values });
    if (typeof out === "string" && out.trim()) return out.trim();
  }
  return defaultSnippet(values);
}

/** Choose the next unused part variable name (part1, part2, ...) in a script source. */
export function nextPartName(source = "") {
  let n = 1;
  while (new RegExp(`\\bpart${n}\\b`).test(source)) n++;
  return `part${n}`;
}

function hingeImports(snip, src = null) {
  return ["tripod", "capstan", "polarThreadMesh", "slicedThreadMesh"].filter((k) => {
    const call = new RegExp("\\b" + k + "\\s*\\(");
    if (!call.test(snip)) return false;
    if (src === null) return true;
    const imported = new RegExp("(?:const|let|var)\\s+\\{[^}]*\\b" + k + "\\b[^}]*\\}\\s*=\\s*await\\s+load\\(\\s*['\"]" + (k === "polarThreadMesh" || k === "slicedThreadMesh" ? "polar-spoke" : k) + "['\"]");
    const declared = new RegExp("(?:const|let|var|function)\\s+" + k + "\\b");
    return !imported.test(src) && !declared.test(src);
  }).map((k) => 'const { ' + k + ' } = await load("' + (k === "polarThreadMesh" || k === "slicedThreadMesh" ? "polar-spoke" : k) + '");');
}

/** Build a complete minimal printable plate script placing the snippet at [x, y, 0] with a HotendPrimer. */
export function buildNewPlateScript(snippet, opts = {}) {
  const name = String(opts.name || "plate").trim() || "plate";
  const x = Number.isFinite(Number(opts.x)) ? Number(opts.x) : 100;
  const y = Number.isFinite(Number(opts.y)) ? Number(opts.y) : 100;
  // v118: primer on the x = part centerline, 20 mm toward -y (Richard prints near x = 100; sides stay insulated)
  const px = Number.isFinite(Number(opts.primerX)) ? Number(opts.primerX) : x;
  const py = Number.isFinite(Number(opts.primerY)) ? Number(opts.primerY) : y - 20;
  const snip = String(snippet || "{}").trim();
  const usesThreadShell = /\bthreadShell\s*\(/.test(snip);
  const bwImports = usesThreadShell ? "printInfo, threadShell" : "printInfo";
  const blockExtra = ["helix", "seg"].filter((k) => new RegExp("\\b" + k + "\\s*\\(").test(snip));
  const spokeUsed = ["profiledSpokeMesh", "profiledHelix", "rPoly", "rD", "rDoubleD", "rFlute", "smoothstep", "lerp", "spiralDisk", "annulus", "fourierProfile", "envelopeFromPath", "splitClosedOutline", "spokeCountForSides"].filter((k) => new RegExp("\\b" + k + "\\b").test(snip));
  const spokeLine = spokeUsed.length ? `const { ${spokeUsed.join(", ")} } = await load("spoke");` : null;

  return [
    `// Printable plate: ${name}`,
    `const { placeat, seq${/\bstack\b/.test(snip) ? ', stack' : ''}${blockExtra.length ? ", " + blockExtra.join(", ") : ""} } = await load("blocks");`,
    `const { ${bwImports} } = await load("brickwork");`,
    ...(spokeLine ? [spokeLine] : []),
    ...hingeImports(snip),
    `const { HotendPrimer } = await load("Examples/PrinterTests/hotendPrimer");`,
    "",
    `const PRINTER = { tol: 0.02, nominalWidth: 0.75, nominalSpeed: 20, maxSpeed: 30 };`,
    `const primer = new HotendPrimer(7, 1, 4);`,
    `const part1 = ${snip};`,
    `const plate = seq(`,
    `  placeat([${fmtNum(px)}, ${fmtNum(py)}, 0], primer),`,
    `  placeat([${fmtNum(x)}, ${fmtNum(y)}, 0], part1)`,
    `);`,
    "",
    `return {`,
    `  name: ${JSON.stringify(name)},`,
    `  plate,`,
    `  block: plate,`,
    `  printer: PRINTER,`,
    `  print3D: (p) => plate,`,
    `  render3D: (ui, p) => ui.show3D(plate, p),`,
    `  render2D: (ui) => {`,
    `    ui.show(placeat([${fmtNum(px)}, ${fmtNum(py)}, 0], primer), { stroke: "muted", width: 0.8 });`,
    `    ui.show(placeat([${fmtNum(x)}, ${fmtNum(y)}, 0], part1), { stroke: "ink", width: 1.2 });`,
    `  },`,
    `  info: (p) => printInfo(plate, p),`,
    `};`,
    "",
  ].join("\n");
}

/**
 * Insert a placed part snippet into an existing script.
 * Places `const partN = <snippet>;` and `const placedPartN = placeat([x, y, 0], partN);`
 * before the final top-level `return` statement (or appends at the end if there is none).
 */
export function insertIntoPlateScript(source, snippet, opts = {}) {
  const src = String(source || "");
  const x = Number.isFinite(Number(opts.x)) ? Number(opts.x) : 100;
  const y = Number.isFinite(Number(opts.y)) ? Number(opts.y) : 100;
  const snip = String(snippet || "{}").trim();
  const varName = nextPartName(src);
  const placedName = "placed_" + varName;

  const lines = [];
  if (/\bthreadShell\s*\(/.test(snip) && !/\bthreadShell\b/.test(src)) {
    lines.push(`const { threadShell } = await load("brickwork");`);
  }
  const spokeMissing = ["profiledSpokeMesh", "profiledHelix", "rPoly", "rD", "rDoubleD", "rFlute", "smoothstep", "lerp", "spiralDisk", "annulus", "fourierProfile", "envelopeFromPath", "splitClosedOutline", "spokeCountForSides"]
    .filter((k) => new RegExp("\\b" + k + "\\b").test(snip) && !new RegExp("\\b" + k + "\\b").test(src));
  if (spokeMissing.length) {
    lines.push(`const { ${spokeMissing.join(", ")} } = await load("spoke");`);
  }
  lines.push(...hingeImports(snip, src));
  const blockMissing = ["helix", "seg"].filter((k) => new RegExp("\\b" + k + "\\s*\\(").test(snip) && !new RegExp("\\b" + k + "\\b").test(src));
  if (!/\bplaceat\b/.test(src)) {
    lines.push(`const { placeat${/\bstack\b/.test(snip) ? ", stack" : ""}${blockMissing.length ? ", " + blockMissing.join(", ") : ""} } = await load("blocks");`);
  } else {
    const extra = [];
    if (/\bstack\b/.test(snip) && !/\bstack\b/.test(src)) extra.push("stack");
    extra.push(...blockMissing);
    if (extra.length) lines.push(`const { ${extra.join(", ")} } = await load("blocks");`);
  }
  lines.push(`// Added from Params`);
  lines.push(`const ${varName} = ${snip};`);
  lines.push(`const ${placedName} = placeat([${fmtNum(x)}, ${fmtNum(y)}, 0], ${varName});`);
  const hasPlate = /^(const|let|var)\s+plate\s*=/m.test(src);
  if (hasPlate) {
    lines.push("plate = seq(plate, " + placedName + ");");
    const hasSeq = /(?:const|let|var)\s+\{[^}]*\bseq\b[^}]*\}\s*=\s*await\s+load\(/.test(src)
      || /(?:const|let|var|function)\s+seq\b/.test(src)
      || lines.some((l) => /const \{[^}]*\bseq\b/.test(l));
    if (!hasSeq) lines.unshift('const { seq } = await load("blocks");');
  }
  const block = lines.join("\n");
  const base = hasPlate ? src.replace(/^(const|let|var)(\s+plate\s*=)/m, "let$2") : src;

  // Prefer the top-level return; fall back to the last return for indented scripts.
  const rets = [...base.matchAll(/^([ \t]*)return\b/gm)];
  const top = rets.filter((m) => m[1] === "");
  const last = top.length ? top[top.length - 1] : rets[rets.length - 1];
  if (last) {
    const idx = last.index;
    const before = base.slice(0, idx).replace(/\s*$/, "");
    let after = base.slice(idx);
    if (hasPlate) {
      after = after.replace(/(render2D:\s*\(?ui\)?\s*=>\s*\{)(\r?\n)/,
        "$1" + "\n" + "    ui.show(" + placedName + ", { stroke: 'ink', width: 1.2 });" + "\n");
    }
    return (before ? before + "\n\n" : "") + block + "\n\n" + after;
  }
  const trimmed = base.replace(/\s*$/, "");
  return (trimmed ? trimmed + "\n\n" : "") + block + "\n";
}

/** Extruded XY bounds of a placed part, excluding pen-up travel. */
export function placedBounds(block) {
  if (block && block.type === "seq" && Array.isArray(block.items) && block.items.length
      && block.items.every((k) => k.type === "placeat" || k.type === "seq")) {
    return block.items.map(placedBounds).reduce(unionBounds, emptyBounds());
  }
  const b = emptyBounds();
  if (!block || typeof block.arcs !== "function") return b;
  const child = block.type === "placeat" ? block.of : block;
  let pose = block.type === "placeat" ? block.destPlain().slice() : [0, 0, 0, 0];
  // A standalone PlaceAt starts at destPlain(); a standalone part is walked from its own origin.
  let width = 0;
  for (const row of child.arcs()) {
    const len = Number(row[0]) || 0, angle = Number(row[1]) || 0, ex = row[2];
    if (ex && ex.width != null) width = Number(ex.width);
    const steps = Math.max(1, Math.ceil(Math.abs(angle) / (Math.PI / 12)));
    for (let i = 0; i < steps; i++) {
      const a = arcIface(len / steps, angle / steps);
      const next = composeInto([0, 0, 0, 0], pose, [a.dx, a.dy, a.dtheta, 0]);
      if (width > 0 && (len !== 0 || angle !== 0)) {
        for (const p of [pose, next]) {
          b.xmin = Math.min(b.xmin, p[0] - width / 2);
          b.xmax = Math.max(b.xmax, p[0] + width / 2);
          b.ymin = Math.min(b.ymin, p[1] - width / 2);
          b.ymax = Math.max(b.ymax, p[1] + width / 2);
        }
      }
      pose = next;
    }
  }
  return b;
}

function emptyBounds() { return { xmin: Infinity, xmax: -Infinity, ymin: Infinity, ymax: -Infinity }; }
function unionBounds(a, b) {
  return { xmin: Math.min(a.xmin, b.xmin), xmax: Math.max(a.xmax, b.xmax),
    ymin: Math.min(a.ymin, b.ymin), ymax: Math.max(a.ymax, b.ymax) };
}
function shift(b, dx, dy) {
  return { xmin: b.xmin + dx, xmax: b.xmax + dx, ymin: b.ymin + dy, ymax: b.ymax + dy };
}
function finiteBounds(b) { return Number.isFinite(b.xmin) && Number.isFinite(b.ymin); }
const GAP = 5;
function overlaps(a, b, gap = GAP) {
  return a.xmin < b.xmax + gap && a.xmax + gap > b.xmin && a.ymin < b.ymax + gap && a.ymax + gap > b.ymin;
}
function inside(b) { return b.xmin >= 2 && b.ymin >= 2 && b.xmax <= 198 && b.ymax <= 198; }

function flattenPlate(b, out = []) {
  if (!b) return out;
  if (b.type === "seq" && Array.isArray(b.items)) for (const k of b.items) flattenPlate(k, out);
  else out.push(b);
  return out;
}

/** Source placements in a plate created by buildNewPlateScript, in printing order. */
function generatedPlacements(src) {
  if (!src.startsWith("// Printable plate:")) return null;
  const num = "(-?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:e[+-]?\\d+)?)";
  const out = [];
  const plate = /^(?:const|let|var)\s+plate\s*=\s*seq\(\s*\n([\s\S]*?)\n\);/m.exec(src);
  if (!plate) return null;
  const first = new RegExp("^\\s*placeat\\(\\[" + num + ",\\s*" + num + ",\\s*0\\],\\s*(primer|part1)\\),?\\s*$", "mg");
  for (const m of plate[1].matchAll(first)) out.push({ name: m[3], x: Number(m[1]), y: Number(m[2]) });
  const added = new RegExp("^const placed_(part\\d+) = placeat\\(\\[" + num + ",\\s*" + num + ",\\s*0\\],\\s*(part\\d+)\\);", "mg");
  for (const m of src.matchAll(added)) out.push({ name: m[1], x: Number(m[2]), y: Number(m[3]) });
  return out;
}

function movePlacements(src, moves) {
  const num = "(-?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:e[+-]?\\d+)?)";
  let out = src;
  for (const m of moves) {
    const re = new RegExp("placeat\\(\\[" + num + ",\\s*" + num + ",\\s*0\\],\\s*" + m.name + "\\)", "g");
    out = out.replace(re, (all, x, y) => Number(x) === m.x && Number(y) === m.y
      ? "placeat([" + fmtNum(m.nx) + ", " + fmtNum(m.ny) + ", 0], " + m.name + ")" : all);
  }
  return out;
}

function packGroups(groups) {
  const orders = [groups, [...groups].sort((a, b) => (b.box.ymax - b.box.ymin) - (a.box.ymax - a.box.ymin)),
    [...groups].sort((a, b) => (b.box.xmax - b.box.xmin) - (a.box.xmax - a.box.xmin))];
  for (const order of orders) for (const transpose of [false, true]) {
    for (const limit of [196, 180, 160, 140, 120, 100]) {
      let u = 0, v = 0, row = 0, ok = true;
      const result = [];
      for (const g of order) {
        const w = g.box.xmax - g.box.xmin, h = g.box.ymax - g.box.ymin;
        const gu = transpose ? h : w, gv = transpose ? w : h;
        if (u > 0 && u + gu > limit) { u = 0; v += row + GAP; row = 0; }
        const left = transpose ? v : u, bottom = transpose ? u : v;
        result.push({ g, dx: left - g.box.xmin, dy: bottom - g.box.ymin });
        u += gu + GAP;
        row = Math.max(row, gv);
        if (u - GAP > 196 || v + gv > 196) { ok = false; break; }
      }
      if (!ok) continue;
      const all = result.reduce((a, r) => unionBounds(a, shift(r.g.box, r.dx, r.dy)), emptyBounds());
      const cx = 100 - (all.xmin + all.xmax) / 2, cy = 100 - (all.ymin + all.ymax) / 2;
      return result.map((r) => ({ g: r.g, dx: Math.round((r.dx + cx) * 10) / 10, dy: Math.round((r.dy + cy) * 10) / 10 }));
    }
  }
  return null;
}

/** Append a part to an existing plate at the requested position, or at a free position. */
export async function appendToPlateScript(source, snippet, opts, DrawingRepl) {
  const src = String(source || "");
  if (!/^(const|let|var)\s+plate\s*=/m.test(src)) throw new Error("The selected file has no plate to add a part to.");
  const make = () => {
    const r = new DrawingRepl();
    r.consumeResult = false;
    r.hasUi = false;
    if (opts && opts.source) r.source = opts.source;
    return r;
  };
  const existing = make();
  await existing.run(src);
  if (!existing.result || !existing.result.plate) throw new Error("The selected file did not return a plate.");
  const items = flattenPlate(existing.result.plate);
  const boxes = items.map(placedBounds);

  const partRepl = make();
  await partRepl.run(buildNewPlateScript(snippet, { x: 0, y: 0 }));
  const newItem = flattenPlate(partRepl.result.plate)[1];
  const local = placedBounds(newItem);
  const x = Number.isFinite(Number(opts && opts.x)) ? Number(opts.x) : 100;
  const y = Number.isFinite(Number(opts && opts.y)) ? Number(opts.y) : 100;

  const free = (px, py) => {
    if (!finiteBounds(local)) return false;
    const b = shift(local, px, py);
    return inside(b) && !boxes.some((o) => finiteBounds(o) && overlaps(b, o));
  };
  if (free(x, y)) return insertIntoPlateScript(src, snippet, { x, y });
  const candidates = [];
  for (let py = 4; py <= 196; py += 4) for (let px = 4; px <= 196; px += 4) candidates.push([px, py]);
  // Prefer positions near the requested one, staying near the plate centerline.
  const score = ([px, py]) => 2 * Math.abs(px - 100) + Math.hypot(px - x, py - y);
  candidates.sort((a, b) => score(a) - score(b));
  for (const [px, py] of candidates) {
    if (free(px, py)) return insertIntoPlateScript(src, snippet, { x: px, y: py });
  }

  // A first part is usually centered. Rearrange an Add-to-plate file only if nothing else fits.
  const placements = generatedPlacements(src);
  if (placements && placements.length === items.length && finiteBounds(local)) {
    let groups = items.map((item, i) => ({
      box: boxes[i],
      members: [{ ...placements[i] }],
    }));
    const pi = groups.findIndex((g) => g.members[0].name === "primer");
    const fi = groups.findIndex((g) => g.members[0].name === "part1");
    if (pi >= 0 && fi >= 0) {
      groups[fi].box = unionBounds(groups[fi].box, groups[pi].box);
      groups[fi].members.push(...groups[pi].members);
      groups.splice(pi, 1);
    }
    const newGroup = { box: local, members: [], added: true };
    groups.push(newGroup);
    if (groups.every((g) => finiteBounds(g.box))) {
      const packed = packGroups(groups);
      if (packed) {
        const moves = [];
        let nx = 0, ny = 0;
        for (const p of packed) {
          if (p.g.added) { nx = p.dx; ny = p.dy; }
          else for (const m of p.g.members) moves.push({ ...m, nx: Math.round((m.x + p.dx) * 10) / 10, ny: Math.round((m.y + p.dy) * 10) / 10 });
        }
        return insertIntoPlateScript(movePlacements(src, moves), snippet, { x: nx, y: ny });
      }
    }
  }
  throw new Error("Not enough room on this plate for another part. Choose another plate or create a new one.");
}
