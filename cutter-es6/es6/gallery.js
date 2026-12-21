/** v108g: Gallery (replaces the Objects panel). App only: not part of the ESP32 flash.
 * A script is registered when it is run or load()ed and its result opts in: gallery: true, or a
 * renderGalleryPreview(ui) function (unless gallery === false). Thumbnails are kept per script path.
 */

/** does a script result opt in to the Gallery? */
export function galleryOptIn(r) {
  if (!r || typeof r !== "object" || r.gallery === false) return false;
  return r.gallery === true || typeof r.renderGalleryPreview === "function";
}

/** thumbnail source: "gallery" (renderGalleryPreview) -> "2d" (render2D) -> "3d" (render3D / print3D) -> null */
export function galleryPreviewKind(r) {
  if (!galleryOptIn(r)) return null;
  if (typeof r.renderGalleryPreview === "function") return "gallery";
  if (typeof r.render2D === "function") return "2d";
  if (typeof r.render3D === "function" || typeof r.print3D === "function") return "3d";
  return null;
}

/** entries: { path: { thumb, updatedAt } }; drops entries whose script no longer exists or is in trash */
export function pruneGallery(entries, exists, isTrash = () => false) {
  const out = {};
  for (const [p, e] of Object.entries(entries || {})) {
    if (typeof p === "string" && e && typeof e === "object" && exists(p) && !isTrash(p)) out[p] = e;
  }
  return out;
}

/**
 * What the Gallery shows in folder cwd (folder mode like Files): subfolders that contain a registered
 * item (directly or deeper), and the registered items directly in cwd. Empty folders never appear.
 */
export function galleryListing(paths, cwd = "") {
  const folders = new Set();
  const files = [];
  const pre = cwd ? cwd + "/" : "";
  for (const p of paths) {
    if (!p.startsWith(pre)) continue;
    const rest = p.slice(pre.length).split("/").filter(Boolean);
    if (rest.length === 1) files.push(p);
    else if (rest.length > 1) folders.add(pre + rest[0]);
  }
  return { folders: [...folders].sort(), files: files.sort() };
}

/** 2D thumbnail: the shown uses -> SVG strokes (turtle turns are radians in blocks, degrees in SVG strokes). */
export function usesToSvgStrokes(uses) {
  const R2D = 180 / Math.PI;
  const out = [];
  for (const u of uses) {
    const rows = [];
    try {
      // arcs() may yield one reused result array: copy each row while iterating
      for (const row of u.root.arcs()) rows.push([row[0], row[1], row[2]]);
    } catch {
      continue;
    }
    const step = (x, y, hd, s, da) => {
      if (Math.abs(da) < 1e-12) return [x + s * Math.cos(hd), y + s * Math.sin(hd), hd];
      const half = da / 2, chord = (s * Math.sin(half)) / half, mid = hd + half;
      return [x + chord * Math.cos(mid), y + chord * Math.sin(mid), hd + da];
    };
    let x = (u.startPoint || [0, 0])[0], y = (u.startPoint || [0, 0])[1], th = u.startAngle || 0;
    let cur = null, penUpBefore = true;
    const width = u.width == null ? 1.2 : u.width;
    for (const row of rows) {
      const s = Number(row[0]) || 0, da = Number(row[1]) || 0, ex = row[2] || {};
      const penUp = ex.width === 0 && !ex.dash;
      if (penUp) { cur = null; penUpBefore = true; }
      else {
        if (!cur || penUpBefore) {
          cur = { startPoint: [x, y], startAngle: th * R2D, turtlePath: [], stroke: u.stroke || "ink", width: width > 0 ? width : 1.2, fill: u.fill || ex.fill || null };
          out.push(cur);
        }
        cur.turtlePath.push([s, da * R2D]);
        penUpBefore = false;
      }
      [x, y, th] = step(x, y, th, s, da);
    }
  }
  return out;
}

/**
 * v108j: key of the built-in Examples sources (FNV-1a over every path + source, sorted by path). Stored in
 * localStorage after the Examples were run once to seed the Gallery; a changed key (new version with changed
 * Examples) seeds them again.
 */
export function examplesSeedKey(examples) {
  let h = 0x811c9dc5;
  const add = (s) => {
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
  };
  for (const p of Object.keys(examples || {}).sort()) {
    add(p + "\n");
    add(String(examples[p]) + "\n\u0000");
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** v108j: does the Gallery need (re)seeding from the built-in Examples? */
export function gallerySeedNeeded(storedKey, key) {
  return storedKey !== key;
}
