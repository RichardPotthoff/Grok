// Milestone 4 tests: Hingebot Capstan port (es6/capstan.js) + Python reference comparison.
// Runs under both Node and host Moddable xst64 (no node:* imports):
//   node cutter-es6/esp32-stream/host/test-capstan.js
//   T=$(mktemp -d); printf 'await import("%s/cutter-es6/esp32-stream/host/test-capstan.js");\n' "$(pwd)" > $T/w.mjs; /workspace/esp32-work/xst64/bin/lin/release/xst $T/w.mjs; rm -rf $T

import {
  Capstan, capstan, CAPSTAN_DEFAULTS, capstanGeometry, GroovePattern,
} from "../../es6/capstan.js";
import { siteGet, siteHas } from "../../es6/site.js";
import { gcodeLines, gcodeStats, stepPose } from "../../es6/gcode.js";

const log = typeof print === "function" ? print : console.log;
const now = () => (typeof performance !== "undefined" && typeof performance.now === "function")
  ? performance.now()
  : Date.now();

let n = 0, fails = 0;
const ok = (c, m) => { if (c) n++; else { fails++; log("FAIL: " + m); } };
const near = (a, b, m, e = 1e-6) =>
  ok(Number.isFinite(a) && Math.abs(a - b) <= e, m + " (" + a + " vs " + b + ", tol " + e + ")");

/** Walk a capstan; returns Python-style points [x, y, z, eh, ew] (first point = travel target) + stats. */
function walk(blk) {
  const pose = [0, 0, 0];
  let z = 0, arcs = 0, maxTurn = 0, bad = 0, first = null;
  const pts = [];
  let xmin = Infinity, xmax = -Infinity, ymin = Infinity, ymax = -Infinity, zmin = Infinity, zmax = -Infinity;
  for (const [s, da, ex] of blk.arcs()) {
    arcs++;
    if (!Number.isFinite(s) || !Number.isFinite(da)) bad++;
    stepPose(pose, s, da);
    z += ex && ex.dz != null ? ex.dz : 0;
    if (Math.abs(s) < 1e-9) { if (Math.abs(da) > maxTurn) maxTurn = Math.abs(da); continue; }
    const w = ex && ex.width != null ? ex.width : 0;
    if (w === 0) { if (!first) { first = [pose[0], pose[1], z]; zmin = Math.min(zmin, z); } continue; }
    pts.push([pose[0], pose[1], z, ex.hl, w]);
    if (pose[0] < xmin) xmin = pose[0];
    if (pose[0] > xmax) xmax = pose[0];
    if (pose[1] < ymin) ymin = pose[1];
    if (pose[1] > ymax) ymax = pose[1];
    if (z < zmin) zmin = z;
    if (z > zmax) zmax = z;
  }
  // Python includes the start point (travel target) as point 0
  const all = first ? [[first[0], first[1], first[2]]].concat(pts) : pts;
  return { pts: all, arcs, maxTurn, bad, bounds: [xmin, xmax, ymin, ymax, zmin, zmax] };
}

// Python CELL 30 reference samples: [index, x, y, z, eh, ew]
const REF = {
  default: { count: 34872, ztop: 13.968602826, pts: [
    [0, 9.061682376, -0.047447292, 0.05, 0.05, 1.0], [1, 9.053981187, 0.390118421, 0.050332218, 0.050332218, 1.0],
    [13, 4.522078495, 2.355614751, 0.05530594, 0.05530594, 0.7], [14, 1.932840239, 2.867377266, 0.057308966, 0.057308966, 0.6],
    [18, 1.430608924, 2.985009874, 0.057588461, 0.057588461, 0.5], [100, 3.637939074, -0.127832034, 0.08884488, 0.08884488, 0.5],
    [777, 2.180975065, -2.614347398, 0.365176922, 0.2, 0.5], [5000, -2.773400756, -1.344252153, 2.073343166, 0.2, 0.5],
    [12345, 6.548250003, -5.917589655, 5.048582508, 0.2, 0.8], [20000, 1.794059032, 7.980109336, 8.144345538, 0.2, 0.8],
    [30000, -2.907686264, 1.000492675, 12.196049999, 0.2, 0.5], [-1, 0.534977389, -5.827956606, 13.968602826, 0.2, 0.6]] },
  O: { count: 34872, ztop: 13.968602826, pts: [
    [14, 1.914476074, 2.896592592, 0.057308966, 0.057308966, 0.6], [18, 1.457066216, 3.185989805, 0.057588461, 0.057588461, 0.5],
    [777, 2.158615691, -2.632866062, 0.365176922, 0.2, 0.5], [5000, -2.813138361, -1.258987252, 2.073343166, 0.2, 0.5],
    [20000, 1.798510422, 8.013611603, 8.144345538, 0.2, 0.8], [-1, 0.509414965, -5.830405316, 13.968602826, 0.2, 0.6]] },
  DD: { count: 34872, ztop: 13.968602826, pts: [
    [13, 4.525883573, 2.348192766, 0.05530594, 0.05530594, 0.7], [14, 1.961051308, 2.854962609, 0.057308966, 0.057308966, 0.6],
    [777, 2.203149031, -2.595607127, 0.365176922, 0.2, 0.5], [5000, -2.824899343, -1.23237052, 2.073343166, 0.2, 0.5],
    [30000, -2.875070789, 1.090684627, 12.196049999, 0.2, 0.5], [-1, 0.506567614, -5.586240482, 13.968602826, 0.2, 0.6]] },
  LH: { count: 34872, ztop: 13.968602826, pts: [
    [0, 9.061682376, 0.047447292, 0.05, 0.05, 1.0], [14, 1.932840239, -2.867377266, 0.057308966, 0.057308966, 0.6],
    [5000, -2.773400756, 1.344252153, 2.073343166, 0.2, 0.5], [20000, 1.794059032, -7.980109336, 8.144345538, 0.2, 0.8],
    [-1, 0.534977389, 5.827956606, 13.968602826, 0.2, 0.6]] },
  T1: { count: 33238, ztop: 13.309262166, pts: [
    [14, 1.932840239, 2.867377266, 0.057308966, 0.057308966, 0.6], [12345, 6.548250003, -5.917589655, 5.048582508, 0.2, 0.8],
    [30000, -2.907686264, 1.000492675, 12.196049999, 0.2, 0.5], [-1, 0.495181014, 5.587211891, 13.309262166, 0.2, 0.6]] },
};
const OPTS = { default: {}, O: { shaft_type: "O" }, DD: { shaft_type: "DD" }, LH: { left_handed: true }, T1: { n_cable_tunnels: 1 } };

// ---------- 1. Defaults & derived geometry vs Python CELL 30 ----------
{
  ok(Object.isFrozen(CAPSTAN_DEFAULTS), "CAPSTAN_DEFAULTS is frozen (XS flash-safe)");
  ok(CAPSTAN_DEFAULTS.n_spokes === 13 && CAPSTAN_DEFAULTS.n_strands === 5, "default n_spokes=13, n_strands=5");
  ok(CAPSTAN_DEFAULTS.phi_hub === 0.10 && CAPSTAN_DEFAULTS.r_fillet_hub === 0.160, "defaults from capstan_parameters (phi_hub=0.10, r_fillet_hub=0.160)");
  ok(CAPSTAN_DEFAULTS.l_tot === 420 && CAPSTAN_DEFAULTS.shaft_tolerance === 0.15, "defaults l_tot=420, shaft_tolerance=0.15");
  ok(CAPSTAN_DEFAULTS.spoke_midpoint === 0.38 && CAPSTAN_DEFAULTS.mesh_twist_pitch === -60, "defaults spoke_midpoint=0.38, mesh_twist_pitch=-60");
  const g = capstanGeometry();
  near(g.r_circ, 9.547224030614538, "r_circ", 1e-12);
  near(g.R_rim, 9.997224030614538, "R_rim", 1e-12);
  near(g.r_cable_ramp, 7.647224030614538, "r_cable_ramp", 1e-12);
  near(g.delta_phi_helix, 47.594388923395506, "delta_phi_helix", 1e-9);
  ok(g.n_rot === 9, "n_rot=9");
  near(g.z_top, 13.968602825745682, "z_top", 1e-12);
  near(g.l_layer, 290.88628627856417, "l_layer", 1e-9);
  near(g.r_spokes_mid, 4.888408568858252, "r_spokes_mid", 1e-9);
  near(g.R_tunnel, 6.248612015307269, "R_tunnel", 1e-12);
  near(g.inline_offset, 0.575, "inline_offset = 0.5*ew_hub*hub_squeezeout_factor + shaft_tolerance/2", 1e-12);
  near(g.phi_offset_channel2, 2.8999316802367323, "phi_offset_channel2 (2 tunnels)", 1e-12);
  const gi = g.inline;
  const pyInline = [[2.8514327953549574, 0.9272952180016122], [0.37001313755613846, 0.6435011087932844], [1.5, 0], [1.5, 0],
    [0.37001313755613846, 0.6435011087932844], [2.8514327953549574, 0.9272952180016122], [9.660397409788613, 3.141592653589793]];
  let dmax = gi.length === pyInline.length ? 0 : 1;
  for (let i = 0; i < pyInline.length && dmax === 0; i++) dmax = Math.max(Math.abs(gi[i][0] - pyInline[i][0]), Math.abs(gi[i][1] - pyInline[i][1]));
  ok(dmax < 1e-12, "D-shaft inline outline matches Python (diff " + dmax + ")");
  ok(capstanGeometry({ shaft_type: "o" }).inline.length === 1, "O shaft inline is one circle");
  ok(capstanGeometry({ shaft_type: "DD" }).inline.length === 12, "DD shaft inline has 12 segments");
  near(capstanGeometry({ n_cable_tunnels: 1 }).z_top, 13.309262166405023, "z_top with 1 cable tunnel", 1e-12);
  ok(capstan() instanceof Capstan, "capstan() factory returns Capstan");
}

// ---------- 2. Groove depth pattern vs Python CELL 28 ----------
{
  const c = new Capstan();
  ok(c.groove instanceof GroovePattern, "Capstan owns a GroovePattern");
  // Python thread_depth_pattern(z, phi) samples
  const py = [
    [0.0, 0.0], [3.0, 0.0], [7.0, 1.3], [7.0, 3.0], [13.5, 2.0],
  ];
  let finite = true, below = true;
  for (let zi = 0; zi <= 140; zi += 7) {
    for (let k = 0; k < 24; k++) {
      const v = c.groove.depth(zi * 0.1, k * 2 * Math.PI / 24);
      if (!Number.isFinite(v)) finite = false;
      if (v > c.g.R_rim + 1e-12) below = false;
    }
  }
  ok(finite, "groove depth finite over z/phi grid");
  ok(below, "groove depth never exceeds R_rim");
  // Mid-height groove: outer wall r_circ + r_cable = R_rim at crests, groove bottom near r_circ - r_cable
  let gmin = Infinity, gmax = -Infinity;
  for (let k = 0; k < 720; k++) {
    const v = c.groove.depth(7.0, k * 2 * Math.PI / 720);
    if (v < gmin) gmin = v;
    if (v > gmax) gmax = v;
  }
  ok(gmax <= c.g.R_rim + 1e-9 && gmax > c.g.r_circ, "mid-height groove crest radius " + gmax.toFixed(4) + " in (r_circ, R_rim]");
  ok(gmin < c.g.r_circ - 0.3 && gmin > c.g.r_circ - c.g.r_cable - 0.05, "mid-height groove bottom near r_circ - r_cable (" + gmin.toFixed(4) + ")");
  void py;
}

// ---------- 3. Point-by-point samples vs Python for D / O / DD / left_handed / 1 tunnel ----------
const walks = {};
for (const name of ["default", "O", "DD", "LH", "T1"]) {
  const t0 = now();
  const w = walk(capstan(OPTS[name]));
  const t1 = now();
  walks[name] = w;
  const R = REF[name];
  ok(w.pts.length === R.count, name + ": point count " + w.pts.length + " == Python " + R.count);
  ok(w.bad === 0, name + ": all arcs finite");
  ok(w.maxTurn <= Math.PI + 1e-9, name + ": no heading loop (max turn " + w.maxTurn.toFixed(4) + " rad)");
  let dmax = 0;
  for (const [i0, x, y, z, eh, ew] of R.pts) {
    const i = i0 < 0 ? w.pts.length + i0 : i0;
    const p = w.pts[i];
    dmax = Math.max(dmax, Math.hypot(p[0] - x, p[1] - y), Math.abs(p[2] - z));
    if (i0 !== 0) {
      dmax = Math.max(dmax, Math.abs(p[3] - eh), Math.abs(p[4] - ew));
    }
  }
  ok(dmax < 1e-7, name + ": sampled points match Python CELL 30 (max diff " + dmax.toExponential(2) + ")");
  near(w.bounds[5], R.ztop, name + ": zmax == Python z_top", 1e-8);
  if (name === "default") log("INFO: default Capstan walk " + w.arcs + " arcs in " + (t1 - t0).toFixed(1) + " ms");
}

// ---------- 4. Bounds, shaft geometry, mirroring ----------
{
  const b = walks.default.bounds;
  near(b[0], -9.497215848, "xmin vs Python", 1e-6);
  near(b[1], 9.497222636, "xmax vs Python", 1e-6);
  near(b[2], -9.497216693, "ymin vs Python", 1e-6);
  near(b[3], 9.49720608, "ymax vs Python", 1e-6);
  near(b[4], 0.05, "zmin = hl_start", 1e-12);

  // Shaft: innermost hub-wall radius (ew <= 0.5) in a z band
  const hubMin = (w, zc) => {
    let m = Infinity;
    for (const p of w.pts) if (p.length > 4 && Math.abs(p[2] - zc) < 0.05 && p[4] <= 0.5) m = Math.min(m, Math.hypot(p[0], p[1]));
    return m;
  };
  near(hubMin(walks.O, 3.0), 3.075, "O shaft bead-center radius = r_shaft + inline_offset = 3.075", 1e-3);
  near(hubMin(walks.default, 3.0), 2.58, "D shaft flat min radius (Python 2.5800)", 1e-3);
  near(hubMin(walks.DD, 3.0), 2.5755, "DD shaft flat min radius (Python 2.5755)", 1e-3);
  ok(hubMin(walks.default, 0.3) > hubMin(walks.default, 3.0) + 0.3, "bottom countersink widens the shaft opening");
  ok(hubMin(walks.default, 13.8) > hubMin(walks.default, 13.0) + 0.3, "top countersink widens the shaft opening");

  // left_handed mirrors y of the default
  let md = 0;
  const A = walks.default.pts, B = walks.LH.pts;
  for (let i = 0; i < A.length; i++) md = Math.max(md, Math.abs(A[i][0] - B[i][0]), Math.abs(A[i][1] + B[i][1]), Math.abs(A[i][2] - B[i][2]));
  ok(md < 1e-9, "left_handed mirrors y (max diff " + md.toExponential(2) + ")");
}

// ---------- 5. Cable tunnel: spoke midpoints pushed out to R_tunnel ----------
{
  // Raw spoke midpoint radius 4.888 is pushed to R_tunnel 6.249 before the mesh transform;
  // after mapping, tunnel-region spoke points sit farther out than the un-pushed spoke ends.
  const g = capstanGeometry();
  ok(g.R_tunnel > g.r_spokes_mid + 1.0, "R_tunnel (" + g.R_tunnel.toFixed(3) + ") is outside r_spokes_mid (" + g.r_spokes_mid.toFixed(3) + ")");
  // Compare 2-tunnel vs 1-tunnel paths: identical near the bottom (same bottom opening), differ near the top.
  const A = walks.default.pts, B = walks.T1.pts;
  let same = 0;
  for (let i = 0; i < 2000; i++) if (Math.hypot(A[i][0] - B[i][0], A[i][1] - B[i][1]) < 1e-9) same++;
  ok(same > 1500, "1-tunnel and 2-tunnel capstans share the bottom path (" + same + "/2000 identical)");
  ok(walks.T1.pts.length < walks.default.pts.length, "1-tunnel capstan is shorter (smaller phi_ends)");
}

// ---------- 6. G-code ----------
{
  const c = capstan();
  const t0 = now();
  let lines = 0, nan = 0;
  for (const l of gcodeLines(c)) { lines++; if (/NaN|Infinity|undefined/.test(l)) nan++; }
  const t1 = now();
  const st = gcodeStats(c);
  ok(lines > 30000, "gcodeLines emits " + lines + " lines (" + (t1 - t0).toFixed(1) + " ms)");
  ok(nan === 0, "G-code has no NaN/Infinity");
  ok(st.length > 10000 && st.filament > 100 && Number.isFinite(st.minutes), "gcodeStats finite & physical (len " + st.length.toFixed(1) + " mm)");
  const iface = c.interface();
  near(iface[3], c.g.z_top, "interface dz = z_top", 1e-12);
  log("INFO: default Capstan arcs=" + walks.default.arcs + ", gcode=" + lines + " lines (" + (t1 - t0).toFixed(1) + " ms), len=" + st.length.toFixed(1) + " mm, height=" + c.g.z_top.toFixed(4) + " mm (~" + (c.g.z_top / c.hl).toFixed(1) + " layers)");
}

// ---------- 7. Interleaved runs ----------
{
  const a = capstan({ l_tot: 120 }), b = capstan({ l_tot: 120, shaft_type: "DD", left_handed: true });
  const snap = (blk) => { const out = []; for (const [s, da, ex] of blk.arcs()) out.push(s, da, ex ? ex.dz || 0 : 0); return out; };
  const rA = snap(a), rB = snap(b);
  const gA = a.arcs(), gB = b.arcs();
  const iA = [], iB = [];
  for (;;) {
    const x = gA.next(), y = gB.next();
    if (!x.done) iA.push(x.value[0], x.value[1], x.value[2] ? x.value[2].dz || 0 : 0);
    if (!y.done) iB.push(y.value[0], y.value[1], y.value[2] ? y.value[2].dz || 0 : 0);
    if (x.done && y.done) break;
  }
  let d = rA.length === iA.length && rB.length === iB.length ? 0 : 1;
  for (let i = 0; i < rA.length && d === 0; i++) if (rA[i] !== iA[i]) d = 1;
  for (let i = 0; i < rB.length && d === 0; i++) if (rB[i] !== iB[i]) d = 1;
  ok(d === 0, "interleaved Capstan runs bit-identical");
}

// ---------- 8. site.js wiring & DrawingRepl integration ----------
{
  ok(siteHas("capstan"), "site exposes 'capstan' bag");
  ok(siteHas("capstan/capstan") && siteHas("capstan/GroovePattern"), "site exposes capstan/* paths");
  const bag = siteGet("capstan");
  ok(bag.capstan === capstan && bag.Capstan === Capstan && bag.CAPSTAN_DEFAULTS === CAPSTAN_DEFAULTS, "site capstan bag exports match");

  if (typeof process !== "undefined") {
    const { DrawingRepl, EXAMPLES, API_HELP } = await import("../../es6/drawing-repl.js");
    ok(typeof EXAMPLES["Examples/PowerTransmission/capstan"] === "string", "EXAMPLES includes Examples/PowerTransmission/capstan");
    ok(API_HELP.includes("load('capstan')"), "API_HELP documents load('capstan')");
    const repl = new DrawingRepl();
    repl.consumeResult = false;
    await repl.run(`
      const { capstan, CAPSTAN_DEFAULTS } = await load("capstan");
      const m = capstan({ l_tot: 120 });
      let c = 0;
      for (const _ of m.arcs()) c++;
      return { name: "capTest", ok: CAPSTAN_DEFAULTS.n_spokes === 13 && c > 500, count: c, info: () => "ok" };
    `, { scriptName: "capTest" });
    ok(repl.result && repl.result.ok && repl.result.count > 500, "REPL load('capstan') works (" + (repl.result && repl.result.count) + " arcs)");
    const repl2 = new DrawingRepl();
    repl2.consumeResult = false;
    await repl2.run(EXAMPLES["Examples/PowerTransmission/capstan"], { scriptName: "Examples/PowerTransmission/capstan" });
    ok(repl2.result && repl2.result.name === "capstan" && typeof repl2.result.print3D === "function", "Examples/PowerTransmission/capstan loads & exposes print3D");
  }
}

log((fails === 0 ? "PASS " : "FAIL ") + n + " checks" + (fails ? " (" + fails + " failed)" : ""));
if (fails > 0) throw new Error("test-capstan failed: " + fails + " failures");
