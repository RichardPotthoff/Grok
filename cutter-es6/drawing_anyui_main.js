/**
 * Drawing REPL chrome — icon-rail sidebars.
 * v101: both rails have all views (Files, Editor, Preview, 3D, Objects, Log, Printer); each side is
 * multi-select, a view lives on one side at a time. The hide buttons also re-open a closed side
 * (restoring its views); the two sides never both collapse.
 */

import VBox from "./anyui/v-box-cls.js";
import HBox from "./anyui/h-box-cls.js";
import Button from "./anyui/button-cls.js";
import Html from "./anyui/html-cls.js";
import Tree from "./anyui/tree-cls.js";
import Dropdown from "./anyui/dropdown-cls.js";
import FloatSlider from "./anyui/float-slider-cls.js";
import IntSlider from "./anyui/int-slider-cls.js";
import Checkbox from "./anyui/checkbox-cls.js";
import { makeSnippet, buildNewPlateScript, appendToPlateScript } from "./es6/plate-snippet.js";
import {
  API_HELP,
  DEFAULT_SCRIPT,
  EXAMPLES,
  DrawingRepl,
  isExamplesPath,
  STORAGE_KEY,
  isTrashPath,
  clipSettings,
  loadSession,
  newScript,
  saveSession,
  isPrintable,
} from "./es6/drawing-repl.js";
import { LogWidget, GalleryWidget, ScriptWidget, StageWidget, Preview3dWidget } from "./es6/drawing-ui-cls.js";
import { RAIL, ED_ICON } from "./es6/rail-icons.js";
import { ICON_EXAMPLES } from "./es6/icon-examples.js"; // v108e: app-only Examples/Icons
import { FONT_EXAMPLES, text, dim, measureText } from "./es6/shp-font.js"; // v108n: app-only ISO 3098 Type B font (Norm Stroke bulge table)
import { site } from "./es6/site.js";
import { galleryOptIn, galleryPreviewKind, pruneGallery, usesToSvgStrokes, examplesSeedKey, gallerySeedNeeded } from "./es6/gallery.js"; // v108g, v108j
import { drawingToSvg, strokeToSvgD } from "./es6/tool-icons.js"; // v108g: 2D gallery thumbnails
import { PathView } from "./es6/preview3d.js"; // v108g: 3D gallery thumbnails
import { LOD_MODES, meshForLod, normalizeLod } from "./es6/lod-mesh.js"; // v108h: render3D LOD
import { asBlock } from "./es6/blocks.js";
import { Zip } from "./es6/ZipEngine.js";
import { copyText, pasteText } from "./es6/clipboard.js";
// v108e: Examples/Icons lives in the app only (drawing-repl.js is in the ESP32 flash)
Object.assign(EXAMPLES, ICON_EXAMPLES);
// v108n: load("font") — ISO 3098 Type B text and dimensions for 2D previews (app only, not in the ESP32 flash)
site.set("font", { text, dim, measureText });
Object.assign(EXAMPLES, FONT_EXAMPLES);
import {
  DEVICE_KEY,
  JOB_KEY,
  DEVICE_DIR,
  isDevicePath,
  defaultBase,
  normBase,
  makeDevice,
  checkSyntax,
  deviceName,
  formatJobError,
  statusView,
  treeNodes,
  makeBoardLink,
  restartDone,
  runLoopback,
} from "./es6/device-client.js";
import { PrinterSim, fnv1a, FNV_INIT } from "./es6/printer-sim.js";
import { printerDefaults, tubeMesh, gcodeToMesh, gcodeLines, startText, endText } from "./es6/gcode.js";

const fill = {
  display: "flex",
  flex: "1 1 auto",
  width: "100%",
  minHeight: "0",
  minWidth: "0",
  alignItems: "stretch",
};

const repl = new DrawingRepl();
const session = loadSession();
const scripts = session.scripts.length ? session.scripts : [newScript("mixedPlate", DEFAULT_SCRIPT)];
let active = Math.max(0, Math.min(scripts.length - 1, session.active || 0));

// v101: symmetric side rails. Each view is on at most one side; a closed side remembers its views.
const VIEW_ORDER = ["files", "editor", "preview", "3d", "gallery", "params", "log", "printer"]; // v110: Params
const savedLayout = session.layout && typeof session.layout === "object" ? session.layout : {};
const cleanViews = (a, fb) => (Array.isArray(a) ? VIEW_ORDER.filter((v) => a.includes(v === "objects" ? "gallery" : v)) : fb.slice()); // v108g: saved "objects" -> gallery
let leftOpen = savedLayout.leftOpen !== false;
let rightOpen = savedLayout.rightOpen === true;
const leftViews = new Set(cleanViews(savedLayout.leftViews, ["files"]));
const rightViews = new Set(cleanViews(savedLayout.rightViews, []));
for (const v of leftViews) rightViews.delete(v);
if (!leftOpen && !rightOpen) leftOpen = true;
if (leftOpen && !leftViews.size) leftViews.add(rightViews.has("files") ? "editor" : "files");
if (rightOpen && !rightViews.size) rightViews.add("preview");
// v108j: first visit (nothing stored yet, e.g. private mode): Gallery with Examples/CookieCutters on the left,
// 3D Preview on the right, Editor closed.
const freshVisit = (() => {
  try {
    return localStorage.getItem(STORAGE_KEY) == null && localStorage.getItem("arc-drawing-repl-v1") == null;
  } catch {
    return true; // storage blocked: nothing can be stored, so every load is a first visit
  }
})();
if (freshVisit && !session.layout) {
  leftViews.clear();
  leftViews.add("gallery");
  leftOpen = true;
  rightViews.clear();
  rightViews.add("3d");
  rightOpen = true;
}
let editorShown = false; // boot opens the active script in the editor once
const hiddenScripts = new Set();

// Opened built-in example (not stored). null when a user script is active.
let examplePath = null;
const printable = new Set(); // v105: paths of printable scripts (cutter.printableScripts)
let exampleDirty = false;
let exampleOriginal = ""; // the text it was opened with (built-in example or the device copy)

// v93: the esp32-stream board (es6/device-client.js): Device folder, Save to device, Send job, Printer panel
const lsGet = (k) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const lsSet = (k, v) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* private mode */
  }
};
let deviceBase = normBase(lsGet(DEVICE_KEY) || defaultBase(typeof location !== "undefined" ? location : null));
let device = makeDevice({ fetch: (...a) => fetch(...a), base: deviceBase, pageProtocol: location.protocol });
let deviceList = null; // [{name, size}] once listed
let deviceState = deviceBase ? "tap to connect" : "set the address: Printer panel";
let lastStatus = null;
// v107g/v107i: the board's progress traits as one model (es6/device-client.js makeBoardLink), fed by the /sync
// WebSocket (ws-json). The Mirror sync and the Printer panel read it.
let sync = null; // v107e progress sync: {rec, sim, lines, fed, link, onChange, onError, seen, fails, t0}
const newLink = () => {
  const l = makeBoardLink({ base: deviceBase });
  l.on("change", onLinkChange);
  return l;
};
let link = newLink();
const isReadOnlyPath = (n) => isExamplesPath(n) || isDevicePath(n);

const editors = scripts.map(
  (s, i) =>
    new ScriptWidget({
      id: "script-" + s.id,
      value: s.text || "",
      name: s.name || "Script " + (i + 1),
      layout: { ...fill, height: "100%" },
    }),
);

const exampleEditor = new ScriptWidget({
  id: "script-example",
  value: "",
  name: "",
  layout: { ...fill, height: "100%" },
});

function editorText(i) {
  return editors[i] ? editors[i].get("value") || "" : "";
}

function scriptName(i) {
  return editors[i]?.get("name") || scripts[i]?.name || "Script " + (i + 1);
}

function persist() {
  scripts.forEach((s, i) => {
    if (isExamplesPath(scriptName(i)) || isExamplesPath(s.name)) return;
    s.text = editorText(i);
    s.name = editors[i].get("name") || s.name;
  });
  const stored = scripts.filter((s, i) => !isExamplesPath(scriptName(i)) && !isExamplesPath(s.name));
  let storedActive = stored.indexOf(scripts[active]);
  if (storedActive < 0) storedActive = 0;
  saveSession({
    scripts: stored,
    active: storedActive,
    lod: preview3d.get("lod") || "surface", // v108h (v108k: default surface)
    shader: preview3d.get("shader") || "phong",
    showPlate: preview3d.get("showPlate") !== false,
    clipOn: preview3d.get("clipOn") === true, // v102
    clipTop: preview3d.get("clipTop"),
    clipBot: preview3d.get("clipBot"),
    clipDz: preview3d.get("clipDz") || 0.2,
    clipCustom,
    layout: { leftViews: [...leftViews], rightViews: [...rightViews], leftOpen, rightOpen }, // v101
  });
}

const btnFit = new Button({ description: "Fit" });
const btnHelp = new Button({ description: "Help" });
const btnRun = new Button({ description: "Run", button_style: "primary" });
const btnCopy = new Button({ description: "Copy" });
const btnLogCopy = new Button({ description: "Copy" });
const btnLogClear = new Button({ description: "Clear" });
const btnNew = new Button({ description: "+ Script" });
const btnZipDown = new Button({ description: "Download" });
const btnZipUp = new Button({ description: "Upload" });
const btnPaste = new Button({ description: "Paste" });
const btnAppDownload = new Button({ description: "Download app" });
// Set by the bundle's head script only when this page is served over http(s) by the ESP32 at /app/ (v91);
// "" on file:// and on GitHub Pages, so the button is not shown there.
let appDownloadUrl = (typeof window !== "undefined" && window.CUTTER_APP_DOWNLOAD) || "";
// v108p: on GitHub Pages the bundled single-file app exists only after the manual Pages build; probe it below.
const PAGES_APP = "./index_drawing_anyui.html";
const btnClose = new Button({ description: "Close" });
const btnClearCanvas = new Button({ description: "Clear" });
const btnRename = new Button({ description: "Rename" });
const btnFilesDelete = new Button({ description: "Delete" }); // v108i: Files toolbar delete (user -> trash, Device -> board)
const btnEmptyTrash = new Button({ description: "Empty trash" });
const btnSaveCopy = new Button({ description: "Save copy" });
// v105: Done and Output on/off are gone (Editor and Files are separate views; Output hid a script's 2D drawing).
// Printable scripts (return {print3D}) get three icon buttons in the Editor bar.
// v108e: editor bar icons are blocks (seq + placeat) in es6/rail-icons.js, like the rail icons
const btnEdSend = new Button({ description: "Send job (print on the ESP32)", icon: ED_ICON.send });
const btnEdDownload = new Button({ description: "Download G-code", icon: ED_ICON.download });
const btnEdSimulate = new Button({ description: "Play preview (3D)", icon: ED_ICON.simulate });
const btnToDevice = new Button({ description: "To device" });
const btnDevAddr = new Button({ description: "Address" });
const btnDevStop = new Button({ description: "Stop" });
const btnDevDelete = new Button({ description: "Delete" });

const btnFiles = new Button({ description: "Files", icon: RAIL.files });
const btnHideLeft = new Button({ description: "Hide left", icon: RAIL.hideLeft });
const btnPreview = new Button({ description: "Preview", icon: RAIL.preview });
const btn3d = new Button({ description: "3D", icon: RAIL.preview3d });
const btn3dSettings = new Button({ description: "Settings" });
const btn3dClear = new Button({ description: "Clear" });
// v108f: the editor's printable buttons, also in the 3D Preview toolbar (separate widgets, same actions)
const preview3dLabel = new Html({ value: `<span class="panel-label">3D</span>` });
const LOD_LABELS = ["Full", "Lines", "Surface"]; // v108h
// v108k: Surface is the default 3D LOD (no layer moire, lighter on phones); a saved choice is kept
const initialLod = LOD_MODES.includes(session.lod) ? session.lod : "surface";
const lodSelect = new Dropdown({
  options: LOD_LABELS,
  index: LOD_MODES.indexOf(initialLod),
  _dom_classes: ["lod-select"],
  layout: { width: "auto", flex: "0 0 auto" },
});
const btn3dSend = new Button({ description: "Send job (print on the ESP32)", icon: ED_ICON.send });
const btn3dDownload = new Button({ description: "Download G-code", icon: ED_ICON.download });
const btn3dSimulate = new Button({ description: "Play preview (3D)", icon: ED_ICON.simulate });
const btn3dUpload = new Button({ description: "G-code" });
const btnGallery = new Button({ description: "Gallery", icon: RAIL.gallery });
const btnLog = new Button({ description: "Log", icon: RAIL.log });
const btnPrinter = new Button({ description: "Printer", icon: RAIL.printer });
const btnHideRight = new Button({ description: "Hide right", icon: RAIL.hideRight });
// v101: the other rail gets its own copy of every view button
const mkRailBtn = (description, icon) => new Button({ description, icon });
const L = { files: btnFiles, editor: mkRailBtn("Editor", RAIL.editor), preview: mkRailBtn("Preview", RAIL.preview), "3d": mkRailBtn("3D", RAIL.preview3d), gallery: mkRailBtn("Gallery", RAIL.gallery), log: mkRailBtn("Log", RAIL.log), params: mkRailBtn("Params", RAIL.params), printer: mkRailBtn("Printer", RAIL.printer) };
const R = { files: mkRailBtn("Files", RAIL.files), editor: mkRailBtn("Editor", RAIL.editor), preview: btnPreview, "3d": btn3d, gallery: btnGallery, params: mkRailBtn("Params", RAIL.params), log: btnLog, printer: btnPrinter };

const scriptNameLabel = new Html({ value: `<span class="panel-label">script</span>` });


const stage = new StageWidget({
  id: "drawing-stage",
  strokes: [],
  layout: { ...fill, minHeight: "80px", minWidth: "80px" },
});

const previewHead = new HBox({
  gap: "6px",
  children: [
    new Html({ value: `<span class="panel-label">Preview</span>` }),
    btnFit,
    btnClearCanvas,
  ],
  layout: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    width: "100%",
    flex: "0 0 auto",
    padding: "4px 6px",
  },
});

const previewPanel = new VBox({
  gap: "0px",
  children: [previewHead, stage],
  layout: { ...fill },
});

// v118o: default Z-clip presets per LOD; explicit saved choices are kept.
let clipCustom = session.clipCustom === true;
function defaultClip(mode) {
  const rgba = (h, a) => [...[1, 3, 5].map((k) => parseInt(h.slice(k, k + 2), 16) / 255), a];
  return mode === "surface"
    ? { top: rgba("#e07a38", 1), bot: rgba("#e07a38", 1), dz: 0.2 } // Solid
    : { top: rgba("#ff3b1f", 1), bot: rgba("#ff3b1f", 0), dz: 0.1 }; // Hot filament (Full, Lines)
}
function initialClipSettings() {
  const c = clipSettings(session);
  delete c.clipCustom;
  if (clipCustom) return c;
  const d = defaultClip(initialLod);
  return { ...c, clipTop: d.top, clipBot: d.bot, clipDz: d.dz };
}
const preview3d = new Preview3dWidget({
  id: "drawing-3d",
  mesh: null,
  lod: initialLod, // v108h
  shader: session.shader === "flat" ? "flat" : "phong",
  showPlate: session.showPlate !== false,
  ...initialClipSettings(), // v102 (also migrates v100/v101 clipMode)
  layout: { ...fill, minHeight: "80px" },
});
function applyDefaultClip() {
  if (!clipCustom) preview3d.setClipSettings(defaultClip(preview3d.get("lod")));
}

const preview3dHead = new HBox({
      gap: "6px",
      children: [
        preview3dLabel,
        lodSelect,
        btn3dSettings,
        btn3dUpload,
        btn3dClear,
      ],
      layout: {
        display: "flex",
        alignItems: "center",
        gap: "6px",
        width: "100%",
        flex: "0 0 auto",
        padding: "4px 6px",
      },
});
preview3d.onAutoRotate = (on) => {
  preview3dHead.set("layout", { ...preview3dHead.get("layout"), display: on ? "none" : "flex" });
  preview3dHead.save_changes();
};
preview3d.onAutoRotate(true);
const preview3dPanel = new VBox({
  gap: "0px",
  children: [
    preview3dHead,
    preview3d,
  ],
  layout: { ...fill },
});

// v108g: Gallery replaces the Objects panel
const gallery = new GalleryWidget({
  id: "drawing-gallery",
  items: [],
  cwd: "",
  layout: { ...fill, overflow: "auto" },
});

const galleryPanel = new VBox({
  gap: "0px",
  children: [
    new HBox({
      gap: "6px",
      children: [new Html({ value: `<span class="panel-label">Gallery</span>` })],
      layout: { display: "flex", alignItems: "center", width: "100%", flex: "0 0 auto", padding: "4px 6px" },
    }),
    gallery,
  ],
  layout: { ...fill },
});

const log = new LogWidget({
  id: "drawing-log",
  lines: [],
  layout: { ...fill },
});

const logPanel = new VBox({
  gap: "0px",
  children: [
    new HBox({
      gap: "6px",
      children: [
        new Html({ value: `<span class="panel-label">Log</span>` }),
        btnHelp,
        btnLogCopy,
        btnLogClear,
      ],
      layout: {
        display: "flex",
        alignItems: "center",
        gap: "6px",
        width: "100%",
        flex: "0 0 auto",
        padding: "4px 6px",
      },
    }),
    log,
  ],
  layout: { ...fill },
});

const printerView = new Html({ value: "" });
// v104: Source selector + temperature / fan dashboard (static markup: rendered once, handlers delegated below)
const SIM_KEY = "cutter.simSource";
const simCtl = new Html({
  value:
    '<div class="psim">' +
    '<div class="psim-row">' +
    '<label title="Where the G-code goes and where the readings come from">Source <select class="psim-src">' +
    '<option value="app">App Sim (offline)</option><option value="uart">ESP32 → UART</option><option value="loop">ESP32 → App Sim</option>' +
    "</select></label>" +
    '<label class="psim-mirror" title="ESP32 → UART: the app re-runs the job script and follows the ack count of the board in the 3D view (polls /status; the board sends the app no lines)"><input type="checkbox" class="psim-mir"> Mirror to 3D</label>' +
    '<select class="psim-job" title="Printable script for ▶ Run / Send job (scripts that return {print3D})"></select>' +
    '<button type="button" class="psim-run" data-ps="run">▶ Run</button>' +
    '<button type="button" data-ps="stop" title="Stop the app simulator (and, for ESP32 → App Sim, the board stream)">■</button>' +
    '<select class="psim-speed" title="Simulation speed (App Sim, loopback, mirror)"><option value="1">1×</option><option value="5" selected>5×</option><option value="20">20×</option><option value="100">100×</option><option value="0">max</option></select>' +
    "</div>" +
    '<div class="psim-row psim-temps">' +
    '<span class="psim-read">T –/–°  B –/–°  fan –</span>' +
    '<label title="Hotend target °C (M104; 0 = off)">T<input class="psim-t" type="number" min="0" max="300" step="5" value="200"></label><button type="button" data-ps="T">Set</button>' +
    '<label title="Bed target °C (M140; 0 = off)">B<input class="psim-b" type="number" min="0" max="120" step="5" value="60"></label><button type="button" data-ps="B">Set</button>' +
    '<label title="Fan % (M106; 0 = M107 off)">Fan<input class="psim-f" type="number" min="0" max="100" step="10" value="100"></label><button type="button" data-ps="F">Set</button>' +
    "</div></div>",
});
const printerPanel = new VBox({
  gap: "0px",
  children: [
    new HBox({
      gap: "6px",
      wrap: true,
      children: [new Html({ value: `<span class="panel-label">Printer</span>` }), btnDevAddr, btnDevStop],
      layout: {
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: "6px",
        width: "100%",
        flex: "0 0 auto",
        padding: "4px 6px",
      },
    }),
    simCtl,
    printerView,
  ],
  layout: { ...fill, overflow: "auto" },
});

const fileTree = new Tree({
  id: "script-tree",
  mode: "folder",
  cwd: "",
  nodes: [],
  selected: "",
  layout: { ...fill, overflow: "auto" },
});

const filesHead = new HBox({
  wrap: true,
  gap: "4px",
  children: [btnNew, btnPaste, btnRename, btnZipDown, btnZipUp, ...(appDownloadUrl ? [btnAppDownload] : [])],
  layout: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    width: "100%",
    flex: "0 0 auto",
    padding: "4px",
  },
});

const filesView = new VBox({
  gap: "0px",
  children: [filesHead, fileTree],
  layout: { ...fill },
});

const editorHead = new HBox({
  wrap: true,
  gap: "4px",
  children: [btnRun, btnCopy, scriptNameLabel],
  layout: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    width: "100%",
    flex: "0 0 auto",
    padding: "4px",
  },
});

const scriptContainer = new VBox({
  gap: "0px",
  children: [],
  layout: { ...fill, minHeight: "0" },
});

const editorView = new VBox({
  gap: "0px",
  children: [editorHead, scriptContainer],
  layout: { ...fill },
});

const leftIcons = new VBox({
  gap: "0px",
  children: [...VIEW_ORDER.map((v) => L[v]), btnHideLeft],
  layout: {
    display: "flex",
    flexDirection: "column",
    width: "40px",
    minWidth: "40px",
    flex: "0 0 40px",
    background: "#f4f1ea",
    borderRight: "1px solid #ddd6c8",
  },
});

const leftContent = new VBox({
  gap: "0px",
  children: [filesView],
  layout: { ...fill, minWidth: "280px", flex: "1 1 0" },
});

const leftSidebar = new HBox({
  gap: "0px",
  children: [leftIcons, leftContent],
  layout: {
    display: "flex",
    flexDirection: "row",
    flex: "1 1 0",
    minWidth: "40px",
    height: "100%",
    borderRight: "1px solid #ddd6c8",
  },
});

const rightIcons = new VBox({
  gap: "0px",
  children: [...VIEW_ORDER.map((v) => R[v]), btnHideRight],
  layout: {
    display: "flex",
    flexDirection: "column",
    width: "40px",
    minWidth: "40px",
    flex: "0 0 40px",
    background: "#f4f1ea",
    borderLeft: "1px solid #ddd6c8",
  },
});

const rightContent = new VBox({
  gap: "0px",
  children: [],
  layout: { ...fill, minWidth: "240px", flex: "1 1 0" },
});

const rightSidebar = new HBox({
  gap: "0px",
  children: [rightContent, rightIcons],
  layout: {
    display: "flex",
    flexDirection: "row",
    flex: "1 1 0",
    minWidth: "40px",
    height: "100%",
    borderLeft: "1px solid #ddd6c8",
  },
});

const stageRow = new HBox({
  gap: "0px",
  children: [leftSidebar, rightSidebar],
  layout: { ...fill, minHeight: "0" },
});

const root = new VBox({
  gap: "0px",
  children: [stageRow],
  layout: {
    display: "flex",
    flexDirection: "column",
    width: "100%",
    height: "100%",
    minHeight: "100dvh",
  },
});


// ---- v108g: Gallery (replaces Objects) ------------------------------------------------------------
// Registered only when a script is run or load()ed (its result lands in repl.modules) and opts in
// (gallery: true or renderGalleryPreview). Thumbnails are stored per path in localStorage, so the
// Gallery survives reloads without running any script. Opening the Gallery never runs a script.
const GALLERY_KEY = "cutter.gallery";
let galleryEntries = {}; // path -> { thumb, updatedAt }
try {
  const g = JSON.parse(lsGet(GALLERY_KEY) || "{}");
  if (g && typeof g === "object") galleryEntries = g;
} catch {
  galleryEntries = {};
}
function saveGallery() {
  const paths = Object.keys(galleryEntries);
  for (let drop = 0; drop <= paths.length; drop++) {
    try {
      localStorage.setItem(GALLERY_KEY, JSON.stringify(galleryEntries));
      return;
    } catch {
      // quota: drop the oldest thumbnail (keep the entry), then give up quietly
      const withThumb = paths.filter((p) => galleryEntries[p] && galleryEntries[p].thumb).sort((a, b) => (galleryEntries[a].updatedAt || 0) - (galleryEntries[b].updatedAt || 0));
      if (!withThumb.length) return;
      galleryEntries[withThumb[0]].thumb = null;
    }
  }
}
function publishGallery() {
  const before = Object.keys(galleryEntries).length;
  galleryEntries = pruneGallery(galleryEntries, pathExists, isTrashPath);
  if (Object.keys(galleryEntries).length !== before) saveGallery();
  let cwd = gallery.get("cwd") || "";
  const paths = Object.keys(galleryEntries);
  if (cwd && !paths.some((p) => p.startsWith(cwd + "/"))) cwd = "";
  gallery.set("cwd", cwd);
  gallery.set("items", paths.map((p) => ({ path: p, thumb: galleryEntries[p].thumb || null })));
  gallery.save_changes();
}

/** v108h: last 3D source block so switching the toolbar LOD selector re-renders immediately */
let last3d = null;
let shownGcode = null; // v108p: name of an uploaded .gcode shown in the 3D view (the active script is then inactive)
// v118e: remember which mesh builder made a view and the script block behind it (browser only)
function tagPlayMesh(mesh, kind, block = null, printer = null) {
  if (mesh) Object.defineProperty(mesh, "playPath", { value: { kind, block, printer }, configurable: true });
  return mesh;
}
function scriptPreviewMesh(block, printer, lod = "full") {
  return tagPlayMesh(meshForLod(block, printer, lod), lod === "full" ? "tube" : "script", block, printer);
}
function show3dBlock(block, opts, lodArg) {
  const b = asBlock(block);
  setShownGcode(null); // v108p: a script's 3D view again
  const lod = normalizeLod(lodArg ?? (opts && typeof opts === "object" ? opts.lod : undefined) ?? preview3d.get("lod"));
  last3d = { block: b, printer: opts };
  const mesh = scriptPreviewMesh(b, opts, lod);
  preview3d.setMesh(mesh);
  return mesh;
}
// v108h: wrap repl.ui() in the app so ui.show3D respects the active LOD without touching ESP32 firmware
const baseReplUi = repl.ui.bind(repl);
repl.ui = () => {
  const ui = baseReplUi();
  return {
    ...ui,
    show3D(b, opts, lodArg) {
      return show3dBlock(b, opts, lodArg);
    },
    async showGcode(source, printer) {
      last3d = null;
      const mesh = tagPlayMesh(await ui.showGcode(source, printer), "gcode");
      let text = "";
      try {
        text = typeof source === "string" ? source : source && typeof source.text === "function" ? await source.text() : "";
      } catch {
        text = "";
      }
      setShownGcode((source && source.name) || "uploaded .gcode", text); // v108p / v109
      return mesh;
    },
  };
};

/** small 3D thumbnail: an offscreen PathView (own WebGL context), default south view, returns a PNG data URL */
function meshThumb(mesh) {
  const ok = !!(mesh && ((mesh.indices && mesh.indices.length) || (mesh.kind === "lines" && mesh.count > 0) || (mesh.lines && mesh.lineCount > 0)));
  if (!ok) return null;
  const c = document.createElement("canvas");
  c.style.cssText = "position:fixed;left:-10000px;top:0;width:180px;height:135px;pointer-events:none;";
  document.body.appendChild(c);
  let view = null;
  try {
    view = new PathView(c);
    if (!view.gl) return null;
    view.setMesh(mesh);
    view.draw();
    return c.toDataURL("image/png"); // same task as draw(): the buffer is still there without preserveDrawingBuffer
  } catch {
    return null;
  } finally {
    try {
      const gl = view && view.gl;
      if (view && view.destroy) view.destroy();
      const lose = gl && gl.getExtension("WEBGL_lose_context");
      if (lose) lose.loseContext();
    } catch {
      /* ignore */
    }
    c.remove();
  }
}

// v108o/v108p: Gallery thumbnails carry their name as ISO 3098 strokes (line width h / 10) with a halo:
// 2D thumbnails bottom-left (object nudged up), 3D thumbnails top-left in white; no caption below the card.
const R2D = 180 / Math.PI;
/** strokes of text(label) as [{startPoint, startAngle (deg), turtlePath [[s, deg]]}], split at pen-up moves */
function labelStrokes(label, height) {
  const out = [];
  let x = 0, y = 0, hd = 0, cur = null;
  for (const row of text(label, { height }).arcs()) {
    const s = Number(row[0]) || 0, da = Number(row[1]) || 0, ex = row[2] || {};
    if (ex.width === 0) cur = null;
    else {
      if (!cur) { cur = { startPoint: [x, y], startAngle: hd * R2D, turtlePath: [] }; out.push(cur); }
      cur.turtlePath.push([s, da * R2D]);
    }
    if (Math.abs(da) < 1e-12) { x += s * Math.cos(hd); y += s * Math.sin(hd); }
    else {
      const half = da / 2, chord = (s * Math.sin(half)) / half, mid = hd + half;
      x += chord * Math.cos(mid); y += chord * Math.sin(mid); hd += da;
    }
  }
  return out;
}

/** cap height, left / baseline origin (from the bottom-left corner) and stroke width of a label in a w x h thumbnail */
function labelLayout(label, w, h) {
  const pad = w * 0.035;
  let height = h * 0.11;
  let m = measureText(label, { height });
  const avail = w - 2 * pad;
  if (m.xMax - m.xMin > avail) { height *= avail / (m.xMax - m.xMin); m = measureText(label, { height }); }
  // y = baseline measured up from the bottom edge; yTop = baseline measured down from the top edge
  return { height, x: pad - m.xMin, y: pad + Math.max(0, -m.yMin), yTop: pad + Math.max(height, m.yMax), stroke: Math.max(0.8, height * 0.1) };
}

/** 2D thumbnail (SVG, paths y-up inside a scale(1,-1) group): add the halo + ink label near the bottom-left */
function svgLabel(svg, label) {
  const vb = /viewBox="([^"]+)"/.exec(svg);
  if (!vb || !label) return svg;
  let [vx, vy, vw, vh] = vb[1].split(/\s+/).map(Number);
  // v108p: shift the view down by 9 % of the height (same size): the object moves up, leaving room for the bottom-left label
  const shift = vh * 0.09;
  vy += shift;
  svg = svg.replace(vb[0], 'viewBox="' + [vx, vy, vw, vh].map((v) => +v.toFixed(3)).join(" ") + '"');
  svg = svg.replace(/(<rect [^>]*?)height="([^"]+)"/, (m0, pre, hgt) => pre + 'height="' + (+(+hgt + shift).toFixed(3)) + '"'); // paper covers the new bottom
  const L = labelLayout(label, vw, vh);
  const ox = vx + L.x, oy = -(vy + vh) + L.y; // viewBox y = -world y, so the bottom edge is world y = -(vy + vh)
  let d = "";
  for (const st of labelStrokes(label, L.height)) {
    d += strokeToSvgD({ ...st, startPoint: [st.startPoint[0] + ox, st.startPoint[1] + oy] });
  }
  if (!d) return svg;
  const path = (stroke, w) => '<path d="' + d + '" fill="none" stroke="' + stroke + '" stroke-width="' + w.toFixed(3) + '" stroke-linecap="round" stroke-linejoin="round"/>';
  const add = path("rgba(243, 234, 216, 0.9)", L.stroke * 3.5) + path("#2a241c", L.stroke);
  return svg.replace("</g></svg>", add + "</g></svg>");
}

/** 3D thumbnail (PNG canvas, dark background): draw the dark halo + white label top-left (v108p) */
function canvasLabel(url, label) {
  if (!url || !label) return Promise.resolve(url);
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const c = document.createElement("canvas");
        c.width = img.naturalWidth; c.height = img.naturalHeight;
        const ctx = c.getContext("2d");
        ctx.drawImage(img, 0, 0);
        const w = c.width, h = c.height;
        const L = labelLayout(label, w, h);
        ctx.save();
        ctx.translate(L.x, L.yTop);
        ctx.scale(1, -1);
        ctx.lineCap = "round"; ctx.lineJoin = "round";
        const strokes = labelStrokes(label, L.height);
        for (const [color, lw] of [["rgba(15, 16, 20, 0.85)", L.stroke * 3.5], ["#ffffff", L.stroke]]) {
          ctx.strokeStyle = color; ctx.lineWidth = lw;
          ctx.beginPath();
          for (const st of strokes) {
            let x = st.startPoint[0], y = st.startPoint[1], hd = st.startAngle / R2D;
            ctx.moveTo(x, y);
            for (const [s, dg] of st.turtlePath) {
              const da = dg / R2D;
              if (Math.abs(da) < 1e-9 || Math.abs(s) < 1e-9) ctx.lineTo(x + s * Math.cos(hd), y + s * Math.sin(hd));
              else {
                const R = s / da, cx = x - R * Math.sin(hd), cy = y + R * Math.cos(hd);
                const a0 = R > 0 ? hd - Math.PI / 2 : hd + Math.PI / 2;
                const n = Math.max(1, Math.ceil(Math.abs(da) / Math.PI - 1e-12));
                for (let i = 1; i <= n; i++) ctx.arc(cx, cy, Math.abs(R), a0 + (da * (i - 1)) / n, a0 + (da * i) / n, da < 0);
              }
              if (Math.abs(da) < 1e-12) { x += s * Math.cos(hd); y += s * Math.sin(hd); }
              else {
                const half = da / 2, chord = (s * Math.sin(half)) / half, mid = hd + half;
                x += chord * Math.cos(mid); y += chord * Math.sin(mid); hd += da;
              }
            }
          }
          ctx.stroke();
        }
        ctx.restore();
        resolve(c.toDataURL("image/png"));
      } catch {
        resolve(url);
      }
    };
    img.onerror = () => resolve(url);
    img.src = url;
  });
}

function thumbLabel(path) {
  const p = String(path || "");
  return p.slice(p.lastIndexOf("/") + 1);
}

/** render a registered result's thumbnail offscreen: never touches the visible 2D / 3D views or repl state */
async function galleryThumb(r, path) {
  const label = thumbLabel(path);
  const kind = galleryPreviewKind(r);
  if (!kind) return null;
  const savedUses = repl.uses;
  const savedSize = repl.viewSize;
  const cap = { uses: [], mesh: null };
  const ui = {
    ...repl.ui(),
    show(b, opts = {}) {
      cap.uses.push({ root: b, startPoint: Array.isArray(opts.at) ? opts.at : Array.isArray(opts.startPoint) ? opts.startPoint : [0, 0], startAngle: opts.heading ?? opts.startAngle ?? 0, stroke: opts.stroke || "ink", width: opts.width == null ? null : Number(opts.width), fill: opts.fill || null });
      return cap.uses[cap.uses.length - 1];
    },
    show3D(b, printer, lodArg) {
      // v108h: 3D gallery thumbnails default to fast "surface" LOD
      const lod = lodArg ?? (printer && typeof printer === "object" ? printer.lod : undefined) ?? "surface";
      cap.mesh = meshForLod(asBlock(b), printer, lod);
      return cap.mesh;
    },
    async showGcode(source, printer) {
      cap.mesh = await gcodeToMesh(source, printer);
      return cap.mesh;
    },
    clear() {
      cap.uses = [];
    },
    shown() {
      return cap.uses.map((u) => u.root);
    },
  };
  const p = printerDefaults(r.printer || {});
  try {
    if (kind === "gallery") await r.renderGalleryPreview(ui);
    else if (kind === "2d") await r.render2D(ui);
    else if (typeof r.render3D === "function") await r.render3D(ui, p);
    if (kind === "3d" && !cap.mesh && !cap.uses.length && typeof r.print3D === "function") cap.mesh = meshForLod(asBlock(await r.print3D(p)), p, "surface");
    if (cap.uses.length) {
      const svg = drawingToSvg({ paths: usesToSvgStrokes(cap.uses) }, { size: 180, theme: "light", pad: 6 });
      return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svgLabel(svg, label));
    }
    if (cap.mesh) return canvasLabel(meshThumb(cap.mesh), label);
    return null;
  } catch (err) {
    repl.note("gallery thumbnail: " + (err && err.message ? err.message : String(err)));
    return null;
  } finally {
    repl.uses = savedUses;
    repl.viewSize = savedSize;
  }
}

/** after a run: register / update every loaded result that opts in, drop those re-run without opt-in */
let galleryBusy = Promise.resolve();
function syncGallery() {
  galleryBusy = galleryBusy.then(async () => {
    let changed = false;
    for (const [path, e] of repl.modules) {
      if (!path || !pathExists(path) || isTrashPath(path)) continue;
      if (galleryOptIn(e.value)) {
        const thumb = await galleryThumb(e.value, path);
        galleryEntries[path] = { thumb, updatedAt: Date.now(), hash: e.hash };
        changed = true;
      } else if (galleryEntries[path]) {
        delete galleryEntries[path];
        changed = true;
      }
    }
    for (const path of Object.keys(galleryEntries)) {
      if (!pathExists(path) || isTrashPath(path)) {
        delete galleryEntries[path];
        changed = true;
      }
    }
    if (changed) saveGallery();
    publishGallery();
  }).catch(() => {});
  return galleryBusy;
}

// v108j: seed the Gallery from the built-in read-only Examples, once per Examples version. The Examples run in a
// separate headless REPL (no visible views touched), and only when the stored key differs from the current key of
// the Examples sources. Examples entries that no longer exist or no longer opt in are dropped; user scripts stay.
const GALLERY_SEED_KEY = "cutter.gallerySeed";
let gallerySeedRuns = 0; // for tests
async function seedGalleryExamples() {
  const key = examplesSeedKey(EXAMPLES);
  if (!gallerySeedNeeded(lsGet(GALLERY_SEED_KEY), key)) return false;
  gallerySeedRuns++;
  const seed = new DrawingRepl();
  seed.hasUi = false;
  for (const path of Object.keys(EXAMPLES)) {
    try {
      await seed.run(EXAMPLES[path], { scriptName: path });
    } catch {
      /* a broken example is skipped */
    }
  }
  await galleryBusy;
  for (const path of Object.keys(galleryEntries)) {
    if (path.startsWith("Examples/") && !galleryOptIn((seed.modules.get(path) || {}).value)) delete galleryEntries[path];
  }
  for (const [path, e] of seed.modules) {
    if (!path.startsWith("Examples/") || !galleryOptIn(e.value)) continue;
    galleryEntries[path] = { thumb: await galleryThumb(e.value, path), updatedAt: Date.now(), hash: e.hash };
    publishGallery();
    await new Promise((r) => setTimeout(r, 0)); // let the UI paint between thumbnails
  }
  saveGallery();
  publishGallery();
  lsSet(GALLERY_SEED_KEY, key);
  return true;
}

/** Gallery pick: make it the current script (Editor not forced open), open 3D Preview, render it there */
async function openFromGallery(path) {
  if (!pathExists(path)) {
    publishGallery();
    return;
  }
  if (path !== currentPath()) {
    if (!(await confirmLeaveExample())) return;
    if (EXAMPLES[path] != null) openExample(path, EXAMPLES[path], false);
    else if (isDevicePath(path)) {
      try {
        openExample(path, String(await device.read(path.slice(DEVICE_DIR.length + 1))), false);
      } catch (err) {
        repl.note("err device " + err.message);
        publishLog();
        return;
      }
    } else {
      const idx = scripts.findIndex((s, i) => scriptName(i) === path);
      if (idx < 0) return;
      await openEditor(idx, false);
    }
  }
  updateEditorHead(); // 3D toolbar send / download / simulate follow the new current script
  showView("3d");
  persist();
  clearViews();
  const script = await scriptText(path);
  await scriptResult(script);
  if (!preview3d.get("mesh")) {
    // no render3D: fall back to print3D
    const r = repl.result;
    if (isPrintable(r)) {
      try {
        const p = printerDefaults(r.printer || {});
        show3dBlock(await r.print3D(p), p);
      } catch (err) {
        repl.note("err 3D " + (err && err.message ? err.message : String(err)));
      }
    }
  }
  publishLog();
  if (stage.fit) stage.fit();
}

function publishObjects() {
  publishGallery();
}

function publishLog() {
  log.set("lines", repl.log.slice());
  log.save_changes();
}

function publishStrokes() {
  let strokes = [];
  try {
    const all = repl.flattened();
    strokes = all
      .map((u, i) => ({ u, use: repl.uses[i] }))
      .filter(({ use }) => !use || !use.scriptId || !hiddenScripts.has(use.scriptId))
      .map(({ u, use }) => ({
        startPoint: u.startPoint,
        startAngle: u.startAngle,
        turtlePath: u.turtlePath,
        tagged: u.tagged,
        root: use && use.root,
        stroke: u.stroke,
        width: u.width,
        fill: u.fill,
      }));
  } catch (err) {
    repl.note("err " + (err.message || String(err)));
  }
  stage.set("strokes", strokes);
  stage.save_changes();
}

function refreshFilesList() {
  const nodes = [];
  const seen = new Set();
  // user scripts (Examples/ is built-in and never listed from storage)
  scripts.forEach((s, i) => {
    const name = scriptName(i);
    if (isExamplesPath(name)) return;
    const parts = name.split("/").filter(Boolean);
    let parent = "";
    for (let k = 0; k < parts.length - 1; k++) {
      const id = parts.slice(0, k + 1).join("/");
      if (!seen.has(id)) {
        seen.add(id);
        nodes.push({ id, parent, label: parts[k], kind: "branch" });
      }
      parent = id;
    }
    nodes.push({
      id: "s:" + s.id,
      parent,
      label: parts[parts.length - 1] || name,
      kind: "leaf",
    });
  });
  // read-only Examples/ (v108e: subfolders such as Examples/Icons become branches)
  for (const path of Object.keys(EXAMPLES)) {
    const parts = path.split("/").filter(Boolean);
    let parent = "";
    for (let k = 0; k < parts.length - 1; k++) {
      const id = parts.slice(0, k + 1).join("/");
      if (!seen.has(id)) {
        seen.add(id);
        nodes.push({ id, parent, label: parts[k], kind: "branch" });
      }
      parent = id;
    }
    nodes.push({
      id: "ex:" + path,
      parent,
      label: (parts[parts.length - 1] || path),
      kind: "leaf",
    });
  }
  // read-only Device/ (v93): the board's flash scripts
  for (const n of treeNodes(deviceList, deviceState)) if (!seen.has(n.id)) nodes.push(n);
  fileTree.set("nodes", nodes);
  fileTree.save_changes();
  updateFilesHead();
}

// v108i: Files toolbar adapts to the open folder and selection:
// - Empty trash is shown only when the trash folder is open.
// - Delete is shown only when a deletable user script/folder or Device/ script is selected (never on Examples/).
function canDeleteSelection(sel) {
  if (!sel) return false;
  if (sel.startsWith("ex:")) return false;
  if (sel.startsWith("dev:")) return sel !== "dev:!";
  if (sel.startsWith("s:")) {
    const idx = scripts.findIndex((s) => "s:" + s.id === sel);
    return idx >= 0 && !isTrashPath(scriptName(idx));
  }
  return !isReadOnlyPath(sel) && !isTrashPath(sel);
}

function updateFilesHead() {
  const cwd = fileTree.get("cwd") || "";
  const sel = fileTree.get("selected") || "";
  const kids = [btnNew, btnPaste, btnRename];
  if (canDeleteSelection(sel)) kids.push(btnFilesDelete);
  if (isTrashPath(cwd)) kids.push(btnEmptyTrash);
  kids.push(btnZipDown, btnZipUp);
  if (appDownloadUrl) kids.push(btnAppDownload);
  filesHead.set("children", kids);
  filesHead.save_changes();
}

// v108p: not served by the ESP32 (/app/): on http(s), show "Download app" only if the bundled
// index_drawing_anyui.html is on the host (GitHub Pages after the manual build action; 404 otherwise).
if (!appDownloadUrl && typeof location !== "undefined" && /^https?:$/.test(location.protocol)) {
  fetch(PAGES_APP, { method: "HEAD", cache: "no-store" })
    .then((res) => {
      if (!res.ok) return;
      appDownloadUrl = PAGES_APP;
      updateFilesHead();
    })
    .catch(() => {});
}

function renameScript(idx) {
  const cur = scriptName(idx);
  const next = prompt("Script path", cur);
  if (!next) return;
  const name = next.trim().replace(/^\/+|\/+$/g, "");
  if (!name || name === cur) return;
  if (isReadOnlyPath(name)) {
    repl.note("Examples and Device are read-only");
    publishLog();
    return;
  }
  editors[idx].set("name", name);
  editors[idx].save_changes();
  scripts[idx].name = name;
  persist();
  if (active === idx) showEditor(idx);
  refreshFilesList();
  repl.note("renamed " + cur + " → " + name);
  publishLog();
}

function renameFolder(dir) {
  if (isReadOnlyPath(dir)) {
    repl.note("Examples is read-only");
    publishLog();
    return;
  }
  const next = prompt("Folder path", dir);
  if (!next) return;
  const to = next.trim().replace(/^\/+|\/+$/g, "");
  if (!to || to === dir) return;
  if (isReadOnlyPath(to)) {
    repl.note("Examples is read-only");
    publishLog();
    return;
  }
  scripts.forEach((s, i) => {
    const name = scriptName(i);
    if (name === dir || name.startsWith(dir + "/")) {
      const renamed = to + name.slice(dir.length);
      editors[i].set("name", renamed);
      editors[i].save_changes();
      s.name = renamed;
    }
  });
  const cwd = fileTree.get("cwd") || "";
  if (cwd === dir || cwd.startsWith(dir + "/")) {
    fileTree.set("cwd", to + cwd.slice(dir.length));
  }
  persist();
  refreshFilesList();
  if (scripts[active]) showEditor(active);
  repl.note("folder " + dir + " → " + to);
  publishLog();
}

function clearExampleState() {
  examplePath = null;
  exampleDirty = false;
}

function exampleScriptId(path) {
  return "ex:" + path;
}

function openConfirm(title, message, confirmLabel) {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.35);display:flex;align-items:center;justify-content:center;z-index:50;";
    const card = document.createElement("form");
    card.style.cssText = "background:#f7f3ea;padding:16px;border-radius:8px;min-width:260px;max-width:90vw;display:flex;flex-direction:column;gap:10px;";
    const h = document.createElement("div");
    h.textContent = title || "Confirm";
    h.style.fontWeight = "600";
    const p = document.createElement("div");
    p.textContent = message || "";
    p.style.cssText = "font-size:14px;line-height:1.4;";
    const buttons = document.createElement("div");
    buttons.style.cssText = "display:flex;gap:8px;justify-content:flex-end;";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = "Cancel";
    const ok = document.createElement("button");
    ok.type = "submit";
    ok.textContent = confirmLabel || "OK";
    buttons.append(cancel, ok);
    card.append(h, p, buttons);
    overlay.append(card);
    document.body.append(overlay);
    const close = (value) => {
      overlay.remove();
      resolve(value);
    };
    cancel.onclick = () => close(false);
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) close(false);
    });
    card.onsubmit = (e) => {
      e.preventDefault();
      close(true);
    };
  });
}

function openLeaveExampleDialog() {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.35);display:flex;align-items:center;justify-content:center;z-index:50;";
    const card = document.createElement("div");
    card.style.cssText = "background:#f7f3ea;padding:16px;border-radius:8px;min-width:280px;max-width:90vw;display:flex;flex-direction:column;gap:10px;";
    const h = document.createElement("div");
    h.textContent = "Examples is read-only";
    h.style.fontWeight = "600";
    const p = document.createElement("div");
    p.textContent = "Save a copy of your edits, or discard them? The built-in example itself will not change.";
    p.style.cssText = "font-size:14px;line-height:1.4;";
    const buttons = document.createElement("div");
    buttons.style.cssText = "display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = "Cancel";
    const discard = document.createElement("button");
    discard.type = "button";
    discard.textContent = "Discard";
    const save = document.createElement("button");
    save.type = "button";
    save.textContent = "Save copy";
    buttons.append(cancel, discard, save);
    card.append(h, p, buttons);
    overlay.append(card);
    document.body.append(overlay);
    const close = (value) => {
      overlay.remove();
      resolve(value);
    };
    cancel.onclick = () => close(null);
    discard.onclick = () => close("discard");
    save.onclick = () => close("save");
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) close(null);
    });
  });
}

function saveExampleCopy() {
  if (!examplePath) return false;
  const suggested = examplePath.replace(/^(Examples|Device)\x2f/, "") /* not \// : the bundler's comment stripper cuts the line there */ || "script";
  const next = prompt("Examples is read-only. Save a copy as:", suggested);
  if (!next) return false;
  const name = next.trim().replace(/^\/+|\/+$/g, "");
  if (!name) return false;
  if (isReadOnlyPath(name)) {
    repl.note("Examples and Device are read-only — pick a path outside them");
    publishLog();
    return false;
  }
  const text = exampleEditor.get("value") || "";
  const idx = scripts.findIndex((s, i) => scriptName(i) === name);
  exampleDirty = false;
  if (idx >= 0) {
    editors[idx].set("value", text);
    editors[idx].save_changes();
    scripts[idx].text = text;
    persist();
    openEditor(idx);
    repl.note("saved copy " + name);
    publishLog();
    return true;
  }
  addScript(name, text);
  repl.note("saved copy " + name);
  publishLog();
  return true;
}

async function confirmLeaveExample() {
  if (!examplePath) return true;
  if (!exampleDirty) {
    clearExampleState();
    return true;
  }
  const choice = await openLeaveExampleDialog();
  if (choice === null) return false;
  if (choice === "save") {
    if (!saveExampleCopy()) return false;
    return true;
  }
  clearExampleState();
  return true;
}

function openExample(path, text = EXAMPLES[path], reveal = true) {
  if (typeof text !== "string") return;
  if (shownGcode) setShownGcode(null); // v109
  examplePath = path;
  exampleDirty = false;
  exampleOriginal = text;
  exampleEditor.set("name", path);
  exampleEditor.set("value", text);
  exampleEditor.save_changes();
  scriptContainer.set("children", [exampleEditor]);
  scriptContainer.save_changes();
  scriptNameLabel.set("value", `<span class="panel-label">${path} (${isDevicePath(path) ? "on the device" : "example"})</span>`);
  scriptNameLabel.save_changes();
  updateEditorHead();
  if (reveal) revealEditor(); // v108g: a Gallery pick keeps a closed Editor closed
  applyLayout();
  refreshFilesList();
  repl.note("opened " + path + " (read-only folder — Save copy to keep edits" + (isDevicePath(path) ? ", To device to replace it" : "") + ")");
  publishLog();
}

function updateEditorHead() {
  const kids = [btnRun, btnCopy];
  if (examplePath) kids.push(btnSaveCopy);
  kids.push(btnToDevice);
  const canPrint = printable.has(currentPath());
  if (canPrint) kids.push(btnEdSend, btnEdDownload, btnEdSimulate); // v105
  if (isDevicePath(examplePath)) kids.push(btnDevDelete);
  kids.push(scriptNameLabel);
  editorHead.set("children", kids);
  editorHead.save_changes();
  // v108f: the same three buttons in the 3D Preview toolbar (v108h: + LOD selector)
  const k3 = [preview3dLabel, lodSelect, btn3dSettings, btn3dUpload, btn3dClear];
  if (canPrint) k3.push(btn3dSend, btn3dDownload, btn3dSimulate);
  preview3dHead.set("children", k3);
  preview3dHead.save_changes();
  setExampleReadOnly();
}

// v108f: a built-in Example is genuinely read-only in the editor; an edit attempt offers Save copy.
// Device/ scripts stay editable (they can be saved back with "To device").
function setExampleReadOnly() {
  const ro = isExamplesPath(examplePath);
  if ((exampleEditor.get("readOnly") === true) !== ro) {
    exampleEditor.set("readOnly", ro);
    exampleEditor.save_changes();
  }
}

let copyOfferOpen = false;
async function offerExampleCopy() {
  if (!isExamplesPath(examplePath) || copyOfferOpen) return;
  copyOfferOpen = true;
  try {
    const ok = await openConfirm(
      "Examples is read-only",
      examplePath + " cannot be edited. Save a copy to edit it? The built-in example itself will not change.",
      "Save copy",
    );
    if (ok) saveExampleCopy(); // asks for the name; Cancel there keeps the Example as it is
  } finally {
    copyOfferOpen = false;
  }
}

function showEditor(idx) {
  const ed = editors[idx];
  if (!ed) return;
  clearExampleState();
  active = idx;
  scriptContainer.set("children", [ed]);
  scriptContainer.save_changes();
  scriptNameLabel.set("value", `<span class="panel-label">${scriptName(idx)}</span>`);
  scriptNameLabel.save_changes();
  updateEditorHead();
}

async function openEditor(idx, reveal = true) {
  if (shownGcode) setShownGcode(null); // v109: opening a script leaves the uploaded-G-code view
  if (!(await confirmLeaveExample())) return;
  if (reveal) revealEditor();
  showEditor(idx);
  applyLayout();
  refreshFilesList();
}

/** v101: show the editor; keep it where it is if already placed, else beside Files on the other side. */
function revealEditor() {
  if (leftViews.has("editor")) leftOpen = true;
  else if (rightViews.has("editor")) rightOpen = true;
  else if (leftViews.has("files")) {
    rightViews.add("editor");
    rightOpen = true;
  } else if (rightViews.has("files")) {
    leftViews.add("editor");
    leftOpen = true;
  } else {
    leftViews.add("editor");
    leftOpen = true;
  }
}

function sideSets(side) {
  return side === "left" ? [leftViews, rightViews] : [rightViews, leftViews];
}
function isOpen(side) {
  return side === "left" ? leftOpen : rightOpen;
}
function setOpen(side, v) {
  if (side === "left") leftOpen = v;
  else rightOpen = v;
}
function otherSide(side) {
  return side === "left" ? "right" : "left";
}
/** Open a side; an empty side gets its remembered views or a default that is not on the other side. */
function openSide(side) {
  const [mine, theirs] = sideSets(side);
  if (!mine.size) {
    const d = side === "left" ? "files" : "preview";
    mine.add(theirs.has(d) ? VIEW_ORDER.find((v) => !theirs.has(v)) : d);
  }
  setOpen(side, true);
}
/** v101: close the editor view; if that empties its side, show Files there instead (v105: no Done button; unused) */
async function showFiles() {
  if (!(await confirmLeaveExample())) return;
  for (const side of ["left", "right"]) {
    const [mine] = sideSets(side);
    if (mine.has("editor")) {
      mine.delete("editor");
      if (!mine.size) {
        if (!leftViews.has("files") && !rightViews.has("files")) mine.add("files");
        else if (isOpen(side)) {
          setOpen(side, false);
          if (!isOpen(otherSide(side))) openSide(otherSide(side));
        }
      }
    }
  }
  if (!leftViews.has("files") && !rightViews.has("files")) {
    leftViews.add("files");
    leftOpen = true;
  } else if (leftViews.has("files")) leftOpen = true;
  else rightOpen = true;
  applyLayout();
  refreshFilesList();
}

const VIEW_PANELS = () => ({ files: filesView, editor: editorView, preview: previewPanel, "3d": preview3dPanel, gallery: galleryPanel, log: logPanel, printer: printerPanel, params: paramsPanel });

function applyLayout() {
  // Collapsed side is icons only and must not take a flex share.
  const leftFlex = leftOpen ? "1 1 0" : "0 0 auto";
  const rightFlex = rightOpen ? "1 1 0" : "0 0 auto";
  leftSidebar.set("layout", {
    display: "flex",
    flexDirection: "row",
    flex: leftFlex,
    minWidth: "40px",
    height: "100%",
    borderRight: "1px solid #ddd6c8",
  });
  leftSidebar.save_changes();
  rightSidebar.set("layout", {
    display: "flex",
    flexDirection: "row",
    flex: rightFlex,
    minWidth: "40px",
    height: "100%",
    borderLeft: "1px solid #ddd6c8",
  });
  rightSidebar.save_changes();

  const panels = VIEW_PANELS();
  leftSidebar.set("children", leftOpen ? [leftIcons, leftContent] : [leftIcons]);
  leftSidebar.save_changes();
  if (leftOpen) {
    leftContent.set("children", VIEW_ORDER.filter((v) => leftViews.has(v)).map((v) => panels[v]));
    leftContent.save_changes();
  }
  rightSidebar.set("children", rightOpen ? [rightContent, rightIcons] : [rightIcons]);
  rightSidebar.save_changes();
  if (rightOpen) {
    rightContent.set("children", VIEW_ORDER.filter((v) => rightViews.has(v)).map((v) => panels[v]));
    rightContent.save_changes();
  }
  // v101: primary = visible; "remembered" (outlined) = selected but its side is hidden; plain = off
  for (const [side, btns, views] of [["left", L, leftViews], ["right", R, rightViews]]) {
    const open = isOpen(side);
    for (const v of VIEW_ORDER) {
      const on = views.has(v);
      btns[v].set("button_style", on ? (open ? "primary" : "remembered") : "");
      if (v === "files") btns[v].set("icon", on && open ? RAIL.filesOpen : RAIL.files);
      btns[v].save_changes();
    }
  }
  btnHideLeft.set("icon", leftOpen ? RAIL.hideLeft : RAIL.hideRight);
  btnHideLeft.set("description", leftOpen ? "Hide left" : "Show left");
  btnHideLeft.save_changes();
  btnHideRight.set("icon", rightOpen ? RAIL.hideRight : RAIL.hideLeft);
  btnHideRight.set("description", rightOpen ? "Hide right" : "Show right");
  btnHideRight.save_changes();
  requestAnimationFrame(decorateLayout); // v102: rail contrast, full-screen cue, stacked panels
  schedulePoll(0);
  persist();

  if (stage.fit) requestAnimationFrame(() => stage.fit());
}

async function runOne(idx) {
  const src = editorText(idx);
  const s = scripts[idx];
  if (s) {
    s.ok = false;
    persist();
  }
  try {
    await repl.run(src, { scriptId: s && s.id, scriptName: scriptName(idx) });
    if (s) {
      s.ok = true;
      persist();
    }
    return true;
  } catch {
    return false;
  }
}

/** v107e: a run starts with empty 2D and 3D views: a failed or empty run must not leave an earlier result standing */
// v109: while an uploaded .gcode is shown in 3D, the script is deselected in the file tree and the editor shows
// the start of the uploaded G-code (read-only) under the label "<file> (uploaded G-code)".
const GCODE_VIEW_LINES = 80;
const gcodeEditor = new ScriptWidget({
  id: "script-gcode-view",
  value: "",
  name: "",
  readOnly: true,
  layout: { ...fill, height: "100%" },
});
let gcodeTreeSel = null; // file tree selection before the upload
function gcodeHead(text) {
  const lines = String(text || "").split(/\r?\n/);
  if (lines.length <= GCODE_VIEW_LINES) return lines.join("\n");
  return lines.slice(0, GCODE_VIEW_LINES).join("\n") + "\n; ... " + (lines.length - GCODE_VIEW_LINES) + " more lines (read-only view of the uploaded G-code)";
}
function showGcodeEditor(name, text) {
  gcodeEditor.set("value", gcodeHead(text));
  gcodeEditor.set("name", name);
  gcodeEditor.save_changes();
  scriptContainer.set("children", [gcodeEditor]);
  scriptContainer.save_changes();
  if (gcodeTreeSel === null) gcodeTreeSel = fileTree.get("selected") || "";
  fileTree.set("selected", "");
  fileTree.save_changes();
  updateFilesHead();
}
function hideGcodeEditor() {
  if (gcodeTreeSel !== null) {
    fileTree.set("selected", gcodeTreeSel);
    fileTree.save_changes();
    gcodeTreeSel = null;
    updateFilesHead();
  }
  const kids = scriptContainer.get("children") || [];
  if (!kids.includes(gcodeEditor)) return;
  if (examplePath) {
    scriptContainer.set("children", [exampleEditor]);
  } else if (editors[active]) {
    scriptContainer.set("children", [editors[active]]);
  }
  scriptContainer.save_changes();
  setExampleReadOnly();
}
/** v108p: remember / forget an uploaded .gcode in the 3D view; v109: deselect the script and show the G-code start */
function setShownGcode(name, text) {
  if (shownGcode === name && !(name && text != null)) return;
  const was = shownGcode;
  shownGcode = name;
  if (name) showGcodeEditor(name, text);
  else if (was) hideGcodeEditor();
  const path = currentPath();
  const label = name ? name + " (uploaded G-code)" : examplePath ? path + " (" + (isDevicePath(path) ? "on the device" : "example") + ")" : path;
  scriptNameLabel.set("value", '<span class="panel-label">' + label + "</span>");
  scriptNameLabel.save_changes();
}
/** v108p: 3D Play / Print Sim while an uploaded .gcode is shown: play that G-code (the mesh's own lines), not the script */
async function playShownGcode() {
  showView("3d");
  await new Promise((r) => requestAnimationFrame(r));
  const ps = printSim();
  const ok = !!(ps && (await ps.play()));
  repl.note("simulate " + shownGcode + ": uploaded G-code" + (ok ? "" : " (no 3D view)"));
  publishLog();
  return ok;
}

function clearViews() {
  repl.uses = [];
  last3d = null;
  setShownGcode(null);
  preview3d.setMesh(null);
  publishStrokes();
}
async function runScript() {
  persist();
  clearViews();
  if (examplePath) {
    try {
      await repl.run(exampleEditor.get("value") || "", {
        scriptId: exampleScriptId(examplePath),
        scriptName: examplePath,
      });
    } catch {
      /* logged by the REPL */
    }
  } else {
    await runOne(active);
  }
  publishObjects();
  publishLog();
  publishStrokes();
  if (stage.fit) stage.fit();
}

async function addScript(name, text) {
  if (isReadOnlyPath(name)) {
    name = String(name).replace(/^(Examples|Device)\/?/, "") || "script";
  }
  persist();
  const s = newScript(name, text);
  scripts.push(s);
  const ed = new ScriptWidget({
    id: "script-" + s.id,
    value: text,
    name,
    layout: { ...fill, height: "100%" },
  });
  ed.on("msg:custom", (msg) => {
    if (msg && msg.event === "run") runScript();
  });
  editors.push(ed);
  await openEditor(editors.length - 1);
  persist();
}

btnRun.onClick(() => runScript());
btnFit.onClick(() => stage.fit());
btnHelp.onClick(() => {
  repl.note(API_HELP);
  publishLog();
  if (leftViews.has("log")) leftOpen = true;
  else {
    rightViews.add("log");
    rightOpen = true;
  }
  applyLayout();
});
btnLogCopy.onClick(async () => {
  const text = (repl.log || []).join("\n");
  repl.note((await copyText(text)) ? "copied log" : "err clipboard unavailable — select the log text");
  publishLog();
});
btnLogClear.onClick(() => {
  repl.log = [];
  repl.note("log cleared");
  publishLog();
});
btnCopy.onClick(async () => {
  persist();
  const text = examplePath ? exampleEditor.get("value") || "" : editorText(active);
  repl.note((await copyText(text)) ? "copied script" : "err clipboard unavailable — select the script");
  publishLog();
});

function closeScript() {
  const idx = active;
  const id = scripts[idx] && scripts[idx].id;
  if (editors.length <= 1) {
    editors[0].set("name", "Script");
    editors[0].set("value", "");
    editors[0].save_changes();
    scripts[0].name = "Script";
    scripts[0].text = "";
    if (id) {
      repl.uses = repl.uses.filter((u) => u.scriptId !== id);
      hiddenScripts.delete(id);
    }
    showFiles();
    persist();
    publishStrokes();
    if (stage.fit) stage.fit();
    repl.note("last script cleared — store kept");
    publishLog();
    return;
  }
  scripts.splice(idx, 1);
  editors.splice(idx, 1);
  if (id) {
    repl.uses = repl.uses.filter((u) => u.scriptId !== id);
    hiddenScripts.delete(id);
  }
  active = Math.max(0, Math.min(idx, editors.length - 1));
  showFiles();
  persist();
  publishStrokes();
  if (stage.fit) stage.fit();
  repl.note("closed script — store kept");
  publishLog();
}

function openNamed(name, text) {
  const idx = scripts.findIndex((s) => s.name === name);
  if (idx >= 0) {
    editors[idx].set("name", name);
    editors[idx].set("value", text);
    editors[idx].save_changes();
    scripts[idx].name = name;
    scripts[idx].text = text;
    openEditor(idx);
    return;
  }
  addScript(name, text);
}

async function downloadScripts() {
  persist();
  const files = scripts.map((s, i) => ({
    name: scriptName(i).replace(/\\/g, "/") + ".js",
    content: editorText(i),
  }));
  try {
    const blob = await Zip.compress(files);
    const file = new File([blob], "scripts.zip", { type: "application/zip" });
    // Title/text on the share sheet is saved by Files as an extra .txt ("scripts").
    if (navigator.share && navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file] });
      repl.note("shared " + files.length + " scripts");
    } else {
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "scripts.zip";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      repl.note("downloaded " + files.length + " scripts");
    }
  } catch (err) {
    repl.note("err zip " + (err.message || String(err)));
  }
  publishLog();
}

function isZipJunk(name) {
  const p = String(name || "").replace(/\\/g, "/");
  if (p.startsWith("__MACOSX/") || p.includes("/__MACOSX/")) return true;
  const base = p.slice(p.lastIndexOf("/") + 1);
  return base === ".DS_Store" || base.startsWith("._");
}

function commonZipRoot(names) {
  if (!names.length) return "";
  const first = names[0].split("/");
  if (first.length < 2) return "";
  const root = first[0] + "/";
  return names.every((n) => n.startsWith(root)) ? root : "";
}

function uploadScripts() {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".zip,application/zip";
  input.onchange = async () => {
    const file = input.files && input.files[0];
    if (!file) return;
    try {
      const entries = await Zip.decompress(file);
      const decoder = new TextDecoder();
      const usable = [];
      for (const entry of entries) {
        const raw = String(entry.name || "").replace(/\\/g, "/");
        if (!raw || raw.endsWith("/") || isZipJunk(raw)) continue;
        if (raw.includes("\0")) continue;
        const text = decoder.decode(entry.content);
        if (text.includes("\0")) continue;
        usable.push({ name: raw.replace(/^\/+/, ""), text });
      }
      const root = commonZipRoot(usable.map((e) => e.name));
      let n = 0;
      for (const entry of usable) {
        let path = root ? entry.name.slice(root.length) : entry.name;
        path = path.replace(/\.js$/i, "").replace(/^\/+|\/+$/g, "");
        if (!path) continue;
        if (isReadOnlyPath(path)) path = path.replace(/^(Examples|Device)\/?/, "") || "script";
        const idx = scripts.findIndex((s, i) => scriptName(i) === path);
        if (idx >= 0) {
          editors[idx].set("value", entry.text);
          editors[idx].save_changes();
          scripts[idx].text = entry.text;
        } else {
          const s = newScript(path, entry.text);
          scripts.push(s);
          const ed = new ScriptWidget({
            id: "script-" + s.id,
            value: entry.text,
            name: path,
            layout: { ...fill, height: "100%" },
          });
          ed.on("msg:custom", (msg) => {
            if (msg && msg.event === "run") runScript();
          });
          editors.push(ed);
        }
        n++;
      }
      persist();
      refreshFilesList();
      repl.note("uploaded " + n + " scripts" + (root ? " from " + root : ""));
    } catch (err) {
      repl.note("err zip " + (err.message || String(err)));
    }
    publishLog();
  };
  input.click();
}
btnNew.onClick(async () => {
  const cwd = fileTree.get("cwd") || "";
  if (isReadOnlyPath(cwd)) {
    repl.note("Examples and Device are read-only");
    publishLog();
    return;
  }
  if (!(await confirmLeaveExample())) return;
  const base = "Script " + (scripts.length + 1);
  addScript(cwd ? cwd + "/" + base : base, "");
});
btnPaste.onClick(async () => {
  const cwd = fileTree.get("cwd") || "";
  if (isReadOnlyPath(cwd)) {
    repl.note("Examples and Device are read-only");
    publishLog();
    return;
  }
  if (!(await confirmLeaveExample())) return;
  const text = await pasteText(globalThis, "Paste script");
  if (text === null || text === undefined) return;
  if (!text.trim()) {
    repl.note("nothing to paste");
    publishLog();
    return;
  }
  const base = "Pasted " + (scripts.length + 1);
  addScript(cwd ? cwd + "/" + base : base, text);
  repl.note("pasted script (" + text.length + " chars)");
  publishLog();
});
btnAppDownload.onClick(async () => {
  // Content-Disposition: attachment, so the page stays open and iOS offers to save cutter-drawing.html
  let href = appDownloadUrl, blobUrl = null;
  if (appDownloadUrl === PAGES_APP) {
    // v108p: GitHub Pages sends no attachment header; download a fresh copy as a Blob so iOS saves it instead of opening it
    try {
      const res = await fetch(PAGES_APP, { cache: "no-store" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      blobUrl = URL.createObjectURL(new Blob([await res.blob()], { type: "text/html" }));
      href = blobUrl;
    } catch (err) {
      repl.note("download app failed: " + (err && err.message ? err.message : String(err)));
      publishLog();
      return;
    }
  }
  const a = document.createElement("a");
  a.href = href;
  a.download = "cutter-drawing.html";
  document.body.append(a);
  a.click();
  a.remove();
  if (blobUrl) setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
  repl.note("downloading app " + appDownloadUrl);
  publishLog();
});
btnZipDown.onClick(() => downloadScripts());
btnZipUp.onClick(() => uploadScripts());

btnClearCanvas.onClick(() => {
  repl.uses = [];
  repl.note("canvas cleared");
  publishStrokes();
  publishLog();
  if (stage.fit) stage.fit();
});
btnRename.onClick(() => {
  if (examplePath) {
    repl.note("Examples is read-only — use Save copy");
    publishLog();
    return;
  }
  const sel = fileTree.get("selected") || "";
  const cwd = fileTree.get("cwd") || "";
  if (sel.startsWith("ex:") || sel.startsWith("dev:") || isReadOnlyPath(sel) || isReadOnlyPath(cwd)) {
    repl.note("Examples and Device are read-only");
    publishLog();
    return;
  }
  if (sel.startsWith("s:")) {
    const idx = scripts.findIndex((s) => "s:" + s.id === sel);
    if (idx >= 0) renameScript(idx);
    return;
  }
  if (sel) renameFolder(sel);
  else if (cwd) renameFolder(cwd);
});

function bindScriptEditor(ed) {
  ed.on("msg:custom", (msg) => {
    if (msg && msg.event === "run") runScript();
  });
}

async function emptyTrash() {
  const idxs = [];
  scripts.forEach((s, i) => {
    if (isTrashPath(scriptName(i)) || isTrashPath(s.name)) idxs.push(i);
  });
  if (!idxs.length) {
    repl.note("trash is empty");
    publishLog();
    return;
  }
  const ok = await openConfirm(
    "Empty trash",
    "Permanently delete " + idxs.length + " script" + (idxs.length === 1 ? "" : "s") + " in trash? This cannot be undone.",
    "Empty trash",
  );
  if (!ok) return;
  const remove = new Set(idxs);
  const wasInTrash = examplePath ? false : isTrashPath(scriptName(active));
  for (let i = scripts.length - 1; i >= 0; i--) {
    if (!remove.has(i)) continue;
    const id = scripts[i].id;
    scripts.splice(i, 1);
    editors.splice(i, 1);
    if (id) {
      repl.uses = repl.uses.filter((u) => u.scriptId !== id);
      hiddenScripts.delete(id);
    }
    if (active === i) active = -1;
    else if (active > i) active -= 1;
  }
  if (!scripts.length) {
    const s = newScript("Script", "");
    scripts.push(s);
    const ed = new ScriptWidget({
      id: "script-" + s.id,
      value: "",
      name: "Script",
      layout: { ...fill, height: "100%" },
    });
    bindScriptEditor(ed);
    ed.on("change:value", () => {
      if (s.ok) {
        s.ok = false;
        persist();
      }
    });
    editors.push(ed);
    active = 0;
  }
  if (active < 0 || active >= scripts.length || wasInTrash) {
    active = Math.max(0, Math.min(active, scripts.length - 1));
    applyLayout();
  } else {
    showEditor(active);
  }
  persist();
  refreshFilesList();
  publishStrokes();
  publishLog();
  if (stage.fit) stage.fit();
  repl.note("emptied trash (" + idxs.length + " deleted)");
  publishLog();
}

btnEmptyTrash.onClick(() => emptyTrash());
btnFilesDelete.onClick(async () => {
  const sel = fileTree.get("selected") || "";
  if (!canDeleteSelection(sel)) return;
  if (sel.startsWith("dev:")) {
    const name = sel.slice(4);
    if (!(await openConfirm("Delete from device", "Delete " + name + ".js from the board's flash?", "Delete"))) return;
    try {
      await device.remove(name);
      repl.note("device: deleted " + name);
      if (examplePath === DEVICE_DIR + "/" + name) {
        clearExampleState();
        showFiles();
      }
    } catch (err) {
      repl.note("err device " + err.message);
    }
    fileTree.set("selected", "");
    fileTree.save_changes();
    await refreshDevice();
    publishLog();
    return;
  }
  const taken = new Set(scripts.map((s, i) => scriptName(i)));
  const trashDest = (path) => {
    const base = "trash/" + path;
    if (!taken.has(base)) { taken.add(base); return base; }
    for (let k = 2; ; k++) {
      const cand = base + "-" + k;
      if (!taken.has(cand)) { taken.add(cand); return cand; }
    }
  };
  if (sel.startsWith("s:")) {
    const idx = scripts.findIndex((s) => "s:" + s.id === sel);
    if (idx < 0) return;
    const cur = scriptName(idx);
    const dest = trashDest(cur);
    editors[idx].set("name", dest);
    editors[idx].save_changes();
    scripts[idx].name = dest;
    fileTree.set("selected", "");
    fileTree.save_changes();
    persist();
    if (!examplePath && active === idx) showEditor(idx);
    refreshFilesList();
    publishGallery();
    repl.note("moved " + cur + " → " + dest);
    publishLog();
    return;
  }
  // User folder: move all scripts inside it to trash/
  let moved = 0;
  scripts.forEach((s, i) => {
    const cur = scriptName(i);
    if (cur === sel || cur.startsWith(sel + "/")) {
      const dest = trashDest(cur);
      editors[i].set("name", dest);
      editors[i].save_changes();
      s.name = dest;
      moved++;
    }
  });
  if (moved) {
    fileTree.set("selected", "");
    fileTree.save_changes();
    persist();
    if (!examplePath && scripts[active]) showEditor(active);
    refreshFilesList();
    publishGallery();
    repl.note("moved folder " + sel + " (" + moved + " script" + (moved === 1 ? "" : "s") + ") to trash");
    publishLog();
  }
});
btnSaveCopy.onClick(() => {
  if (!saveExampleCopy()) return;
});

fileTree.on("msg:custom", (msg) => {
  if (!msg) return;
  if (msg.event === "select") {
    if (shownGcode) {
      gcodeTreeSel = null; // v109: the user's own selection wins
      setShownGcode(null); // v109: selecting in the file tree leaves the uploaded-G-code view
    }
    fileTree.set("selected", msg.id);
    fileTree.save_changes();
    updateFilesHead();
  }
  if (msg.event === "navigate") {
    fileTree.set("cwd", msg.id || "");
    fileTree.set("selected", "");
    fileTree.save_changes();
    updateFilesHead();
  }
  if (msg.event === "activate" && String(msg.id).startsWith("s:")) {
    const idx = scripts.findIndex((s) => "s:" + s.id === msg.id);
    if (idx >= 0) openEditor(idx);
  }
  if (msg.event === "activate" && String(msg.id).startsWith("dev:")) {
    const name = String(msg.id).slice(4);
    if (name === "!") {
      refreshDevice(true);
      return;
    }
    confirmLeaveExample().then(async (ok) => {
      if (!ok) return;
      try {
        const text = await device.read(name);
        openExample(DEVICE_DIR + "/" + name, String(text));
      } catch (err) {
        repl.note("err device " + err.message);
        publishLog();
      }
    });
  }
  if (msg.event === "activate" && String(msg.id).startsWith("ex:")) {
    const path = String(msg.id).slice(3);
    if (!EXAMPLES[path]) return;
    confirmLeaveExample().then((ok) => {
      if (ok) openExample(path);
    });
  }
  if (msg.event === "toggle") {
    const open = new Set(fileTree.get("open") || []);
    if (msg.open) open.add(msg.id);
    else open.delete(msg.id);
    fileTree.set("open", [...open]);
    fileTree.save_changes();
  }
});

// v102: visual polish (classes styled in drawing_anyui.css).
// Rail buttons: rail-active (visible) / rail-remembered (selected on a hidden side) / rail-off.
// The open rail gets rail-fullscreen while the other side is closed.
// Pane content boxes get pane-stack; their panel elements get view-panel (+ view-stacked below the first,
// view-printer, view-alone). Stacked panels share the height evenly (CSS).
const RAIL_LABELS = ["Files", "Editor", "Preview", "3D", "Gallery", "Params", "Log", "Printer"];
const railLabel = (b) => b.getAttribute("aria-label") || b.textContent.trim();
function decorateLayout() {
  const buttons = [...document.querySelectorAll("button.anyui-btn")];
  // v104: \s, not a literal space: the ESP32 bundle's minifier (es6_iife_drawing_anyui.py) squeezed the space out of
  // the regex, nothing matched and the /app/ build never got the v102 rail / panel classes
  const hides = buttons.filter((b) => /^(Hide|Show)\s(left|right)$/.test(railLabel(b) || ""));
  for (const h of hides) {
    const col = h.closest(".anyui-box"); // .anyui-box of the rail icon column (buttons sit in widget wrappers)
    const side = /left$/.test(railLabel(h)) ? "left" : "right";
    col.classList.add("rail-icons");
    const open = isOpen(side);
    const full = open && !isOpen(otherSide(side));
    col.classList.toggle("rail-fullscreen", full);
    h.classList.add("rail-toggle");
    h.classList.toggle("rail-full-toggle", full);
    h.title = full ? "Full screen: click to restore the other side" : open ? "Hide " + side : "Show " + side;
    const views = side === "left" ? leftViews : rightViews;
    const railBtns = [...col.querySelectorAll("button.anyui-btn")].filter((b) => RAIL_LABELS.includes(railLabel(b)));
    railBtns.forEach((b, i) => {
      const v = VIEW_ORDER[i];
      const on = views.has(v);
      b.classList.add("rail-btn");
      b.classList.toggle("rail-active", on && open);
      b.classList.toggle("rail-remembered", on && !open);
      b.classList.toggle("rail-off", !on);
    });
    // sidebar inner box: [icons el, content el] (left) or [content el, icons el] (right)
    const sideBox = col.parentElement && col.parentElement.parentElement;
    if (!sideBox) continue;
    for (const kid of sideBox.children) {
      if (kid === col.parentElement) continue;
      const stack = kid.querySelector(":scope > .anyui-box");
      if (!stack) continue;
      stack.classList.add("pane-stack");
      const panels = [...stack.children];
      panels.forEach((p, i) => {
        p.classList.add("view-panel");
        p.classList.toggle("view-stacked", i > 0);
        p.classList.toggle("view-alone", panels.length === 1);
        p.classList.toggle("view-printer", !!p.querySelector(".printer-view") || [...p.querySelectorAll(".panel-label")].some((l) => l.textContent.trim() === "Printer"));
        const inner = p.querySelector(":scope > .anyui-box") || p;
        if (inner.firstElementChild) inner.firstElementChild.classList.add("panel-head");
      });
    }
  }
}

// v101: symmetric rails
function toggleView(side, view) {
  const [mine, theirs] = sideSets(side);
  if (!isOpen(side)) {
    // open the closed side; show the clicked view (kept with its remembered views)
    theirs.delete(view);
    mine.add(view);
    setOpen(side, true);
  } else if (mine.has(view)) {
    mine.delete(view);
    if (!mine.size) {
      setOpen(side, false);
      if (!isOpen(otherSide(side))) openSide(otherSide(side));
    }
  } else {
    theirs.delete(view);
    mine.add(view);
  }
  applyLayout();
}
function toggleSide(side) {
  if (isOpen(side)) {
    setOpen(side, false);
    if (!isOpen(otherSide(side))) openSide(otherSide(side)); // never collapse both
  } else {
    openSide(side);
  }
  applyLayout();
}
for (const v of VIEW_ORDER) {
  L[v].onClick(() => toggleView("left", v));
  R[v].onClick(() => toggleView("right", v));
}
btnHideLeft.onClick(() => toggleSide("left"));
btnHideRight.onClick(() => toggleSide("right"));

btn3dSettings.onClick(async () => {
  const current = preview3d.get("shader") || "phong";
  const plate = preview3d.get("showPlate") !== false;
  const asked = await openForm3d({
    shader: current,
    showPlate: plate,
    clipOn: preview3d.get("clipOn") === true,
    clipTop: preview3d.get("clipTop"),
    clipBot: preview3d.get("clipBot"),
    clipDz: preview3d.get("clipDz") || 0.2,
  });
  if (!asked) return;
  const enabling = preview3d.get("clipOn") !== true && asked.clipOn;
  if (asked.clipEdited) clipCustom = true;
  preview3d.setShader(asked.shader);
  preview3d.setShowPlate(asked.showPlate);
  preview3d.setClipSettings(clipCustom
    ? { on: asked.clipOn, top: asked.clipTop, bot: asked.clipBot, dz: asked.clipDz }
    : { on: asked.clipOn, ...defaultClip(enabling ? "full" : preview3d.get("lod")) });
  if (enabling && preview3d.get("lod") !== "full") {
    lodSelect.set("index", LOD_MODES.indexOf("full"));
    lodSelect.save_changes();
  }
  persist();
});

function openForm3d(current) {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.35);display:flex;align-items:center;justify-content:center;z-index:50;";
    const card = document.createElement("form");
    card.style.cssText = "background:#f7f3ea;padding:16px;border-radius:8px;min-width:260px;max-width:90vw;display:flex;flex-direction:column;gap:10px;";
    const h = document.createElement("div");
    h.textContent = "3D settings";
    h.style.fontWeight = "600";
    card.append(h);

    const shaderRow = document.createElement("label");
    shaderRow.style.cssText = "display:flex;justify-content:space-between;gap:12px;align-items:center;font-size:14px;";
    shaderRow.append(document.createTextNode("Shader"));
    const sel = document.createElement("select");
    sel.style.width = "8rem";
    for (const opt of [["phong", "Phong"], ["flat", "Flat"]]) {
      const o = document.createElement("option");
      o.value = opt[0];
      o.textContent = opt[1];
      if (opt[0] === current.shader) o.selected = true;
      sel.append(o);
    }
    shaderRow.append(sel);
    card.append(shaderRow);

    const plateRow = document.createElement("label");
    plateRow.style.cssText = "display:flex;justify-content:space-between;gap:12px;align-items:center;font-size:14px;";
    plateRow.append(document.createTextNode("Show build plate"));
    const chk = document.createElement("input");
    chk.type = "checkbox";
    chk.checked = current.showPlate !== false;
    plateRow.append(chk);
    card.append(plateRow);

    // v102: Z clip on/off, top/bottom inside color + alpha, Δz, presets
    const clipRow = document.createElement("label");
    clipRow.style.cssText = plateRow.style.cssText;
    clipRow.append(document.createTextNode("Z clip"));
    const clipChk = document.createElement("input");
    clipChk.type = "checkbox";
    clipChk.id = "zclip-on";
    clipChk.checked = current.clipOn === true;
    clipRow.append(clipChk);
    card.append(clipRow);

    const hex = (c) => "#" + c.slice(0, 3).map((x) => Math.round(Math.max(0, Math.min(1, x)) * 255).toString(16).padStart(2, "0")).join("");
    const rgb = (h) => [1, 3, 5].map((k) => parseInt(h.slice(k, k + 2), 16) / 255);
    const mkColor = (text, id, c) => {
      const row = document.createElement("label");
      row.style.cssText = plateRow.style.cssText;
      row.append(document.createTextNode(text));
      const box = document.createElement("span");
      box.style.cssText = "display:flex;align-items:center;gap:6px;";
      const col = document.createElement("input");
      col.type = "color";
      col.id = id;
      col.value = hex(c);
      const al = document.createElement("input");
      al.type = "range";
      al.id = id + "-a";
      al.min = "0";
      al.max = "1";
      al.step = "0.05";
      al.value = String(c[3]);
      al.style.width = "6rem";
      al.title = "alpha";
      const out = document.createElement("span");
      out.id = id + "-a-out";
      out.style.cssText = "min-width:2.2rem;font-variant-numeric:tabular-nums;";
      const show = () => { out.textContent = (+al.value).toFixed(2); };
      al.addEventListener("input", show);
      show();
      box.append(col, al, out);
      row.append(box);
      card.append(row);
      return { col, al, show };
    };
    const top = mkColor("Top color / alpha", "zclip-top", current.clipTop || [0.878, 0.478, 0.22, 1]);
    const bot = mkColor("Bottom color / alpha", "zclip-bot", current.clipBot || [0.878, 0.478, 0.22, 1]);

    const dzRow = document.createElement("label");
    dzRow.style.cssText = plateRow.style.cssText;
    dzRow.append(document.createTextNode("Δz (mm)"));
    const dz = document.createElement("input");
    dz.type = "number";
    dz.id = "zclip-dz";
    dz.step = "any"; // 0.05 steps from min 0.01 would make 0.2 / 0.4 invalid
    dz.min = "0.01";
    dz.style.width = "5rem";
    dz.value = String(current.clipDz || 0.2);
    dzRow.append(dz);
    card.append(dzRow);

    const presetRow = document.createElement("div");
    presetRow.style.cssText = "display:flex;gap:6px;flex-wrap:wrap;align-items:center;font-size:13px;";
    presetRow.append(document.createTextNode("Presets:"));
    const PRESETS = [
      ["See through", "#000000", 0, "#000000", 0, null],
      ["Solid", "#e07a38", 1, "#e07a38", 1, null],
      ["Depth", "#ffb857", 1, "#3d1c0d", 1, 0.2],
      ["Hot filament", "#ff3b1f", 1, "#ff3b1f", 0, 0.1], // v106: Δz 0.1 (0.4 hid half the band in the layer below)
    ];
    let clipEdited = false;
    card.addEventListener("input", (e) => {
      if (/^zclip-(top|bot|dz)/.test(e.target.id || "")) clipEdited = true;
    });
    card.addEventListener("change", (e) => {
      if (/^zclip-(top|bot|dz)/.test(e.target.id || "")) clipEdited = true;
    });
    for (const [name, tc, ta, bc, ba, d] of PRESETS) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = name;
      b.dataset.preset = name;
      b.onclick = () => {
        clipEdited = true;
        top.col.value = tc; top.al.value = String(ta); top.show();
        bot.col.value = bc; bot.al.value = String(ba); bot.show();
        if (d != null) dz.value = String(d);
        clipChk.checked = true;
      };
      presetRow.append(b);
    }
    card.append(presetRow);

    const buttons = document.createElement("div");
    buttons.style.cssText = "display:flex;gap:8px;justify-content:flex-end;";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = "Cancel";
    const ok = document.createElement("button");
    ok.type = "submit";
    ok.textContent = "OK";
    buttons.append(cancel, ok);
    card.append(buttons);
    overlay.append(card);
    document.body.append(overlay);
    const close = (value) => {
      overlay.remove();
      resolve(value);
    };
    cancel.onclick = () => close(null);
    card.onsubmit = (e) => {
      e.preventDefault();
      close({
        shader: sel.value,
        showPlate: chk.checked,
        clipOn: clipChk.checked,
        clipTop: [...rgb(top.col.value), +top.al.value],
        clipBot: [...rgb(bot.col.value), +bot.al.value],
        clipDz: +dz.value > 0 ? +dz.value : 0.2,
        clipEdited,
      });
    };
  });
}
btn3dUpload.onClick(() => {
  const input = document.createElement("input");
  input.type = "file";
  // v104: no accept filter: iPadOS Files greys out .gcode (no registered type) and only offers text/plain (.txt)
  input.onchange = async () => {
    const file = input.files && input.files[0];
    if (!file) return;
    try {
      await repl.ui().showGcode(file);
      repl.note("gcode preview " + file.name);
    } catch (err) {
      repl.note("err gcode " + (err && err.message ? err.message : String(err)));
    }
    publishLog();
  };
  input.click();
});
btn3dClear.onClick(() => {
  last3d = null;
  setShownGcode(null);
  preview3d.setMesh(null);
});

lodSelect.on("change:index", () => {
  const idx = lodSelect.get("index") ?? 0;
  const mode = LOD_MODES[idx] || "surface"; // v108k
  if (preview3d.get("lod") === mode) return;
  preview3d.setLod(mode);
  applyDefaultClip();
  persist();
  if (last3d) {
    try {
      preview3d.setMesh(scriptPreviewMesh(last3d.block, last3d.printer, mode));
    } catch (err) {
      repl.note("err 3D " + (err && err.message ? err.message : String(err)));
      publishLog();
    }
  }
});

gallery.on("msg:custom", (msg) => {
  if (!msg) return;
  if (msg.event === "navigate") {
    gallery.set("cwd", msg.id || "");
    gallery.save_changes();
  }
  if (msg.event === "pick" && msg.path) openFromGallery(msg.path);
});

editors.forEach((ed, i) => {
  bindScriptEditor(ed);
  ed.on("change:value", () => {
    const s = scripts[i];
    if (s && s.ok) {
      s.ok = false;
      persist();
    }
  });
});

bindScriptEditor(exampleEditor);
exampleEditor.on("msg:custom", (msg) => {
  if (msg && msg.event === "editAttempt") offerExampleCopy(); // v108f
});
exampleEditor.on("change:value", () => {
  if (!examplePath) return;
  exampleDirty = (exampleEditor.get("value") || "") !== exampleOriginal;
});

function openForm(title, fields) {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.35);display:flex;align-items:center;justify-content:center;z-index:50;";
    const card = document.createElement("form");
    card.style.cssText = "background:#f7f3ea;padding:16px;border-radius:8px;min-width:260px;max-width:90vw;display:flex;flex-direction:column;gap:8px;";
    const h = document.createElement("div");
    h.textContent = title || "Parameters";
    h.style.fontWeight = "600";
    card.append(h);
    const inputs = {};
    for (const f of fields || []) {
      const row = document.createElement("label");
      row.style.cssText = "display:flex;justify-content:space-between;gap:12px;align-items:center;font-size:14px;";
      row.append(document.createTextNode(f.label || f.key));
      const input = document.createElement(f.multiline ? "textarea" : "input"); // v107k
      if (f.multiline) { input.rows = 4; input.placeholder = f.placeholder || ""; input.style.fontFamily = "monospace"; }
      input.value = f.value == null ? "" : String(f.value);
      input.style.width = f.multiline ? "16rem" : "8rem";
      row.append(input);
      card.append(row);
      inputs[f.key] = input;
    }
    const buttons = document.createElement("div");
    buttons.style.cssText = "display:flex;gap:8px;justify-content:flex-end;";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = "Cancel";
    const ok = document.createElement("button");
    ok.type = "submit";
    ok.textContent = "OK";
    buttons.append(cancel, ok);
    card.append(buttons);
    overlay.append(card);
    document.body.append(overlay);
    const close = (value) => {
      overlay.remove();
      resolve(value);
    };
    cancel.onclick = () => close(null);
    card.onsubmit = (e) => {
      e.preventDefault();
      const out = {};
      for (const f of fields || []) {
        const raw = inputs[f.key].value;
        const n = Number(raw);
        out[f.key] = raw !== "" && Number.isFinite(n) ? n : raw;
      }
      close(out);
    };
  });
}

// ---- v93: the esp32-stream board ----
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

async function refreshDevice(noisy = false) {
  if (!deviceBase) {
    deviceList = null;
    deviceState = "set the address: Printer panel";
  } else {
    try {
      const r = await device.list();
      deviceList = r.scripts || [];
      deviceState = "";
      if (noisy) repl.note("device " + deviceBase + ": " + deviceList.length + " scripts (" + Math.round((r.used || 0) / 1024) + " of " + Math.round((r.total || 0) / 1024) + " KB used)");
    } catch (err) {
      deviceList = null;
      deviceState = err.unreachable ? "unreachable — tap to retry" : "error: " + err.message;
      if (noisy) repl.note("err device " + err.message);
    }
  }
  refreshFilesList();
  if (noisy) publishLog();
}

function renderPrinter(err) {
  const head = deviceBase
    ? `<div class="printer-addr">${esc(deviceBase)}${err ? "" : lastStatus ? " · bootId " + esc(lastStatus.bootId || "") : ""}</div>`
    : `<div class="printer-addr">No address set. Tap <b>Address</b> (e.g. 10.0.0.39).</div>`;
  let body = "";
  if (err) body = `<div class="printer-warn">${esc(err)} — retrying every 5 s</div>`;
  if (lastStatus) {
    const rows = statusView(liveStatus())
      .map((r) => `<tr${r.warn ? ' class="printer-warn"' : ""}><th>${esc(r.key)}</th><td>${esc(r.value)}</td></tr>`)
      .join("");
    body += `<table class="printer-table"${err ? ' style="opacity:.5"' : ""}>${rows}</table>`;
  }
  printerView.set("value", `<div class="printer-view">${head}${body}</div>`);
  printerView.save_changes();
}

let pollTimer = null;
let pollBusy = false;
const printerVisible = () => (leftOpen && leftViews.has("printer")) || (rightOpen && rightViews.has("printer"));
/** v107g: the link stays connected while the Mirror sync runs or while the Printer panel is open */
function updateLink() {
  link.setActive(!!deviceBase && (!!sync || printerVisible()));
}
/** v107g: while a job runs the Printer panel shows the link's traits over the last /status */
function liveStatus() {
  if (!lastStatus || !link.get("state")) return lastStatus;
  const t = link.traits();
  const job = { ...(lastStatus.job || {}) };
  if (t.name && t.state !== "idle") job.streaming = { ...(job.streaming || {}), name: t.name };
  return { ...lastStatus, state: t.state, mode: t.mode, lines: t.lines, acks: t.acks, bytes: t.bytes, z: t.z, job,
    memdiag: { ...(lastStatus.memdiag || {}), free: t.free } };
}
function onLinkChange(names) {
  if (!printerVisible() || !lastStatus) return;
  renderPrinter("");
  if (names.includes("state") && link.get("state") !== "running") schedulePoll(0); // job over: one full /status
}
function schedulePoll(ms) {
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = null;
  updateLink();
  if (!printerVisible()) return;
  pollTimer = setTimeout(pollStatus, ms);
}
async function pollStatus() {
  pollTimer = null;
  if (!printerVisible() || pollBusy) return;
  if (!deviceBase) {
    renderPrinter("");
    return;
  }
  if (typeof document !== "undefined" && document.hidden) {
    schedulePoll(2000);
    return;
  }
  const live = liveStatus();
  if (live && live.state === "running") { // v107g: no /status during a job (the link has the progress)
    renderPrinter("");
    schedulePoll(5000);
    return;
  }
  pollBusy = true;
  let next = 5000;
  try {
    lastStatus = await device.status();
    renderPrinter("");
    next = lastStatus.state === "running" ? 5000 : lastStatus.job && lastStatus.job.compiling ? 1000 : 3000;   // v107f: /status is ~3 KB; every 1 s during a job (plus the sync) ran the board out of memory
    if (deviceList === null) refreshDevice();
  } catch (err) {
    renderPrinter(err.message);
  } finally {
    pollBusy = false;
  }
  schedulePoll(next);
}

function setDeviceBase(b) {
  deviceBase = normBase(b);
  lsSet(DEVICE_KEY, deviceBase);
  device = makeDevice({ fetch: (...a) => fetch(...a), base: deviceBase, pageProtocol: location.protocol });
  stopSync();
  link.close();
  link = newLink();
  lastStatus = null;
  deviceList = null;
  refreshDevice(true);
  renderPrinter("");
  schedulePoll(0);
}
btnDevAddr.onClick(() => {
  const next = prompt("Printer (esp32-stream) address, e.g. 10.0.0.39 — empty to forget", deviceBase.replace(/^http:\x2f\x2f/, ""));
  if (next === null) return;
  setDeviceBase(next);
});
btnDevStop.onClick(async () => {
  if (!deviceBase) return;
  if (!(await openConfirm("Stop print", "Stop the stream on " + deviceBase + "? The printer keeps the last commands it received.", "Stop"))) return;
  try {
    lastStatus = await device.stop();
    repl.note("device: stopped");
  } catch (err) {
    repl.note("err device " + err.message);
  }
  renderPrinter("");
  publishLog();
});
btnDevDelete.onClick(async () => {
  const sel = fileTree.get("selected") || "";
  const open = isDevicePath(examplePath) ? examplePath.slice(DEVICE_DIR.length + 1) : "";
  if (!open && (!sel.startsWith("dev:") || sel === "dev:!")) {
    repl.note("open or select a script in Device/ first");
    publishLog();
    return;
  }
  const name = open || sel.slice(4);
  if (!(await openConfirm("Delete from device", "Delete " + name + ".js from the board's flash?", "Delete"))) return;
  try {
    await device.remove(name);
    repl.note("device: deleted " + name);
    if (open) {
      clearExampleState();
      showFiles();
    }
  } catch (err) {
    repl.note("err device " + err.message);
  }
  await refreshDevice();
  publishLog();
});

function currentScript() {
  persist();
  if (examplePath) return { path: examplePath, text: exampleEditor.get("value") || "" };
  return { path: scriptName(active), text: editorText(active) };
}
// ---- v105: Printable registry (scripts whose result has print3D), Download / Simulate G-code -------------------
const PRINTABLE_KEY = "cutter.printableScripts";

// ---- v110a: Params pane (side rail) with trait-synced anyui controls, Copy snippet & Add to Plate ----
// A script result may return {params, build(values), snippet?(values)}: params maps a key to
// {label, value, min, max, step, unit, type: "number" | "int" | "bool"}. Changing a control calls build(values)
// (debounced) and refreshes the 2D / 3D preview and info. Reset sets widget traits directly so sliders,
// numeric inputs, checkboxes, and preview stay strictly in sync.
const btnParamsCopy = new Button({ description: "Copy", disabled: true });
const btnParamsPlate = new Button({ description: "Add to Plate", disabled: true });
const btnParamsReset = new Button({ description: "Reset", disabled: true });
const paramsPathHtml = new Html({ value: "" });
const paramsEmptyHtml = new Html({ value: '<div class="params-empty">No parameters for this script</div>' });
const paramsControlsBox = new VBox({
  gap: "2px",
  children: [paramsEmptyHtml],
  layout: { width: "100%", flex: "1 1 auto", overflowY: "auto", padding: "4px 8px 8px", boxSizing: "border-box" },
});
const paramsPanel = new VBox({
  gap: "0px",
  children: [
    new HBox({
      gap: "6px",
      wrap: true,
      children: [
        new Html({ value: '<span class="panel-label">Params</span>' }),
        btnParamsCopy,
        btnParamsPlate,
        btnParamsReset,
      ],
      layout: { display: "flex", alignItems: "center", width: "100%", flex: "0 0 auto", padding: "4px 6px" },
    }),
    paramsControlsBox,
  ],
  layout: { ...fill },
});

const paramsState = {
  path: null,
  spec: null,
  build: null,
  snippet: null,
  calculator: null,
  values: {},
  widgets: {},
  calcValues: {},
  calcWidgets: {},
  syncing: false,
  timer: 0,
  copyTimer: 0,
  seq: 0,
};
const paramsHas = (r) => !!r && typeof r === "object" && r.params && typeof r.params === "object" && typeof r.build === "function";
const escHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function paramsDefaults() {
  const d = {};
  for (const [k, p] of Object.entries(paramsState.spec || {})) {
    if (p && typeof p === "object") d[k] = p.type === "select" ? p.value : p.type === "bool" ? !!p.value : Number(p.value);
  }
  return d;
}

function isIntParam(p) {
  if (!p || typeof p !== "object") return false;
  if (p.type === "int") return true;
  if (p.type === "bool" || p.type === "float") return false;
  const step = p.step;
  return Number.isInteger(step) && step >= 1 && Number.isInteger(Number(p.value)) &&
    (p.min == null || Number.isInteger(Number(p.min))) &&
    (p.max == null || Number.isInteger(Number(p.max)));
}

function setParamsButtonsDisabled(disabled) {
  for (const b of [btnParamsCopy, btnParamsPlate, btnParamsReset]) {
    b.set("disabled", disabled);
    b.save_changes();
  }
}

function calcDefaults(calc) {
  const d = {};
  if (!calc || !calc.fields || typeof calc.fields !== "object") return d;
  for (const [k, f] of Object.entries(calc.fields)) {
    if (!f || typeof f !== "object") continue;
    if (f.type === "select") {
      const opts = Array.isArray(f.options) ? f.options : [];
      d[k] = f.value != null && opts.includes(f.value) ? f.value : opts[0];
    } else if (f.type === "bool") {
      d[k] = !!f.value;
    } else {
      d[k] = Number(f.value);
    }
  }
  return d;
}

function applyCalculator() {
  const st = paramsState;
  if (!st.spec || !st.calculator || typeof st.calculator.apply !== "function") return;
  const updates = st.calculator.apply({ ...st.calcValues }, { ...st.values });
  if (!updates || typeof updates !== "object") return;
  st.syncing = true;
  try {
    for (const [k, v] of Object.entries(updates)) {
      if (!(k in st.spec)) continue;
      const p = st.spec[k];
      const val = p && p.type === "select" ? v : p && p.type === "bool" ? !!v : Number(v);
      st.values[k] = val;
      const w = st.widgets[k];
      if (w) {
        w.set("value", val);
        w.save_changes();
      }
    }
  } finally {
    st.syncing = false;
  }
  scheduleParamsBuild(0);
}

function makeParamWidget(p, val) {
  const label = p.label || "";
  const at = (n, d) => (Number.isFinite(Number(n)) ? Number(n) : d);
  if (p.type === "select") {
    const opts = Array.isArray(p.options) ? p.options : [];
    const idx = Math.max(0, opts.indexOf(val));
    return new Dropdown({ description: label, options: opts, index: idx, value: opts[idx] });
  }
  if (p.type === "bool") return new Checkbox({ description: label, value: !!val });
  if (isIntParam(p)) {
    return new IntSlider({
      description: label,
      value: Math.round(Number(val)),
      min: at(p.min, 0),
      max: at(p.max, 100),
      step: Math.max(1, Math.round(at(p.step, 1))),
      unit: p.unit || "",
    });
  }
  return new FloatSlider({
    description: label,
    value: Number(val),
    min: at(p.min, 0),
    max: at(p.max, 100),
    step: p.step != null ? at(p.step, 0.01) : 0.01,
    unit: p.unit || "",
  });
}

function renderParams() {
  const st = paramsState;
  st.widgets = {};
  st.calcWidgets = {};
  if (!st.spec) {
    setParamsButtonsDisabled(true);
    paramsControlsBox.set("children", [paramsEmptyHtml]);
    paramsControlsBox.save_changes();
    return;
  }
  setParamsButtonsDisabled(false);
  paramsPathHtml.set("value", '<div class="params-path">' + escHtml(st.path || "") + "</div>");
  paramsPathHtml.save_changes();
  const kids = [paramsPathHtml];
  if (st.calculator && st.calculator.fields && typeof st.calculator.apply === "function") {
    const calcKids = [];
    if (st.calculator.title) {
      calcKids.push(new Html({ value: '<div class="params-calc-title">' + escHtml(st.calculator.title) + "</div>" }));
    }
    for (const [k, f] of Object.entries(st.calculator.fields)) {
      if (!f || typeof f !== "object") continue;
      const w = makeParamWidget({ ...f, label: f.label || k }, st.calcValues[k]);
      w.on("change:value", () => {
        st.calcValues[k] = f.type === "select" ? w.get("value") : f.type === "bool" ? !!w.get("value") : Number(w.get("value"));
      });
      st.calcWidgets[k] = w;
      calcKids.push(w);
    }
    const btnCalc = new Button({ description: "Set parameters", _dom_classes: ["params-calc-btn"] });
    btnCalc.onClick(() => applyCalculator());
    calcKids.push(btnCalc);
    kids.push(new VBox({
      children: calcKids,
      _dom_classes: ["params-calc"],
      layout: { width: "100%", flex: "0 0 auto", padding: "8px", gap: "6px" },
    }));
  }
  for (const [k, p] of Object.entries(st.spec)) {
    if (!p || typeof p !== "object") continue;
    const w = makeParamWidget({ ...p, label: p.label || k }, st.values[k]);
    w.on("change:value", () => {
      if (st.syncing) return;
      st.values[k] = p.type === "select" ? w.get("value") : p.type === "bool" ? !!w.get("value") : Number(w.get("value"));
      scheduleParamsBuild(80);
    });
    st.widgets[k] = w;
    kids.push(w);
  }
  paramsControlsBox.set("children", kids);
  paramsControlsBox.save_changes();
}

function resetParams() {
  const st = paramsState;
  if (!st.spec) return;
  const defs = paramsDefaults();
  st.values = { ...defs };
  st.syncing = true;
  try {
    for (const [k, w] of Object.entries(st.widgets)) {
      if (k in defs) {
        w.set("value", defs[k]);
        w.save_changes();
      }
    }
  } finally {
    st.syncing = false;
  }
  scheduleParamsBuild(0);
}

function currentParamsSnippet() {
  const st = paramsState;
  return makeSnippet(st.values, st.snippet);
}

function paramsChanged(scriptName, result) {
  const st = paramsState;
  const path = scriptName || currentPath();
  if (paramsHas(result)) {
    const calc = result.calculator && typeof result.calculator === "object" && result.calculator.fields && typeof result.calculator.apply === "function"
      ? result.calculator : null;
    if (st.path !== path || !st.spec) {
      st.path = path;
      st.spec = result.params;
      st.calculator = calc;
      st.values = paramsDefaults();
      st.calcValues = calcDefaults(calc);
    }
    st.spec = result.params;
    st.build = result.build;
    st.snippet = typeof result.snippet === "function" ? result.snippet : null;
    st.calculator = calc;
    for (const [k, v] of Object.entries(paramsDefaults())) if (!(k in st.values)) st.values[k] = v;
    for (const [k, v] of Object.entries(calcDefaults(calc))) if (!(k in st.calcValues)) st.calcValues[k] = v;
    renderParams();
    const same = JSON.stringify(st.values) === JSON.stringify(paramsDefaults());
    if (!same) scheduleParamsBuild(0); // re-running the same script keeps the chosen values
  } else if (path === currentPath() || !scriptName) {
    if (st.spec) {
      st.path = null; st.spec = null; st.build = null; st.snippet = null; st.calculator = null;
      st.values = {}; st.widgets = {}; st.calcValues = {}; st.calcWidgets = {};
      renderParams();
    }
  }
}

function scheduleParamsBuild(ms = 80) {
  clearTimeout(paramsState.timer);
  paramsState.timer = setTimeout(applyParams, ms);
}

async function applyParams() {
  const st = paramsState;
  if (!st.build) return;
  const my = ++st.seq;
  try {
    const r = await st.build({ ...st.values });
    if (my !== st.seq) return; // a newer change superseded this build
    if (!r || typeof r !== "object") return;
    repl.result = r;
    repl.uses = [];
    repl._replaceOnShow = true;
    try {
      await repl.consume(r, repl.ui());
    } finally {
      repl._replaceOnShow = false;
    }
    publishStrokes();
    publishLog();
  } catch (err) {
    repl.note("err params: " + (err && err.message ? err.message : String(err)));
    publishLog();
  }
}

btnParamsReset.onClick(() => resetParams());

btnParamsCopy.onClick(async () => {
  if (!paramsState.spec) return;
  const snip = currentParamsSnippet();
  const okCopy = await copyText(snip);
  if (okCopy) {
    clearTimeout(paramsState.copyTimer);
    btnParamsCopy.set("description", "Copied");
    btnParamsCopy.save_changes();
    paramsState.copyTimer = setTimeout(() => {
      btnParamsCopy.set("description", "Copy");
      btnParamsCopy.save_changes();
    }, 1200);
    repl.note("copied parameter snippet");
  } else {
    repl.note("err clipboard unavailable");
  }
  publishLog();
});

function revealEditorPane() {
  if (leftViews.has("editor")) leftOpen = true;
  else if (rightViews.has("editor")) rightOpen = true;
  else {
    leftViews.add("editor");
    leftOpen = true;
  }
  applyLayout();
}

function openAddToPlateDialog() {
  if (!paramsState.spec) return;
  const existing = document.getElementById("plate-dialog-overlay");
  if (existing) existing.remove();

  const snip = currentParamsSnippet();
  const baseName = (paramsState.path || "part").split("/").pop().replace(/[^A-Za-z0-9_-]/g, "") || "part";
  const defaultNewName = baseName + "Plate";

  const overlay = document.createElement("div");
  overlay.id = "plate-dialog-overlay";
  overlay.className = "plate-dialog-overlay";

  const box = document.createElement("div");
  box.className = "plate-dialog";

  const title = document.createElement("div");
  title.className = "plate-dialog-title";
  title.textContent = "Add to Build Plate";

  const targetLabel = document.createElement("label");
  targetLabel.className = "plate-dialog-field";
  targetLabel.innerHTML = "<span>Target script</span>";
  const select = document.createElement("select");
  for (let i = 0; i < scripts.length; i++) {
    const opt = document.createElement("option");
    opt.value = String(i);
    opt.textContent = scriptName(i);
    select.appendChild(opt);
  }
  const newOpt = document.createElement("option");
  newOpt.value = "__new__";
  newOpt.textContent = "New script…";
  select.appendChild(newOpt);
  // Prefer the currently open user plate, then the last plate used by Add to plate.
  const usable = (i) => scripts[i] && !isTrashPath(scriptName(i)) && !isReadOnlyPath(scriptName(i));
  const isPlate = (i) => usable(i) && /^(const|let|var)\s+plate\s*=/m.test(editorText(i));
  let target = -1;
  if (!examplePath && isPlate(active)) target = active;
  if (target < 0) {
    const lastId = lsGet("cutter.addToPlate");
    const i = scripts.findIndex((sc) => sc.id === lastId);
    if (i >= 0 && isPlate(i)) target = i;
  }
  if (target < 0) {
    for (let i = scripts.length - 1; i >= 0; i--) {
      if (isPlate(i) && (editorText(i).startsWith("// Printable plate:") || scriptName(i) === defaultNewName)) {
        target = i;
        break;
      }
    }
  }
  select.value = target >= 0 ? String(target) : "__new__";
  const dialogScripts = [...scripts];
  targetLabel.appendChild(select);

  const nameLabel = document.createElement("label");
  nameLabel.className = "plate-dialog-field";
  nameLabel.innerHTML = "<span>New script name</span>";
  const nameInput = document.createElement("input");
  nameInput.type = "text";
  nameInput.value = defaultNewName;
  nameLabel.appendChild(nameInput);

  const posRow = document.createElement("div");
  posRow.className = "plate-dialog-pos";
  const xLabel = document.createElement("label");
  xLabel.className = "plate-dialog-field";
  xLabel.innerHTML = "<span>X (mm)</span>";
  const xInput = document.createElement("input");
  xInput.type = "number";
  xInput.value = "100";
  xInput.step = "1";
  xLabel.appendChild(xInput);

  const yLabel = document.createElement("label");
  yLabel.className = "plate-dialog-field";
  yLabel.innerHTML = "<span>Y (mm)</span>";
  const yInput = document.createElement("input");
  yInput.type = "number";
  yInput.value = "100";
  yInput.step = "1";
  yLabel.appendChild(yInput);
  posRow.appendChild(xLabel);
  posRow.appendChild(yLabel);

  const toggleNameRow = () => {
    nameLabel.style.display = select.value === "__new__" ? "" : "none";
  };
  select.addEventListener("change", toggleNameRow);
  toggleNameRow();

  const error = document.createElement("div");
  error.className = "plate-dialog-error";
  error.setAttribute("role", "alert");
  error.style.color = "#a12622";
  error.style.display = "none";

  const actions = document.createElement("div");
  actions.className = "plate-dialog-actions";
  const btnCancel = document.createElement("button");
  btnCancel.type = "button";
  btnCancel.textContent = "Cancel";
  const btnInsert = document.createElement("button");
  btnInsert.type = "button";
  btnInsert.className = "plate-dialog-primary";
  btnInsert.textContent = "Insert";
  actions.appendChild(btnCancel);
  actions.appendChild(btnInsert);

  box.appendChild(title);
  box.appendChild(targetLabel);
  box.appendChild(nameLabel);
  box.appendChild(posRow);
  box.appendChild(actions);
  overlay.appendChild(box);
  document.body.appendChild(overlay);

  const close = () => overlay.remove();
  btnCancel.addEventListener("click", close);
  overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });

  box.insertBefore(error, actions);
  const fail = (message) => {
    error.textContent = message;
    error.style.display = "";
    btnInsert.disabled = false;
  };

  btnInsert.addEventListener("click", async () => {
    if (btnInsert.disabled) return;
    btnInsert.disabled = true;
    error.style.display = "none";
    const x = Number.isFinite(Number(xInput.value)) ? Number(xInput.value) : 100;
    const y = Number.isFinite(Number(yInput.value)) ? Number(yInput.value) : 100;
    try {
      let idx = -1;
      if (select.value === "__new__") {
        const newName = (nameInput.value || defaultNewName).trim() || defaultNewName;
        const same = scripts.findIndex((sc, i) => !isTrashPath(scriptName(i)) && scriptName(i) === newName);
        if (same < 0) {
          if (isTrashPath(newName) || isReadOnlyPath(newName)) {
            fail("Choose a different name for the new plate.");
            return;
          }
          const code = buildNewPlateScript(snip, { name: newName, x, y });
          close();
          await addScript(newName, code);
          const added = scripts[scripts.length - 1];
          if (added) lsSet("cutter.addToPlate", added.id);
          revealEditorPane();
          await runScript();
          return;
        }
        if (!/^(const|let|var)\s+plate\s*=/m.test(editorText(same))) {
          fail('A file named "' + newName + '" already exists and is not a plate. Choose another name.');
          return;
        }
        idx = same; // Keep the existing file and append to its plate.
      } else {
        const selected = dialogScripts[parseInt(select.value, 10)];
        idx = scripts.indexOf(selected);
        if (idx < 0 || isTrashPath(scriptName(idx)) || isReadOnlyPath(scriptName(idx))) {
          fail("The selected plate is no longer available.");
          return;
        }
      }

      const targetScript = scripts[idx];
      const src = editorText(idx);
      const nextCode = await appendToPlateScript(src, snip, { x, y, source: repl.source }, DrawingRepl);
      idx = scripts.indexOf(targetScript);
      if (idx < 0 || editorText(idx) !== src) {
        fail("The plate changed while adding the part. Try again.");
        return;
      }
      editors[idx].set("value", nextCode);
      editors[idx].save_changes();
      scripts[idx].text = nextCode;
      lsSet("cutter.addToPlate", targetScript.id);
      close();
      await openEditor(idx);
      persist();
      revealEditorPane();
      await runScript(); // v117: update the 3D preview of the plate just inserted into
      repl.note("inserted snippet into " + scriptName(idx));
      publishLog();
    } catch (e) {
      if (document.body.contains(overlay)) fail(e && e.message ? e.message : String(e));
      else {
        repl.note("err Add to plate: " + (e && e.message ? e.message : String(e)));
        publishLog();
      }
    }
  });
}

btnParamsPlate.onClick(() => openAddToPlateDialog());
renderParams();

const PRINT_PICK_KEY = "cutter.printPick";
const PRINTABLE_RE = /\bprint3D\s*[:(]/;
function currentPath() {
  return examplePath || (scripts[active] ? scriptName(active) : "");
}
function pathExists(path) {
  return EXAMPLES[path] != null || isDevicePath(path) || scripts.some((s, i) => scriptName(i) === path);
}
function savePrintable() {
  lsSet(PRINTABLE_KEY, JSON.stringify([...printable]));
}
function loadPrintable() {
  let list = [];
  try { list = JSON.parse(lsGet(PRINTABLE_KEY) || "[]"); } catch { list = []; }
  for (const p of Array.isArray(list) ? list : []) if (typeof p === "string" && pathExists(p)) printable.add(p);
  for (const [p, text] of Object.entries(EXAMPLES)) if (PRINTABLE_RE.test(text)) printable.add(p); // built-in printable examples
  savePrintable();
}
function notePrintable(path, result) {
  if (!path) return;
  const was = printable.has(path);
  if (isPrintable(result)) printable.add(path);
  else printable.delete(path);
  if (was === printable.has(path)) return;
  savePrintable();
  if (path === currentPath()) updateEditorHead();
}
/** text of a script by path: the Editor's live text if it is open there, else the stored / built-in / device copy */
async function scriptText(path) {
  if (!path || path === currentPath()) return currentScript();
  persist();
  const idx = scripts.findIndex((s, i) => scriptName(i) === path);
  if (idx >= 0) return { path, text: editorText(idx) };
  if (EXAMPLES[path] != null) return { path, text: EXAMPLES[path] };
  if (isDevicePath(path)) return { path, text: String(await device.read(path.slice(DEVICE_DIR.length + 1))) };
  throw new Error("no script " + path);
}
/** run a script in the app (as Run does) and return its result object (null: error / not a script result) */
async function scriptResult({ path, text }) {
  const idx = scripts.findIndex((s, i) => scriptName(i) === path);
  const id = idx >= 0 && path !== examplePath ? scripts[idx].id : exampleScriptId(path);
  repl.result = null;
  try {
    await repl.run(text, { scriptId: id, scriptName: path });
  } catch {
    /* logged by the REPL */
  }
  publishObjects();
  publishStrokes();
  return repl.result;
}
/** the G-code source of a printable script: {name, block, p} or null (noted in the log) */
async function scriptGcode(script, confirmed = null) {
  const r = await scriptResult(script);
  if (!isPrintable(r)) {
    repl.note("err " + script.path + ": not printable (return {print3D: (p) => block, …})");
    publishLog();
    return null;
  }
  // v107k: printer settings dialog (jobSettings), then the script's own printer values
  const { gstart, gend, mode: _mode, baud: _baud, ...dialog } = jobSettings();
  if (gstart) dialog.start = gstart;
  if (gend) dialog.end = gend;
  const p = printerDefaults({ ...dialog, ...(confirmed || {}), ...(r.printer || {}) });
  const block = await r.print3D(p);
  return { name: (r.name || String(script.path).split("/").pop() || "part") + ".gcode", block, p };
}
async function downloadScriptGcode() {
  // v108e: printer settings dialog first, as for Send job; Cancel cancels the download
  const asked = await askPrint("Download G-code: printer settings");
  if (!asked) return;
  const g = await scriptGcode(currentScript(), asked.printer);
  if (!g) return;
  try {
    repl.note("gcode " + (await repl.ui().downloadGcode(g.name, g.block, g.p)));
  } catch (err) {
    repl.note("err gcode " + (err && err.message ? err.message : String(err)));
  }
  publishLog();
}
/** v118e: Editor / 3D preview Play reveals the script's own tubeMesh (real bead width and hl) */
function playScriptPreview() {
  return simulateScript(null, true);
}
/** Simulate G-code: the script's real G-code → gcodeToMesh → 3D view → Print Sim plays it (no download / upload) */
async function simulateScript(script = null, preview = false) {
  const g = await scriptGcode(script || currentScript());
  if (!g) return false;
  const lines = [...gcodeLines(g.block, g.p)];
  const mesh = preview
    ? scriptPreviewMesh(asBlock(g.block), g.p, "full")
    : tagPlayMesh(await gcodeToMesh(lines.join("\n"), g.p), "gcode", g.block, g.p);
  last3d = preview ? { block: asBlock(g.block), printer: g.p } : null;
  setShownGcode(null);
  preview3d.setMesh(mesh);
  showView("3d");
  await new Promise((res) => requestAnimationFrame(res));
  const ps = printSim();
  const ok = !!(ps && (await ps.play()));
  repl.note("simulate " + g.name + ": " + lines.length + " lines" + (ok ? "" : " (no 3D view)"));
  publishLog();
  return ok;
}
async function printPick() {
  const path = lsGet(PRINT_PICK_KEY) || "";
  return path && printable.has(path) ? scriptText(path) : null;
}

function ensureAddress() {
  if (deviceBase) return true;
  const next = prompt("Printer (esp32-stream) address, e.g. 10.0.0.39");
  if (!next) return false;
  setDeviceBase(next);
  return !!deviceBase;
}
function noteSyntax(err) {
  repl.note("err syntax" + (err.line ? " line " + err.line : "") + ": " + err.message + " (not sent)");
}
btnToDevice.onClick(async () => {
  if (!ensureAddress()) return;
  const { path, text } = currentScript();
  const bad = checkSyntax(text);
  if (bad) {
    noteSyntax(bad);
    publishLog();
    return;
  }
  const asked = prompt("Save on the device as (name.js; load(\"name/…\") in a job runs it)", deviceName(path));
  if (!asked) return;
  const name = deviceName(asked);
  if (!name) return;
  if (deviceList && deviceList.some((e) => e.name === name) && !(await openConfirm("Replace", name + ".js exists on the device. Replace it?", "Replace"))) return;
  try {
    const r = await device.save(name, text);
    repl.note("device: saved " + r.name + ".js (" + r.size + " B; flash " + Math.round(r.used / 1024) + " of " + Math.round(r.total / 1024) + " KB used)");
  } catch (err) {
    repl.note("err device save: " + err.message);
  }
  await refreshDevice();
  publishLog();
});

function jobSettings() {
  try {
    return { temp: 200, bed: 60, filament: 1.75, nozzle: 0.4, mode: "paced", baud: 115200, ...JSON.parse(lsGet(JOB_KEY) || "{}") };
  } catch {
    return { temp: 200, bed: 60, filament: 1.75, nozzle: 0.4, mode: "paced", baud: 115200 };
  }
}
btnEdSend.onClick(() => sendJob());
btnEdDownload.onClick(() => downloadScriptGcode());
btnEdSimulate.onClick(() => (shownGcode ? playShownGcode() : playScriptPreview())); // v118e
btn3dSend.onClick(() => sendJob()); // v108f
btn3dDownload.onClick(() => downloadScriptGcode());
btn3dSimulate.onClick(() => (shownGcode ? playShownGcode() : playScriptPreview())); // v118e
/** Send job (also the Printer panel's ▶ Run for the ESP32 sources); v104: sink "app" / "both" start the loopback;
 * v105: script = {path, text} (the Printer panel's printable pick), default the Editor's script (live text) */
async function sendJob(script = null) {
  if (!ensureAddress()) return;
  const { path, text } = script || currentScript();
  const bad = checkSyntax(text);
  if (bad) {
    noteSyntax(bad);
    publishLog();
    return;
  }
  const asked = await askPrint("Print on ");
  if (!asked) return;
  const { start, mode, baud, printer } = asked;
  const sink = jobSink();
  const job = { name: path, script: text, printer, start, mode, baud };
  if (sink !== "uart") job.sink = sink;
  const syncIt = simSource === "uart" && simMirror && start;
  const rec = syncIt ? { name: path, script: text, printer, hash: jobHash(text, printer) } : null; // v107e
  if (rec) job.hash = rec.hash;
  repl.note("device: sending job " + path + " (" + text.length + " chars) …");
  publishLog();
  showPrinter();
  try {
    const r = await device.job(job);
    for (const line of r.log || []) repl.note("  device: " + line);
    if (r.restarting) {
      repl.note("device: " + formatJobError(r.error));
      publishLog();
      const restarted = await waitRestart(r.bootId);
      // v107j: a 202 restart-compile skipped the Mirror sync; start it once the restarted board compiled the job
      if (rec && restarted && restarted.ok) {
        lsSet(PRINT_JOB_KEY, JSON.stringify(rec));
        startSync(rec);
      }
    } else {
      repl.note("device: job " + r.id + " compiled in " + r.ms + " ms (" + r.cursor + ")" + (r.started ? (r.started.error ? ", not started: " + r.started.error : ", printing " + job.mode + (sink !== "uart" ? " → App Sim (loopback)" : rec ? " → UART + progress sync" : "")) : ", loaded (GET /start to print)"));
      if (r.started && !r.started.error && sink !== "uart") startLoop(sink, job);
      else if (r.started && !r.started.error && rec) { lsSet(PRINT_JOB_KEY, JSON.stringify(rec)); startSync(rec); }
    }
  } catch (err) {
    const body = err.body || {};
    for (const line of body.log || []) repl.note("  device: " + line);
    repl.note("err device job: " + (body.error ? formatJobError(body.error) : err.message));
  }
  publishLog();
  schedulePoll(0);
}

// ---- v104: Printer panel Source + dashboard -------------------------------------------------------------
// Source "app": the 3D Print Sim (es6/preview3d.js view.printSim) plays the current mesh's G-code;
// "uart": jobs go to the printer on UART2 (Mirror to 3D: v107e progress sync, the app re-runs the script and follows the board's ack count);
// "loop": jobs run on the ESP32 with sink "app", the app's PrinterSim is the printer (es6/device-client.js runLoopback).
// The temperature / fan row reads and sets the active PrinterSim: the loopback / mirror one, else the Print Sim's,
// else a small idle dashboard sim (heaters ramp in real time).
let simSource = ["app", "uart", "loop"].includes(lsGet(SIM_KEY)) ? lsGet(SIM_KEY) : deviceBase ? "uart" : "app";
let simMirror = false;
let simSpeed = 5;
let loop = null; // {lb, sim, sink}
let dashSim = null;
let dashT = 0;
const jobSink = () => (simSource === "loop" ? "app" : "uart"); // v107e: Mirror to 3D = sink uart + progress sync (no "both")
const printSim = () => (preview3d._view && preview3d._view.printSim) || null;
function activeSim() {
  if (loop) return loop.sim;
  if (sync && sync.sim) return sync.sim;
  const ps = printSim();
  const s = ps && ps.sim();
  if (s) return s;
  if (simSource === "uart") return null;
  if (!dashSim) { dashSim = new PrinterSim({}); dashT = performance.now(); }
  return dashSim;
}
function showView(v) {
  if (!leftViews.has(v) && !rightViews.has(v)) rightViews.add(v);
  if (leftViews.has(v)) leftOpen = true;
  else rightOpen = true;
  applyLayout();
}
// ---- v107e: UART progress sync (Mirror to 3D) -----------------------------------------------------------------
// The board keeps no line queue for the app. The job carries a hash of script + printer settings (also saved here as the
// print-job record, separate from the editor); the app polls GET /status, re-runs the record's script locally (same
// code path as Download G-code, printer = job.printer + the script's), and feeds the 3D PrinterSim the first <acks> lines.
// A lost poll or a backgrounded page costs nothing: the next poll jumps ahead.
const PRINT_JOB_KEY = "cutter.printJob";
// (let sync: declared with the board link, near the top)
function jobHash(text, printer) {
  return fnv1a(FNV_INIT, text + "\n" + JSON.stringify(printer || {}))[0].toString(16).padStart(8, "0");
}
function stopSync() {
  if (!sync) return;
  sync.link.off("change", sync.onChange);
  sync.link.off("error", sync.onError);
  sync = null;
  updateLink();
}
async function syncLines(rec) {
  const sr = new DrawingRepl();
  sr.consumeResult = false;
  sr.source = repl.source; // v107l: the job's load() of user / device scripts, as in the Editor
  await sr.run(rec.script, { scriptName: rec.name });
  const r = sr.result;
  if (!isPrintable(r)) throw new Error("the saved script is not printable");
  const p = printerDefaults({ ...(rec.printer || {}), ...(r.printer || {}) }); // as the board: job.printer, then the script's
  return { lines: [...gcodeLines(await r.print3D(p), p)], p };
}
async function startSync(rec) {
  stopSync();
  if (loop) { loop.lb.stop(); loop = null; }
  const me = { rec, sim: null, lines: null, fed: 0, link, onChange: null, onError: null, seen: false, fails: 0, t0: 0 };
  sync = me;
  repl.note("Mirror: started (progress sync " + rec.hash + ")");
  publishLog();
  try {
    const g = await syncLines(rec);
    const mesh = tagPlayMesh(await gcodeToMesh(g.lines.join("\n"), g.p), "gcode", null, g.p);
    if (sync !== me) return;
    me.lines = g.lines;
    last3d = null;
    setShownGcode(null); // v108p
    preview3d.setMesh(null); // clear first, then the job's own preview
    preview3d.setMesh(mesh);
    me.sim = new PrinterSim({ instantTemp: true, preheatFirst: true, rxLimit: 1e9 });
    showView("3d");
    requestAnimationFrame(() => { const v = printSim(); if (v && sync === me) v.follow(me.sim, "Mirror"); });
  } catch (err) {
    repl.note("err Mirror: " + (err && err.message ? err.message : String(err)));
    publishLog();
    if (sync === me) stopSync();
    return;
  }
  const end = (text) => { if (sync === me) { repl.note("Mirror: " + text); publishLog(); stopSync(); } };
  // v107g: driven by the board link (any sync mode): runs on each change of the traits, not on its own timer
  const tick = () => {
    if (sync !== me) return;
    me.fails = 0;
    const s = me.link.traits();
    if ((s.hash || "") !== rec.hash) {
      if (me.seen) return end("the board restarted (job finished or stopped), " + me.fed + " of " + me.lines.length + " lines shown");
      if (Date.now() - me.t0 < 15000) return; // traits from before the job started (the link was already open)
      return end("this preview isn't the job on the printer (board job " + (s.hash || "none") + ", preview " + rec.hash + ")");
    }
    me.seen = true;
    const over = s.state === "done" || s.state === "stopped";
    const n = over && s.state === "done" ? me.lines.length : Math.min(me.lines.length, (s.mode === "free" ? s.lines : s.acks) || 0);
    if (n > me.fed) {
      while (me.fed < n && me.sim.feedLine(me.lines[me.fed])) me.fed++;
      me.sim.runUntilIdle(3600); // jump: no real-time animation
    }
    if (over) end(s.state + ", " + me.fed + " of " + me.lines.length + " lines" + (me.lines.length !== s.lines ? " (board sent " + s.lines + ")" : ""));
  };
  me.onChange = tick;
  me.onError = (err) => { if (sync === me && ++me.fails >= 8) end("lost the board: " + (err && err.message ? err.message : String(err))); };
  me.t0 = Date.now();
  me.link.on("change", me.onChange);
  me.link.on("error", me.onError);
  updateLink();
  if (me.link.get("state")) tick(); // the link was already open (Printer panel)
}
function startLoop(sink, job = null) {
  stopSync();
  if (loop) loop.lb.stop();
  const sim = new PrinterSim({ instantTemp: simSpeed === 0, preheatFirst: true, rxLimit: sink === "both" ? 1e6 : 64 }); // v105 preheatFirst
  const label = sink === "app" ? "ESP32 → App Sim" : "Mirror";
  showView("3d");
  requestAnimationFrame(() => { const v = printSim(); if (v && loop && loop.sim === sim) v.follow(sim, label); }); // after the 3D view rendered
  if (!job && (!preview3d._view || !preview3d._view.mesh)) repl.note("tip: run the script in the app first, so the 3D view can show the print growing");
  const me = {
    sim,
    sink,
    label,
    lb: runLoopback({
      device,
      sim,
      sink,
      speed: () => simSpeed,
      maxLines: sink === "both" ? 64 : 32,
      onRetry: (err, n) => { repl.note(label + ": exchange failed (" + err.message + "), retry " + n); publishLog(); },
      onStall: (s, why) => { repl.note(label + ": no progress for " + s + " s (" + why + ")"); publishLog(); },
      onEnd: (info) => {
        if (loop === me) loop = null;
        const st = sim.getState();
        const b = info.last && info.last.stats;
        if (info.done) {
          const match = b && b.fnv ? (b.fnv === st.fnv1a32 ? " (matches the board)" : " (board " + b.fnv + ")") : "";
          repl.note(label + ": done, " + st.linesReceived + " lines, " + st.bytes + " B, fnv " + st.fnv1a32 + match + (info.last.dropped ? ", " + info.last.dropped + " lines not mirrored" : ""));
        } else if (info.error) repl.note("err " + label + ": " + info.error.message);
        else repl.note(label + ": stopped");
        publishLog();
      },
    }),
  };
  loop = me;
  // v118e: ESP32 → App Sim draws the same G-code mesh as App Sim and Mirror.
  // Build it alongside the stream so the ESP32 can start sending immediately.
  if (job) {
    const before = preview3d.get("mesh");
    me.previewReady = (async () => {
      try {
        const g = await syncLines(job);
        const mesh = tagPlayMesh(await gcodeToMesh(g.lines.join("\n"), g.p), "gcode", null, g.p);
        // A short stream may finish before its mesh; still show it unless another view or job replaced this one.
        if (loop !== me && (loop || sync || preview3d.get("mesh") !== before)) return;
        last3d = null;
        setShownGcode(null);
        preview3d.setMesh(mesh);
      } catch (err) {
        repl.note("err " + label + " mesh: " + (err && err.message ? err.message : String(err)));
        publishLog();
      }
    })();
  }
  repl.note(label + ": started (speed " + (simSpeed || "max") + ")");
}
async function simRun() {
  let pick = null;
  try { pick = await printPick(); } catch (err) { repl.note("err " + err.message); publishLog(); return; }
  if (simSource !== "app") return sendJob(pick);
  if (shownGcode) return playShownGcode(); // v108p: the uploaded .gcode in the 3D view
  if (pick) return simulateScript(pick); // v105: the picked printable script
  // v118e: App Sim of the current 3D view also uses the G-code mesh
  const current = preview3d.get("mesh");
  if (current && typeof current.getLines === "function" && !(current.playPath && current.playPath.kind === "gcode")) {
    try {
      const src = current.playPath || {};
      const lines = await current.getLines();
      const mesh = tagPlayMesh(await gcodeToMesh(lines.join("\n"), src.printer || {}), "gcode", src.block || null, src.printer || null);
      if (preview3d.get("mesh") !== current) return;
      last3d = null;
      preview3d.setMesh(mesh);
    } catch (err) {
      repl.note("err App Sim: " + (err && err.message ? err.message : String(err)));
      publishLog();
      return;
    }
  }
  showView("3d");
  await new Promise((r) => requestAnimationFrame(r)); // the 3D view renders
  const ps = printSim();
  if (!ps || !(await ps.play())) {
    repl.note("App Sim: no G-code in the 3D view yet: run a print script, or 3D → upload a .gcode");
    publishLog();
  }
}
async function simStop() {
  stopSync();
  const ps = printSim();
  if (ps) ps.pause();
  if (loop) {
    const was = loop;
    loop.lb.stop();
    loop = null;
    if (was.sink === "app" && deviceBase) {
      try { lastStatus = await device.stop(); repl.note("device: stopped"); } catch (err) { repl.note("err device " + err.message); }
      publishLog();
    }
  }
}
function simSet(kind, el) {
  const box = el.closest(".psim");
  const sim = activeSim();
  if (!sim || !box) { repl.note("temperatures: no simulated printer for ESP32 → UART (choose App Sim, ESP32 → App Sim or Mirror to 3D)"); publishLog(); return; }
  const v = Number((box.querySelector(kind === "T" ? ".psim-t" : kind === "B" ? ".psim-b" : ".psim-f") || {}).value);
  if (!Number.isFinite(v) || v < 0) return;
  if (kind === "T") sim.setTarget("nozzle", v);
  else if (kind === "B") sim.setTarget("bed", v);
  else sim.setFan(Math.round((Math.min(100, v) * 255) / 100));
  renderSim();
}
function renderSim() {
  const now = performance.now();
  if (dashSim && activeSim() === dashSim) dashSim.step(Math.min(1, (now - dashT) / 1000)); // real time
  dashT = now;
  const sim = activeSim();
  const st = sim && sim.getState();
  const r = (v) => Math.round(v);
  let text;
  if (!st) text = "ESP32 → UART: the board reports no temperatures";
  else {
    const what = loop ? (loop.sink === "app" ? "loopback" : "mirror") : sync ? "mirror" : sim === dashSim ? "idle" : st.idle ? "done" : "sim";
    text = "T " + r(st.nozzle.temp) + "/" + r(st.nozzle.target) + "°  B " + r(st.bed.temp) + "/" + r(st.bed.target) + "°  fan " + st.fanPct + "%"
      + (sim !== dashSim ? "  · line " + st.linesReceived.toLocaleString("en-US") : "") + "  · " + what + (st.blocked && st.blocked !== "buffer" ? " · wait " + st.blocked : "");
  }
  for (const box of document.querySelectorAll(".psim")) {
    const read = box.querySelector(".psim-read");
    if (read && read.textContent !== text) read.textContent = text;
    const src = box.querySelector(".psim-src");
    if (src && src.value !== simSource && document.activeElement !== src) src.value = simSource;
    const sp = box.querySelector(".psim-speed");
    if (sp && sp.value !== String(simSpeed) && document.activeElement !== sp) sp.value = String(simSpeed);
    const mir = box.querySelector(".psim-mir");
    if (mir) mir.checked = simMirror;
    const ml = box.querySelector(".psim-mirror");
    if (ml) ml.style.display = simSource === "uart" ? "" : "none";
    const run = box.querySelector(".psim-run");
    if (run) { run.textContent = simSource === "app" ? "▶ Run" : "▶ Send job"; run.title = simSource === "app" ? "Play the 3D view's G-code through the app's printer simulator" : "Send the current script to the ESP32 (" + (jobSink() === "uart" ? "UART2" : jobSink() === "app" ? "sink app: the app simulates the printer" : "sink both: UART2 + 3D mirror") + ")"; }
    for (const b of box.querySelectorAll("[data-ps=T],[data-ps=B],[data-ps=F]")) b.disabled = !st;
    const job = box.querySelector(".psim-job");
    if (job && document.activeElement !== job) {
      const key = simSource + "|" + [...printable].join("|");
      if (job.dataset.key !== key) {
        job.dataset.key = key;
        job.replaceChildren(new Option(simSource === "app" ? "3D view" : "Editor script", ""), ...[...printable].sort().map((p) => new Option(p, p)));
      }
      const pick = lsGet(PRINT_PICK_KEY) || "";
      job.value = printable.has(pick) ? pick : "";
    }
  }
  // v105: a re-rendered 3D view follows the live loopback / mirror sim again
  if (loop) { const v = printSim(); if (v && v.sim() !== loop.sim) v.follow(loop.sim, loop.label); }
  else if (sync && sync.sim) { const v = printSim(); if (v && v.sim() !== sync.sim) v.follow(sync.sim, "Mirror"); }
}
document.addEventListener("click", (e) => {
  const b = e.target && e.target.closest ? e.target.closest(".psim [data-ps]") : null;
  if (!b) return;
  const k = b.dataset.ps;
  if (k === "run") simRun();
  else if (k === "stop") simStop();
  else simSet(k, b);
});
document.addEventListener("change", (e) => {
  const t = e.target;
  if (!t || !t.closest || !t.closest(".psim")) return;
  if (t.classList.contains("psim-src")) { simSource = t.value; lsSet(SIM_KEY, simSource); }
  else if (t.classList.contains("psim-mir")) simMirror = t.checked;
  else if (t.classList.contains("psim-speed")) simSpeed = Number(t.value) || 0;
  else if (t.classList.contains("psim-job")) lsSet(PRINT_PICK_KEY, t.value);
  renderSim();
});
setInterval(() => { if (printerVisible() && !document.hidden) renderSim(); }, 250);

function showPrinter() {
  for (const v of ["printer", "log"]) {
    if (leftViews.has(v)) leftOpen = true;
    else {
      rightViews.add(v);
      rightOpen = true;
    }
  }
  applyLayout();
}
/** the print form (Send job); remembered in JOB_KEY */
async function askPrint(title) {
  const cur = jobSettings();
  const d = printerDefaults(cur);
  const defaultStart = startText(d), defaultEnd = endText(d);
  const asked = await openForm(title + deviceBase.replace(/^http:\x2f\x2f/, ""), [
    { key: "temp", label: "Nozzle °C", value: cur.temp },
    { key: "bed", label: "Bed °C", value: cur.bed },
    { key: "filament", label: "Filament mm", value: cur.filament },
    { key: "nozzle", label: "Nozzle mm", value: cur.nozzle },
    { key: "mode", label: "Mode (paced / free)", value: cur.mode },
    { key: "baud", label: "Baud", value: cur.baud },
    { key: "start", label: "Start now (1 = yes, 0 = load only)", value: 1 },
    // v107k: optional start / end G-code; empty = default (shown as the placeholder)
    { key: "gstart", label: "Start G-code (empty = default)", value: cur.gstart || "", multiline: true, placeholder: defaultStart },
    { key: "gend", label: "End G-code (empty = default)", value: cur.gend || "", multiline: true, placeholder: defaultEnd },
  ]);
  if (!asked) return null;
  const { start, mode, baud, gstart, gend, ...printer } = asked;
  const gs = String(gstart ?? "").trim(), ge = String(gend ?? "").trim();
  lsSet(JOB_KEY, JSON.stringify({ ...printer, gstart: gs, gend: ge, mode, baud }));
  for (const k of Object.keys(printer)) if (typeof printer[k] !== "number") delete printer[k];
  if (gs) printer.start = gs; // v107k: custom start / end G-code
  if (ge) printer.end = ge;
  return { printer, start: Number(start) !== 0, mode: mode === "free" ? "free" : "paced", baud: Number(baud) || 115200 };
}
/** v94: a job answered 202 (the board restarts to compile it on a fresh heap): wait for the result */
async function waitRestart(bootId) {
  const until = Date.now() + 60000;
  await new Promise((r) => setTimeout(r, 2000));
  while (Date.now() < until) {
    try {
      const s = await device.status();
      const done = restartDone(s, bootId);
      if (done) {
        lastStatus = s;
        renderPrinter("");
        repl.note((done.ok ? "device: " : "err device job ") + done.text);
        return done;
      }
    } catch {
      /* rebooting */
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  repl.note("err device: no result 60 s after the restart (Printer panel: last job)");
}

const mount = document.getElementById("app");

async function boot() {
  loadPrintable(); // v105
  repl.onResult = (name, result) => {
    notePrintable(name, result);
    syncGallery(); // v108g: register run / load()ed results that opt in
    paramsChanged(name, result); // v110
  };
  publishGallery(); // v108g: stored thumbnails (no script is run)
  if (freshVisit) gallery.set("cwd", "Examples"), gallery.save_changes();
  const seeding = seedGalleryExamples().catch(() => {});
  await root.create_view({ el: mount });
  refreshFilesList();
  applyLayout();
  window.drawingRepl = {
    repl,
    stage,
    editors,
    runScript,
    applyLayout,
    preview3d, // v105: the 3D widget (its _view: PathView + printSim), for tests and the console
    lodSelect, // v108h: 3D toolbar LOD selector
    show3d(mesh) {
      preview3d.setMesh(mesh);
    },
    form(title, fields) {
      return openForm(title, fields);
    },
  };
  // v107l: load(path) of a path that is not a site library or an Example: the user's script of that name (the
  // Editor's live text), else the device's copy (Device/<name>, or a bare name as a board job would see it)
  repl.source = async (key) => {
    const idx = scripts.findIndex((s, i) => scriptName(i) === key);
    if (idx >= 0) return editorText(idx);
    if (isDevicePath(key)) return String(await device.read(key.slice(DEVICE_DIR.length + 1)));
    if (deviceBase && deviceList && deviceList.some((e) => e.name === key)) return String(await device.read(key));
    return undefined;
  };
  const migration = session.exampleMigration;
  if (migration && (migration.dropped.length || migration.moved.length)) {
    persist();
    if (migration.dropped.length) {
      repl.note("removed " + migration.dropped.length + " stored copy/copies of Examples (built-in is used instead)");
    }
    for (const m of migration.moved) {
      repl.note("moved edited " + m.from + " → " + m.to);
    }
    publishLog();
  }
  if (scripts.length && !editorShown) {
    editorShown = true;
    // v101: a saved layout is restored as it was; a fresh session opens the editor beside Files
    if (freshVisit) {
      // v108j: show mixedPlate in 3D Preview without opening the Editor
      showEditor(active);
      await seeding;
      gallery.set("cwd", "Examples");
      gallery.save_changes();
      await openFromGallery("Examples/CookieCutters/mixedPlate");
    } else if (session.layout) showEditor(active);
    else openEditor(active);
  } else if (scripts.length) showEditor(active);
  if (deviceBase) refreshDevice();
  requestAnimationFrame(() => requestAnimationFrame(() => stage.fit()));
}

boot().catch((err) => {
  console.error(err);
  mount.textContent = err.message || String(err);
});

// Service workers need a secure context (https / localhost): on the ESP32's http://10.0.0.x/app/ there is none.
// v92: only the multi-file app (drawing_anyui.html loads this file by URL) has a sw.js next to it; the single-file
// bundle (ESP32 /app/, "Download app", Pythonista http.server) inlines this code and must not register one.
const loadedFromFile = !!document.querySelector('script[src*="drawing_anyui_main"]');
if (loadedFromFile && "serviceWorker" in navigator && location.protocol !== "file:" && window.isSecureContext !== false) {
  try {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  } catch {
    /* unavailable */
  }
}
