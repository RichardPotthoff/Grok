/**
 * Built-in (site) libraries. Read-only. v107l: a script's only globals are load and print; everything else is
 * `const { seq, placeat } = await load("blocks")`. load() looks here first (site paths cannot be shadowed),
 * then Examples/..., then the user's / the device's scripts.
 *
 *   load("blocks")     path building blocks, connectors, placement, deg, Block, asPose
 *   load("spoke")      spokeMesh
 *   load("gcode")      printer, gcode, gcodeStats
 *   load("geom")       analytic ata / intersections
 *   load("brickwork")  cookieCutter, printInfo, brick preview, …
 *
 * On the ESP32 this module is preloaded: the bags below are built once at preload and frozen into flash with
 * everything else in it. They are never written to, so the same paths work unchanged in a board job.
 */

import { ataSigned, ataBest } from "./ata.js";
import {
  intersectCircleCircle,
  intersectCircleLine,
  intersectLineLine,
  intersect,
} from "./intersect.js";
import * as brickwork from "./brickwork.js";
import { Ah, Arc, Ata, atato, Block, Helix, Mirror, Orbit, Repeat, Reverse, Scale, Seq, Slice, Offset, Paint, asBlock, BulgePolyline, cxfGlyph, streamBound } from "./blocks.js";
import { asPose, ataArcs, biarc, line } from "./connector.js";
import { ata } from "./ata.js";
import {
  SpokeMesh, ProfiledSpokeMesh, profiledSpokeMesh, ProfiledHelix, profiledHelix,
  smoothstep, lerp, rPoly, rD, rDoubleD, rFlute,
  spokeCountForSides, envelopeFromPath, splitClosedOutline, fourierProfile,
} from "./spoke-mesh.js";
import { SpiralDisk, Annulus, spiralDisk, annulus, computeCoolingSpeed } from "./spiral-disk.js";
import { arrange, place, plateCenter, stack, placeat, centroid, scaleToArea, centerOn } from "./place.js";
import { grid, hexGrid, ring } from "./blocks.js";
import { gcodeLines, gcodeStats as gcodeStatsOf, printerDefaults } from "./gcode.js";
import { PathWeight, fromSegments, fromStretch, fromBlockVolume, streamBlockVolume, volumeByZ, layerTiming, streamLayerTiming, streamArcTiming, streamVolumeChunks, streamStretchChunks } from "./path-weight.js";
import { Tripod, tripod, TRIPOD_DEFAULTS, tripodOutlines, isoThread, Calibrator, calibrator } from "./tripod.js";
import { Capstan, capstan, CAPSTAN_DEFAULTS, capstanGeometry, GroovePattern, ArcChainInterp } from "./capstan.js";

import { PolarSpokeMesh, polarSpokeMesh, polarThreadMesh, polarThreadSpec, POLAR_THREAD_DEFAULTS, slicedThreadMesh } from "./polar-spoke-mesh.js";
import { LinearMesh, linearMesh, LINEAR_MESH_DEFAULTS, linearMeshArcs, calcTangent, segmentsLength, segmentsArea, polygonArea, trapezoidBlend } from "./linear-mesh.js";
import { HingeKinematics, CableCapstan, hingeKinematics, anchorKinematics, HINGE_KINEMATICS_DEFAULTS, evolvent, triangleCosine, intersectCircles, streamInverse } from "./hinge-kinematics.js";
import * as KlipperProto from "./klipper-proto.js";
import * as KlipperMcu from "./klipper-mcu-sim.js";
import * as KlipperHostModule from "./klipper-host.js";
import * as KlipperThermalModule from "./klipper-thermal.js";
import * as KlipperTwinModule from "./klipper-twin.js";
import * as KlipperDriverModule from "./klipper-driver.js";
/** path → value. Paths use the same slash form as user scripts. */
export const site = new Map();

function add(path, value, help = "") {
  site.set(path, value);
  if (help && typeof value === "function") value.help = help;
}

// geom/
add("geom/ataSigned", ataSigned,
  "ataSigned(from, to, r0, rt, r1) — arc-tangent-arc, senses from radius signs");
add("geom/ataBest", ataBest,
  "ataBest(from, to, r0, rt, r1) — each spec a number, 0, ±Infinity or a list of signed radii ([-3, 1]: right 3 or left 1; [2]: left 2 only); tries only those combinations, minimal total |Δθ|");
add("geom/intersectCC", intersectCircleCircle,
  "intersectCircleCircle(cx0,cy0,r0, cx1,cy1,r1, buf?) → hit count");
add("geom/intersectCL", intersectCircleLine,
  "intersectCircleLine(cx,cy,r, px,py,dx,dy, buf?) → hit count");
add("geom/intersectLL", intersectLineLine,
  "intersectLineLine(p0x,p0y,d0x,d0y, p1x,p1y,d1x,d1y, buf?) → hit count");
add("geom/intersect", intersect,
  "intersect(c0, c1, buf?) — dispatcher for circle/line/point");

/** Module bag for load("geom") */
site.set("geom", {
  ataSigned,
  ataBest,
  intersectCC: intersectCircleCircle,
  intersectCL: intersectCircleLine,
  intersectLL: intersectLineLine,
  intersect,
});

// brickwork/
add("brickwork/brickGenerator", brickwork.brickGenerator,
  "brickGenerator(outline, {hl, wmin, wmax, z0, z1}) — yields [x, z_top, width, layer, span, brick]");
add("brickwork/brickPreview", brickwork.brickPreview,
  "brickPreview(outline, opts) — outline plus brick rectangles, for show()");
add("brickwork/brickRects", brickwork.brickRects,
  "brickRects(bricks, {hl, fills, stroke, lineWidth}) — rectangle block for a brick stream");
add("brickwork/spansAt", brickwork.spansAt,
  "spansAt(outline, h) — solid spans [x0, x1] of the line y = h (leapfrog over enter/leave heaps)");
add("brickwork/walkArrange", brickwork.walkArrange,
  "walkArrange(block, start?) — absolute arc rows [x, y, θ, s, dθ], pen-up moves skipped");
add("brickwork/cutsY", brickwork.cutsY,
  "cutsY(x, y, θ, s, dθ, h, buf) — cuts of y = h with one arc, triples [s, Δθ, x]");
add("brickwork/extrusionOrder", brickwork.extrusionOrder,
  "extrusionOrder(n) — print order of n lines side by side");
add("brickwork/MinHeap", brickwork.MinHeap, "MinHeap — numbers in a Float64Array: push, pop, peek, clear, length");
add("brickwork/SpineBrickwork", brickwork.SpineBrickwork,
  "new SpineBrickwork(outline, crossSection, {hl, wmin, wmax, z0, z1, rampLen, overlap, wipe, transition, seam0, speed}) — printable beads of every brick, one lap each; ends at the outline start, z = z1");
add("brickwork/spineBrickwork", brickwork.spineBrickwork,
  "spineBrickwork(outline, crossSection, opts) — the spine block alone");
add("brickwork/spineWithBlade", brickwork.spineWithBlade,
  "spineWithBlade(outline, crossSection, {…spine opts, blade:{H, ew_bottom, ew_top, hl}}) — stack(spine, blade), with .spine and .helix");
add("brickwork/spine", brickwork.spine, "spine(outline, crossSection, opts) — the spine part (v98)");
add("brickwork/blade", brickwork.blade, "blade(outline, {H=10, ew_bottom=1.0, ew_top=0.5, hl}) — the helix part on the outline (v98)");
add("brickwork/spineCross", brickwork.spineCross, "spineCross({hs=5, wst=1.2, w=0.71}) — the spine cross-section (outline + void + beam, seq + placeat) (v106)");
add("brickwork/cookieCutter", brickwork.cookieCutter,
  "cookieCutter(outline, {area=2000 mm², hs, wst, w, hl, H, ew_bottom, ew_top}) — spine + blade, start = centroid: placeat([x, y, θ], cutter) (v106)");
add("brickwork/onePieceCross", brickwork.onePieceCross, "onePieceCross({hs=5, wst=1.2, w=0.71, H=10, wb0=1.0, wb=0.5}) — v109: one-piece cookie-cutter cross-section, spine + tapered blade");
add("brickwork/onePieceCutter", brickwork.onePieceCutter, "onePieceCutter(outline, {area, …}) — v109: one-piece cutter printed as regular brickwork layers");
add("brickwork/revolvedHelix", brickwork.revolvedHelix, "revolvedHelix(r, height, {hl=0.2, width=0.75, z0=0, speed}) — v109b: single-wall helix on a surface of revolution, r(z) and width(z) numbers or functions; shifted half circles");
add("brickwork/threadShell", brickwork.threadShell, "threadShell({pitch=3, starts=1, leftHand=false, rValley=8, rTip=10, valleyFlat=0.15, tipFlat=0.15, flankAngle=45, height=12, hl=0.2, width=0.75, z0=0, speed, p=1}) — v110: single-wall symmetric thread shell; half wave = flats + 2 biarcs, repeated and reversed");
add("brickwork/ThreadShell", brickwork.ThreadShell, "ThreadShell — class of threadShell (v110)");
add("brickwork/RevolvedHelix", brickwork.RevolvedHelix, "RevolvedHelix — class of revolvedHelix (v109b)");
add("brickwork/printInfo", brickwork.printInfo, "printInfo(block, printer) — {volume mm³, minutes, rate} without walking the rows (v98)");

/** Module bag for load("brickwork") */
site.set("brickwork", {
  brickGenerator: brickwork.brickGenerator,
  brickPreview: brickwork.brickPreview,
  brickRects: brickwork.brickRects,
  brickStats: brickwork.brickStats,
  spansAt: brickwork.spansAt,
  walkArrange: brickwork.walkArrange,
  cutsY: brickwork.cutsY,
  extrusionOrder: brickwork.extrusionOrder,
  MinHeap: brickwork.MinHeap,
  SpineBrickwork: brickwork.SpineBrickwork,
  spineBrickwork: brickwork.spineBrickwork,
  spineWithBlade: brickwork.spineWithBlade,
  spine: brickwork.spine,
  blade: brickwork.blade,
  printInfo: brickwork.printInfo,
  spineCross: brickwork.spineCross,
  onePieceCross: brickwork.onePieceCross,
  onePieceCutter: brickwork.onePieceCutter,
  revolvedHelix: brickwork.revolvedHelix,
  threadShell: brickwork.threadShell,
  ThreadShell: brickwork.ThreadShell,
  RevolvedHelix: brickwork.RevolvedHelix,
  cookieCutter: brickwork.cookieCutter,
});

// v107l: load("blocks") — the former script globals (DrawingRepl.api() up to v107k)
function seg(s, dtheta, fields) { return new Arc(s, dtheta, fields || undefined); }
function turn(dtheta) { return new Arc(0, dtheta); }
function ah(w, l) { return new Ah(w, l); }
function seq(...items) { return new Seq(items.flat()); }
function repeat(b, n) { return new Repeat(b, n); }
function circle(b) {
  const bound = asBlock(b).bound();
  return { cx: bound.cx, cy: bound.cy, r: bound.r, path: new Arc(2 * Math.PI * bound.r, 2 * Math.PI), at: [bound.cx, bound.cy - bound.r] };
}
site.set("blocks", {
  seg, turn, ah, seq, cat: seq, repeat, loop: repeat,
  scale: (b, k) => new Scale(b, k),
  offset: (b, d) => new Offset(b, d),
  helix: (outline, opts) => new Helix(outline, opts),
  paint: (b, style) => new Paint(b, style),
  slice: (b, from, to) => new Slice(b, from, to),
  reverse: (b) => new Reverse(b),
  mirror: (b, axisDeg) => new Mirror(b, axisDeg ?? 0),
  orbit: (b, n, d) => new Orbit(b, n, d),
  circle,
  streamBound: (b) => streamBound(asBlock(b)),
  nearest: (b, x, y) => asBlock(b).nearest(Number(x) || 0, Number(y) || 0),
  line, biarc, ata, ataArcs, asPose, asBlock, Ata, atato, // v108o
  placeat, grid, hexGrid, ring, place, arrange, stack, centroid, scaleToArea, centerOn, plateCenter,
  deg: Math.PI / 180,
  Block,
  BulgePolyline, cxfGlyph, // v108c
});

/** load("spoke") */
site.set("spoke", {
  spokeMesh: (opts) => new SpokeMesh(opts),
  SpokeMesh,
  profiledSpokeMesh,
  ProfiledSpokeMesh,
  profiledHelix,
  ProfiledHelix,
  spokeCountForSides,
  envelopeFromPath,
  splitClosedOutline,
  fourierProfile,
  SpiralDisk,
  Annulus,
  spiralDisk,
  annulus,
  computeCoolingSpeed,
  smoothstep,
  lerp,
  rPoly,
  rD,
  rDoubleD,
  rFlute,
  PathWeight,
  fromStretch,
});

// path-weight/
add("path-weight/PathWeight", PathWeight,
  "new PathWeight(s, w0, w1) — cumulative piecewise-linear path weight integral W(s) and inverse sAt(W)");
add("path-weight/fromSegments", fromSegments,
  "fromSegments(lengths, weights?) — PathWeight from segment lengths and constant or [w0, w1] weights");
add("path-weight/fromStretch", fromStretch,
  "fromStretch(block, stretchFactors, ctx?) — PathWeight with w = 1/stretch per arc (hingebot mesh_transformer); whole mesh; for ESP32 use streamStretchChunks (volume: streamBlockVolume / volumeByZ)");
add("path-weight/fromBlockVolume", fromBlockVolume,
  "fromBlockVolume(block, opts?, ctx?) — PathWeight of cumulative extruded volume (mm³) along a block; whole mesh; for ESP32 use streamBlockVolume, volumeByZ or streamVolumeChunks");
add("path-weight/streamBlockVolume", streamBlockVolume,
  "streamBlockVolume(block, opts?, ctx?) — yields reused {index, s0, s1, z0, z1, v0, v1, volume, travel, dt, feed} per arc (cumulative mm³)");
add("path-weight/streamVolumeChunks", streamVolumeChunks,
  "streamVolumeChunks(block, chunkSize = 128, opts?, ctx?) — yields bounded-size PathWeight chunks {s0, s1, v0, v1, weight}; chunkSize <= 1024");
add("path-weight/streamStretchChunks", streamStretchChunks,
  "streamStretchChunks(block, stretchFactors, chunkSize = 128, ctx?) — yields bounded-size stretch PathWeight chunks");
add("path-weight/volumeByZ", volumeByZ,
  "volumeByZ(block, opts?, ctx?) — extruded volume per nozzle-height band {layerHeight, index, zLo, volume, cumulative, total}");
add("path-weight/layerTiming", layerTiming,
  "layerTiming(block, opts?, ctx?) — per-layer volume (mm³), time (s), time per mm³ and flow (mm³/s) {layerHeight, index, zLo, volume, time, extrudeTime, travelTime, timePerMm3, flowRate, total, totalTime}");
add("path-weight/streamLayerTiming", streamLayerTiming,
  "streamLayerTiming(block, opts?, ctx?) — yields reused per-layer {layer, zLo, zHi, volume, time, timePerMm3, flowRate, coolingScale, coolingOk} (opts.minLayerTime)");
add("path-weight/streamArcTiming", streamArcTiming,
  "streamArcTiming(block, opts?, ctx?) — streamBlockVolume records extended with {dt (s), feed (mm/min), layer}");

// tripod/
add("tripod/tripod", tripod,
  "tripod(opts?) — Hingebot parametric Tripod (stretched SpokeMesh + outer chamfer + R2 M8 ISO threads/countersinks + R1 hub chamfer); cooling?: true or {speed?, minSpeed?, kCool?, topWeight?, zBed?, bedWeight?, bedRamp?} emits per-layer extra.speed (mm/min) via computeCoolingSpeed; default off");
add("tripod/Tripod", Tripod,
  "Tripod — class of tripod()");
add("tripod/TRIPOD_DEFAULTS", TRIPOD_DEFAULTS,
  "TRIPOD_DEFAULTS — frozen default parameter table from hingebot tripod_parameters");
add("tripod/tripodOutlines", tripodOutlines,
  "tripodOutlines(opts?) — outer/inner arc-chain outlines, stretch arrays, start poses, R2 hole centers");
add("tripod/isoThread", isoThread,
  "isoThread(pitch, external?) — ISO 68-1 metric thread radial offset function (z, phi) => dr");
add("tripod/Calibrator", Calibrator,
  "new Calibrator({cx, cy, rRef, drOffset, fOffset, ewFactor, ...}) — radial mesh calibrator");
add("tripod/calibrator", calibrator,
  "calibrator(opts) — factory for Calibrator");

/** load("polar-spoke") — v118l experimental direct-pose spoke mesh */
site.set("polar-spoke", {
  slicedThreadMesh,
  PolarSpokeMesh,
  polarSpokeMesh,
  polarThreadMesh,
  polarThreadSpec,
  POLAR_THREAD_DEFAULTS,
});

/** Module bag for load("tripod") */
site.set("tripod", {
  Tripod,
  tripod,
  TRIPOD_DEFAULTS,
  tripodOutlines,
  isoThread,
  Calibrator,
  calibrator,
});

// capstan/
add("capstan/capstan", capstan,
  "capstan(opts?) — Hingebot parametric Capstan (D/O/DD shaft, helical cable groove, mesh twist, cable return tunnels); cooling?: true or {speed?, minSpeed?, kCool?, topWeight?, zBed?, bedWeight?, bedRamp?} emits per-layer extra.speed (mm/min) via computeCoolingSpeed; default off");
add("capstan/Capstan", Capstan,
  "Capstan — class of capstan()");
add("capstan/CAPSTAN_DEFAULTS", CAPSTAN_DEFAULTS,
  "CAPSTAN_DEFAULTS — frozen default parameter table from hingebot capstan_parameters");
add("capstan/capstanGeometry", capstanGeometry,
  "capstanGeometry(opts?) — derived Capstan geometry (R_rim, z_top, raw mesh arcs, shaft outline, tunnel radii)");
add("capstan/GroovePattern", GroovePattern,
  "new GroovePattern(geom) — helical cable groove depth pattern; depth(z, phi) outer-wall radius");

/** Module bag for load("capstan") */
site.set("capstan", {
  Capstan,
  capstan,
  CAPSTAN_DEFAULTS,
  capstanGeometry,
  GroovePattern,
  ArcChainInterp,
});

// linear-mesh/
add("linear-mesh/LinearMesh", LinearMesh,
  "LinearMesh — class of linearMesh()");
add("linear-mesh/linearMesh", linearMesh,
  "linearMesh(opts?) — Hingebot linear zig-zag mesh between parallel lines; l1, r1, l2, r2 are normalized, scale converts to mm (default 10)");
add("linear-mesh/LINEAR_MESH_DEFAULTS", LINEAR_MESH_DEFAULTS,
  "LINEAR_MESH_DEFAULTS — frozen default parameters for linearMesh()");
add("linear-mesh/linearMeshArcs", linearMeshArcs,
  "linearMeshArcs(opts?) — normalized half-period [length, angle] segments");
add("linear-mesh/calcTangent", calcTangent,
  "calcTangent(c1x, c1y, r1, c2x, c2y, r2, out?) — common internal tangent [t1x, t1y, t2x, t2y]");
add("linear-mesh/segmentsLength", segmentsLength,
  "segmentsLength(segs) — total length of an arc chain");
add("linear-mesh/segmentsArea", segmentsArea,
  "segmentsArea(segs) — signed area of an arc chain");
add("linear-mesh/polygonArea", polygonArea,
  "polygonArea(pts) — signed area of a polygon of [x, y] rows");
add("linear-mesh/trapezoidBlend", trapezoidBlend,
  "trapezoidBlend(x, y?, X?, Y?) — separable trapezoidal blend");
site.set("linear-mesh", {
  LinearMesh,
  linearMesh,
  LINEAR_MESH_DEFAULTS,
  linearMeshArcs,
  calcTangent,
  segmentsLength,
  segmentsArea,
  polygonArea,
  trapezoidBlend,
});

// hinge-kinematics/
add("hinge-kinematics/HingeKinematics", HingeKinematics,
  "HingeKinematics — two-capstan robot; inverse(x, y, out?), forward(cableA, cableB, guessX?, guessY?, out?, maxIterations?, eps?)");
add("hinge-kinematics/CableCapstan", CableCapstan,
  "CableCapstan(cx, cy, cz, r, L?) — one cable capstan with signed radius r; cablePosition(x, y)");
add("hinge-kinematics/hingeKinematics", hingeKinematics,
  "hingeKinematics() — default two-capstan HingeKinematics");
add("hinge-kinematics/anchorKinematics", anchorKinematics,
  "anchorKinematics(anchorX?, anchorY?, lTurn?, lTurnY?) — HingeKinematics from cable anchor coordinates (mm)");
add("hinge-kinematics/HINGE_KINEMATICS_DEFAULTS", HINGE_KINEMATICS_DEFAULTS,
  "HINGE_KINEMATICS_DEFAULTS — frozen defaults from hinge_kinematics_test.py");
add("hinge-kinematics/evolvent", evolvent,
  "evolvent(t, t0?, r?, out?) — involute of a circle");
add("hinge-kinematics/triangleCosine", triangleCosine,
  "triangleCosine(c, a, b) — cosine of the angle opposite side c");
add("hinge-kinematics/intersectCircles", intersectCircles,
  "intersectCircles(c1x, c1y, r1, c2x, c2y, r2, out?) — circle intersection closest to the origin");
add("hinge-kinematics/streamInverse", streamInverse,
  "streamInverse(kin, points, samplesPerSegment?) — streams reused [x, y, cableA, cableB] rows along a polyline");
site.set("hinge-kinematics", {
  HingeKinematics,
  CableCapstan,
  hingeKinematics,
  anchorKinematics,
  HINGE_KINEMATICS_DEFAULTS,
  evolvent,
  triangleCosine,
  intersectCircles,
  streamInverse,
});

/** Module bag for load("path-weight") */
site.set("path-weight", {
  streamVolumeChunks,
  streamStretchChunks,
  PathWeight,
  fromSegments,
  fromStretch,
  fromBlockVolume,
  streamBlockVolume,
  volumeByZ,
  layerTiming,
  streamLayerTiming,
  streamArcTiming,
});

/** load("gcode"): G-code of a block without the UI (the Editor's Download / Send job use print3D instead) */
site.set("gcode", {
  printer: (over) => printerDefaults(over),
  gcode: (block, p) => gcodeLines(asBlock(block), p),
  gcodeStats: (block, p) => gcodeStatsOf(asBlock(block), p),
});

site.set("klipper-proto", {
  DataDictionary: KlipperProto.DataDictionary,
  BlockParser: KlipperProto.BlockParser,
  HostSequence: KlipperProto.HostSequence,
  IdentifyReader: KlipperProto.IdentifyReader,
  encodeVLQ: KlipperProto.encodeVLQ,
  decodeVLQ: KlipperProto.decodeVLQ,
  crc16Ccitt: KlipperProto.crc16Ccitt,
});
site.set("klipper-mcu-sim", {
  KlipperMcuSim: KlipperMcu.KlipperMcuSim,
  createSimDictionary: KlipperMcu.createSimDictionary,
});
site.set("klipper-host", {
  KlipperHost: KlipperHostModule.KlipperHost,
  TrapezoidPlanner: KlipperHostModule.TrapezoidPlanner,
  StepCompressor: KlipperHostModule.StepCompressor,
  stepDistance: KlipperHostModule.stepDistance,
  roundSteps: KlipperHostModule.roundSteps,
  klipperGcode: KlipperHostModule.klipperGcode,
});

site.set("klipper-driver", {
  KlipperDriver: KlipperDriverModule.KlipperDriver,
});

site.set("klipper-twin", {
  KlipperTwin: KlipperTwinModule.KlipperTwin,
});

site.set("klipper-thermal", {
  KlipperThermal: KlipperThermalModule.KlipperThermal,
  Heater: KlipperThermalModule.Heater,
});

export function siteHas(key) {
  return site.has(key);
}

export function siteGet(key) {
  return site.get(key);
}

export function siteList() {
  return [...site.keys()].sort();
}
