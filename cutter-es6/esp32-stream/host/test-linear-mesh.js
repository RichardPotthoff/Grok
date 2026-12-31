// Milestone 18 tests: linear mesh, geometry helpers and hinge kinematics vs Python references.
// Runs under both Node and host Moddable xst64.
import * as L from "../../es6/linear-mesh.js";
import * as K from "../../es6/hinge-kinematics.js";
import { siteGet, siteHas } from "../../es6/site.js";
import { gcodeLines, gcodeStats, stepPose } from "../../es6/gcode.js";

const log = typeof print === "function" ? print : console.log;
let n = 0, fails = 0;
const ok = (c, m) => { if (c) n++; else { fails++; log("FAIL: " + m); } };
const near = (a, b, m, e = 1e-9) =>
  ok(Number.isFinite(a) && Math.abs(a - b) <= e, m + " (" + a + " vs " + b + ", tol " + e + ")");
const throws = (f, m) => { let t = false; try { f(); } catch (e) { t = true; } ok(t, m); };
const angleDiff = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

const REF = {"linear":[{"p":[0.15,0.1,0.15,0.1,5],"arcs":[[0.15,0],[0.1041238559081,1.041238559081],[1.044030650891,0],[0.1041238559081,-1.041238559081],[0.15,0]],"tangent":[0.2363030549303,0.04948482693595,0.7636969450697,0.950515173064],"strands":[[[0.15,0.0,0.0],[0.2363030549303,0.04948482693595,1.041238559081],[0.7636969450697,0.950515173064,1.041238559081],[0.85,1.0,0.0],[1.0,1.0,0.0],[1.15,1.0,0.0],[1.23630305493,0.950515173064,-1.041238559081],[1.76369694507,0.04948482693595,-1.041238559081],[1.85,-1.040834085586e-16,0.0],[2.0,-1.040834085586e-16,0.0],[2.15,-1.040834085586e-16,0.0],[2.23630305493,0.04948482693595,1.041238559081],[2.76369694507,0.950515173064,1.041238559081],[2.85,1.0,0.0],[3.0,1.0,0.0],[3.15,1.0,0.0],[3.23630305493,0.950515173064,-1.041238559081],[3.76369694507,0.04948482693595,-1.041238559081],[3.85,-1.040834085586e-16,0.0],[4.0,-1.040834085586e-16,0.0]],[[0.55,0.0,0.0],[0.6363030549303,0.04948482693595,1.041238559081],[1.16369694507,0.950515173064,1.041238559081],[1.25,1.0,0.0],[1.4,1.0,0.0],[1.55,1.0,0.0],[1.63630305493,0.950515173064,-1.041238559081],[2.16369694507,0.04948482693595,-1.041238559081],[2.25,-1.040834085586e-16,0.0],[2.4,-1.040834085586e-16,0.0],[2.55,-1.040834085586e-16,0.0],[2.63630305493,0.04948482693595,1.041238559081],[3.16369694507,0.950515173064,1.041238559081],[3.25,1.0,0.0],[3.4,1.0,0.0],[3.55,1.0,0.0],[3.63630305493,0.950515173064,-1.041238559081],[4.16369694507,0.04948482693595,-1.041238559081],[4.25,-1.040834085586e-16,0.0],[4.4,-1.040834085586e-16,0.0]],[[0.95,0.0,0.0],[1.03630305493,0.04948482693595,1.041238559081],[1.56369694507,0.950515173064,1.041238559081],[1.65,1.0,0.0],[1.8,1.0,0.0],[1.95,1.0,0.0],[2.03630305493,0.950515173064,-1.041238559081],[2.56369694507,0.04948482693595,-1.041238559081],[2.65,-1.040834085586e-16,0.0],[2.8,-1.040834085586e-16,0.0],[2.95,-1.040834085586e-16,0.0],[3.03630305493,0.04948482693595,1.041238559081],[3.56369694507,0.950515173064,1.041238559081],[3.65,1.0,0.0],[3.8,1.0,0.0],[3.95,1.0,0.0],[4.03630305493,0.950515173064,-1.041238559081],[4.56369694507,0.04948482693595,-1.041238559081],[4.65,-1.040834085586e-16,0.0],[4.8,-1.040834085586e-16,0.0]],[[1.35,0.0,0.0],[1.43630305493,0.04948482693595,1.041238559081],[1.96369694507,0.950515173064,1.041238559081],[2.05,1.0,0.0],[2.2,1.0,0.0],[2.35,1.0,0.0],[2.43630305493,0.950515173064,-1.041238559081],[2.96369694507,0.04948482693595,-1.041238559081],[3.05,-1.040834085586e-16,0.0],[3.2,-1.040834085586e-16,0.0],[3.35,-1.040834085586e-16,0.0],[3.43630305493,0.04948482693595,1.041238559081],[3.96369694507,0.950515173064,1.041238559081],[4.05,1.0,0.0],[4.2,1.0,0.0],[4.35,1.0,0.0],[4.43630305493,0.950515173064,-1.041238559081],[4.96369694507,0.04948482693595,-1.041238559081],[5.05,-1.040834085586e-16,0.0],[5.2,-1.040834085586e-16,0.0]],[[1.75,0.0,0.0],[1.83630305493,0.04948482693595,1.041238559081],[2.36369694507,0.950515173064,1.041238559081],[2.45,1.0,0.0],[2.6,1.0,0.0],[2.75,1.0,0.0],[2.83630305493,0.950515173064,-1.041238559081],[3.36369694507,0.04948482693595,-1.041238559081],[3.45,-1.040834085586e-16,0.0],[3.6,-1.040834085586e-16,0.0],[3.75,-1.040834085586e-16,0.0],[3.83630305493,0.04948482693595,1.041238559081],[4.36369694507,0.950515173064,1.041238559081],[4.45,1.0,0.0],[4.6,1.0,0.0],[4.75,1.0,0.0],[4.83630305493,0.950515173064,-1.041238559081],[5.36369694507,0.04948482693595,-1.041238559081],[5.45,-1.040834085586e-16,0.0],[5.6,-1.040834085586e-16,0.0]]]},{"p":[0.1,0.2,0.3,0.05,3],"arcs":[[0.1,0],[0.2318755034658,1.159377517329],[0.9273618495496,0],[0.05796887586644,-1.159377517329],[0.3,0]],"tangent":[0.2833108698455,0.1200179707903,0.6541722825386,0.9699955073024],"strands":[[[0.1,0.0,0.0],[0.2833108698455,0.1200179707903,1.159377517329],[0.6541722825386,0.9699955073024,1.159377517329],[0.7,1.0,0.0],[1.0,1.0,0.0],[1.3,1.0,0.0],[1.345827717461,0.9699955073024,-1.159377517329],[1.716689130155,0.1200179707903,-1.159377517329],[1.9,-4.163336342344e-17,0.0],[2.0,-4.163336342344e-17,0.0],[2.1,-4.163336342344e-17,0.0],[2.283310869845,0.1200179707903,1.159377517329],[2.654172282539,0.9699955073024,1.159377517329],[2.7,1.0,0.0],[3.0,1.0,0.0],[3.3,1.0,0.0],[3.345827717461,0.9699955073024,-1.159377517329],[3.716689130155,0.1200179707903,-1.159377517329],[3.9,-4.163336342344e-17,0.0],[4.0,-4.163336342344e-17,0.0]],[[0.7666666666667,0.0,0.0],[0.9499775365121,0.1200179707903,1.159377517329],[1.320838949205,0.9699955073024,1.159377517329],[1.366666666667,1.0,0.0],[1.666666666667,1.0,0.0],[1.966666666667,1.0,0.0],[2.012494384128,0.9699955073024,-1.159377517329],[2.383355796821,0.1200179707903,-1.159377517329],[2.566666666667,-4.163336342344e-17,0.0],[2.666666666667,-4.163336342344e-17,0.0],[2.766666666667,-4.163336342344e-17,0.0],[2.949977536512,0.1200179707903,1.159377517329],[3.320838949205,0.9699955073024,1.159377517329],[3.366666666667,1.0,0.0],[3.666666666667,1.0,0.0],[3.966666666667,1.0,0.0],[4.012494384128,0.9699955073024,-1.159377517329],[4.383355796821,0.1200179707903,-1.159377517329],[4.566666666667,-4.163336342344e-17,0.0],[4.666666666667,-4.163336342344e-17,0.0]],[[1.433333333333,0.0,0.0],[1.616644203179,0.1200179707903,1.159377517329],[1.987505615872,0.9699955073024,1.159377517329],[2.033333333333,1.0,0.0],[2.333333333333,1.0,0.0],[2.633333333333,1.0,0.0],[2.679161050795,0.9699955073024,-1.159377517329],[3.050022463488,0.1200179707903,-1.159377517329],[3.233333333333,-4.163336342344e-17,0.0],[3.333333333333,-4.163336342344e-17,0.0],[3.433333333333,-4.163336342344e-17,0.0],[3.616644203179,0.1200179707903,1.159377517329],[3.987505615872,0.9699955073024,1.159377517329],[4.033333333333,1.0,0.0],[4.333333333333,1.0,0.0],[4.633333333333,1.0,0.0],[4.679161050795,0.9699955073024,-1.159377517329],[5.050022463488,0.1200179707903,-1.159377517329],[5.233333333333,-4.163336342344e-17,0.0],[5.333333333333,-4.163336342344e-17,0.0]]]},{"p":[0,0.1,0.2,0.2,1],"arcs":[[0,0],[0.1004933493352,1.004933493352],[1.019803902719,0],[0.2009866986704,-1.004933493352],[0.2,0]],"tangent":[0.08441263114186,0.04638556440931,0.6311747377163,0.9072288711814],"strands":[[[0.0,0.0,0.0],[0.08441263114186,0.04638556440931,1.004933493352],[0.6311747377163,0.9072288711814,1.004933493352],[0.8,1.0,0.0],[1.0,1.0,0.0],[1.2,1.0,0.0],[1.368825262284,0.9072288711814,-1.004933493352],[1.915587368858,0.04638556440931,-1.004933493352],[2.0,4.163336342344e-17,0.0],[2.0,4.163336342344e-17,0.0],[2.0,4.163336342344e-17,0.0],[2.084412631142,0.04638556440931,1.004933493352],[2.631174737716,0.9072288711814,1.004933493352],[2.8,1.0,0.0],[3.0,1.0,0.0],[3.2,1.0,0.0],[3.368825262284,0.9072288711814,-1.004933493352],[3.915587368858,0.04638556440931,-1.004933493352],[4.0,4.163336342344e-17,0.0],[4.0,4.163336342344e-17,0.0]]]},{"p":[0.3,0,0.1,0,2],"arcs":[[0.3,0],[0.0,1.030376826524],[1.166190378969,0],[0.0,-1.030376826524],[0.1,0]],"tangent":[0.3,0.0,0.9,1.0],"strands":[[[0.3,0.0,0.0],[0.3,0.0,1.030376826524],[0.9,1.0,1.030376826524],[0.9,1.0,0.0],[1.0,1.0,0.0],[1.1,1.0,0.0],[1.1,1.0,-1.030376826524],[1.7,0.0,-1.030376826524],[1.7,0.0,0.0],[2.0,0.0,0.0],[2.3,0.0,0.0],[2.3,0.0,1.030376826524],[2.9,1.0,1.030376826524],[2.9,1.0,0.0],[3.0,1.0,0.0],[3.1,1.0,0.0],[3.1,1.0,-1.030376826524],[3.7,0.0,-1.030376826524],[3.7,0.0,0.0],[4.0,0.0,0.0]],[[1.3,0.0,0.0],[1.3,0.0,1.030376826524],[1.9,1.0,1.030376826524],[1.9,1.0,0.0],[2.0,1.0,0.0],[2.1,1.0,0.0],[2.1,1.0,-1.030376826524],[2.7,0.0,-1.030376826524],[2.7,0.0,0.0],[3.0,0.0,0.0],[3.3,0.0,0.0],[3.3,0.0,1.030376826524],[3.9,1.0,1.030376826524],[3.9,1.0,0.0],[4.0,1.0,0.0],[4.1,1.0,0.0],[4.1,1.0,-1.030376826524],[4.7,0.0,-1.030376826524],[4.7,0.0,0.0],[5.0,0.0,0.0]]]}],"kin":[[0,0,351.0411282101,361.0122628845,[0.0,-5.684341886081e-14]],[100,0,451.0411282101,374.5806552497,[100.0,0.0]],[20,40,373.2009991048,321.635881923,[20.0,40.0]],[-80,90,285.7533193489,282.6917071592,[-80.0,90.0]],[-150,-50,207.1505222828,437.7279203132,[-150.0,-50.0]],[120,180,504.486615979,216.7319878036,[120.0,180.0]],[-200,150,214.7472418784,292.425245284,[-196.2120509308,146.3231708455]],[60,-100,423.0169746194,464.9018911321,[60.0,-100.0]]],"evolvent":[[-2,9.272425633047,-6.246768995218],[0,4.776682445628,1.477601033307],[1.5,6.167846758121,6.573253864589]],"intersect":[3.191898682645,3.84860790413],"length":19.71238898038,"square":"only 0-dimensional arrays can be converted to Python scalars","circle":"only 0-dimensional arrays can be converted to Python scalars","poly":12.0,"calct":[[-2,0,0.0],[-1,0,0.5],[0,0,1.0],[1.5,1,0.25],[0,-1,0.5],[3,3,0.0]],"areas":[["square",[[10,0],[0,1.570796326795],[10,0],[0,1.570796326795],[10,0],[0,1.570796326795],[10,0],[0,1.570796326795]],100.0],["circle",[[25.13274122872,6.28318530718]],50.26548245744],["cw",[[25.13274122872,-6.28318530718]],-50.26548245744],["semi",[[12.56637061436,3.14159265359]],25.13274122872]]};

ok(Object.isFrozen(L.LINEAR_MESH_DEFAULTS) && Object.isFrozen(K.HINGE_KINEMATICS_DEFAULTS), "defaults are frozen");

let maxLinear = 0;
for (let ci = 0; ci < REF.linear.length; ci++) {
  const c = REF.linear[ci];
  const [l1, r1, l2, r2, strands] = c.p;
  const scale = ci === 0 ? 1 : 10;
  const o = { l1, r1, l2, r2, strands, scale, layers: 2 };
  const arcs = L.linearMeshArcs(o);
  let da = 0;
  for (let i = 0; i < 5; i++) for (let j = 0; j < 2; j++) da = Math.max(da, Math.abs(arcs[i][j] - c.arcs[i][j]));
  near(da, 0, "linear mesh arcs match Python, case " + ci);
  const out = [0, 0, 0, 0];
  const t = L.calcTangent(l1, r1, r1, 1 - l2, 1 - r2, r2, out);
  let dt = t === out ? 0 : 1;
  for (let i = 0; i < 4; i++) dt = Math.max(dt, Math.abs(t[i] - c.tangent[i]));
  near(dt, 0, "calcTangent matches Python, case " + ci);

  const expected = [];
  for (let layer = 0; layer < 2; layer++) {
    for (let k = 0; k < strands; k++) {
      for (let j = 0; j < 20; j++) {
        const idx = j % 10;
        const s = c.arcs[idx < 5 ? idx : 9 - idx];
        if (s[0] !== 0) expected.push([c.strands[k][j][0] * scale, c.strands[k][j][1] * scale, c.strands[k][j][2], (layer + 1) * 0.2]);
      }
    }
  }
  const pose = [0, 0, 0];
  let count = 0, err = 0, length = 0, bad = 0;
  for (const [s, a, ex] of L.linearMesh(o).arcs()) {
    stepPose(pose, s, a);
    if (!Number.isFinite(pose[0]) || !Number.isFinite(pose[1]) || !Number.isFinite(a)) bad++;
    if (ex.width > 0) {
      const e = expected[count++];
      if (!e) { err = Infinity; continue; }
      err = Math.max(err, Math.abs(pose[0] - e[0]), Math.abs(pose[1] - e[1]), angleDiff(pose[2], e[2]), Math.abs(ex.z - e[3]));
      length += s;
    }
  }
  ok(count === expected.length && bad === 0, "linear mesh segment count and finite output, case " + ci + " (" + count + "/" + expected.length + ")");
  near(err, 0, "linear mesh endpoints, headings and layers match Python, case " + ci);
  if (err > maxLinear) maxLinear = err;
  near(length, 4 * strands * 2 * scale * L.segmentsLength(arcs), "linear mesh total printed length, case " + ci, 1e-8);
}
log("max linear mesh difference " + maxLinear);

{
  const m = L.linearMesh({ layers: 2, repeats: 3 });
  const a = m.arcs(), b = L.linearMesh({ layers: 2, repeats: 3 }).arcs();
  let same = true, count = 0;
  for (;;) {
    const x = a.next(), y = b.next();
    if (x.done || y.done) { if (x.done !== y.done) same = false; break; }
    if (x.value[0] !== y.value[0] || x.value[1] !== y.value[1] || x.value[2].z !== y.value[2].z) same = false;
    count++;
  }
  ok(same && count > 0, "repeated linear mesh runs are identical");
  const lines = [];
  for (const l of gcodeLines(L.linearMesh())) lines.push(l);
  ok(lines.length > 100 && !lines.some((l) => /NaN|Infinity|undefined/.test(l)), "default linear mesh emits valid G-code");
  const zs = [];
  for (const [, , ex] of L.linearMesh().arcs()) if (!zs.includes(ex.z)) zs.push(ex.z);
  ok(zs.length === 5 && Math.abs(zs[0] - 0.2) < 1e-12 && Math.abs(zs[4] - 1) < 1e-12, "default linear mesh has five layers 0.2..1.0 mm");
  const st = gcodeStats(L.linearMesh());
  ok(st.filament > 0, "linear mesh extrudes filament");
  ok(L.linearMesh() instanceof L.LinearMesh, "linearMesh() factory");
  throws(() => L.linearMesh({ strands: 0 }), "reject zero strands");
  throws(() => L.linearMesh({ layers: 1.5 }), "reject fractional layers");
  throws(() => L.linearMesh({ r1: -1 }), "reject negative fillet");
  throws(() => L.linearMesh({ r1: 0.8, r2: 0.8 }), "reject overlapping fillets");
  throws(() => L.calcTangent(0, 0, 1, 0, 0, 1), "reject coincident tangent circles");
}

{
  near(L.segmentsLength([[10, 0], [3 * Math.PI / 2, Math.PI / 2], [5, 0]]), REF.length, "segmentsLength matches Python");
  near(L.polygonArea([[0, 0], [4, 0], [4, 3], [0, 3]]), REF.poly, "polygonArea matches Python");
  near(L.polygonArea([]), 0, "empty polygon area");
  for (const [name, chain, area] of REF.areas) near(L.segmentsArea(chain), area, "segmentsArea matches Python: " + name);
  let e = 0;
  for (const [x, y, v] of REF.calct) e = Math.max(e, Math.abs(L.trapezoidBlend(x, y, [-1.5, -0.5, 0.5, 2.5], [-1.5, -0.5, 0.5, 1.5]) - v));
  near(e, 0, "trapezoidBlend matches Python");
  near(L.trapezoidBlend(3), 1, "trapezoidBlend without bounds");
}

let maxKin = 0;
{
  const kin = K.hingeKinematics();
  const inv = [0, 0], fw = [0, 0];
  for (let i = 0; i < REF.kin.length; i++) {
    const [x, y, a, b, f] = REF.kin[i];
    const r = kin.inverse(x, y, inv);
    ok(r === inv, "inverse writes caller output " + i);
    const ei = Math.max(Math.abs(inv[0] - a), Math.abs(inv[1] - b));
    near(ei, 0, "inverse matches Python " + i);
    const q = kin.forward(a, b, 0, 0, fw);
    ok(q === fw, "forward writes caller output " + i);
    const ef = Math.max(Math.abs(fw[0] - f[0]), Math.abs(fw[1] - f[1]));
    near(ef, 0, "forward matches Python " + i, 1e-7);
    maxKin = Math.max(maxKin, ei, ef);
    if (i === 6) {
      // The Python solver itself returns another point for (-200, 150); matching it is checked above.
      ok(Math.hypot(fw[0] - x, fw[1] - y) > 1, "reference case 6 documents the Python forward solver limitation");
    } else {
      near(Math.hypot(fw[0] - x, fw[1] - y), 0, "forward round trip " + i, 1e-5);
      ok(kin.converged && kin.iterations >= 1 && kin.iterations <= 10, "forward convergence reported " + i);
    }
  }
  for (const [t, x, y] of REF.evolvent) {
    const p = K.evolvent(t, 0.3, 5);
    near(Math.hypot(p[0] - x, p[1] - y), 0, "evolvent matches Python t=" + t);
  }
  const p = K.intersectCircles(0, 0, 5, 6, 1, 4);
  near(Math.hypot(p[0] - REF.intersect[0], p[1] - REF.intersect[1]), 0, "intersectCircles matches Python");
  near(K.triangleCosine(5, 3, 4), 0, "triangleCosine of right triangle");
  near(kin.a.cableAngle(kin.a.r * Math.PI), Math.PI, "cableAngle");

  let shared = true, first = null, count = 0, err = 0;
  for (const row of K.streamInverse(kin, [[0, 0], [20, 40], [-80, 90]], 4)) {
    if (!first) first = row; else if (first !== row) shared = false;
    err = Math.max(err, Math.abs(row[2] - kin.a.cablePosition(row[0], row[1])), Math.abs(row[3] - kin.b.cablePosition(row[0], row[1])));
    count++;
  }
  ok(shared && count === 9 && err === 0, "streamInverse streams reused rows");

  const an = K.anchorKinematics();
  near(an.a.cx, -350, "anchor x");
  near(an.a.cy, 60 / (2 * Math.PI), "anchor x capstan offset");
  near(an.b.r, -60 / (2 * Math.PI), "anchor y capstan radius sign");
  an.inverse(20, 30, inv);
  an.forward(inv[0], inv[1], 0, 0, fw, 50);
  near(Math.hypot(fw[0] - 20, fw[1] - 30), 0, "anchor kinematics round trip", 1e-5);
  ok(an.stepperPosition(0, 20, 30) === inv[0] && an.stepperPosition(1, 20, 30) === inv[1], "stepperPosition equals inverse");

  throws(() => kin.inverse(kin.a.cx, kin.a.cy), "reject point inside capstan");
  throws(() => new K.CableCapstan(1, 2, 0, 0), "reject zero capstan radius");
  throws(() => K.intersectCircles(0, 0, 1, 10, 0, 1), "reject nonintersecting circles");
  throws(() => kin.forward(NaN, 0), "reject nonfinite cable position");
  throws(() => K.anchorKinematics(0, 350), "reject zero anchor");
}
log("max kinematics difference " + maxKin);

{
  for (const [name, mod] of [["linear-mesh", L], ["hinge-kinematics", K]]) {
    ok(siteHas(name), "site exposes " + name);
    const bag = siteGet(name);
    let all = !!bag;
    for (const key of Object.keys(mod)) if (!siteHas(name + "/" + key) || bag[key] !== mod[key]) all = false;
    ok(all, "site bag and paths export every member of " + name);
  }
  if (typeof process !== "undefined") {
    const { DrawingRepl, EXAMPLES, API_HELP } = await import("../../es6/drawing-repl.js");
    ok(typeof EXAMPLES["Examples/PrinterTests/linearMesh"] === "string", "EXAMPLES includes Examples/PrinterTests/linearMesh");
    ok(API_HELP.includes("load('linear-mesh')") && API_HELP.includes("load('hinge-kinematics')"), "API_HELP documents new modules");
    const repl = new DrawingRepl();
    repl.consumeResult = false;
    await repl.run(EXAMPLES["Examples/PrinterTests/linearMesh"], { scriptName: "Examples/PrinterTests/linearMesh" });
    ok(repl.result && repl.result.name === "linear-mesh" && typeof repl.result.print3D === "function", "Examples/PrinterTests/linearMesh loads & exposes print3D");
    const repl2 = new DrawingRepl();
    repl2.consumeResult = false;
    await repl2.run(
      "const { hingeKinematics } = await load('hinge-kinematics'); const p = hingeKinematics().inverse(0, 0);" +
      "return { name: 'kinTest', ok: p.length === 2 && Number.isFinite(p[0]), info: () => 'ok' };",
      { scriptName: "kinTest" });
    ok(repl2.result && repl2.result.ok, "REPL load('hinge-kinematics') works");
  }
}

log((fails === 0 ? "PASS " : "FAIL ") + n + " checks" + (fails ? " (" + fails + " failed)" : ""));
if (fails > 0) throw new Error("test-linear-mesh failed: " + fails + " failures");
