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
  const block = lines.join("\n");

  // Find the last top-level `return` (at column 0, ignoring leading spaces)
  const retMatches = [...src.matchAll(/^([ \t]*)return\b/gm)];
  if (retMatches.length > 0) {
    const last = retMatches[retMatches.length - 1];
    const idx = last.index;
    const before = src.slice(0, idx).replace(/\s*$/, "");
    const after = src.slice(idx);
    return (before ? before + "\n\n" : "") + block + "\n\n" + after;
  }
  const trimmed = src.replace(/\s*$/, "");
  return (trimmed ? trimmed + "\n\n" : "") + block + "\n";
}
