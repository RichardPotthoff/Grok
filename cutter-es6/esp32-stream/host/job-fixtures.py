#!/usr/bin/env python3
"""v92 test fixtures: split the app's SPINE_PRINT_SCRIPT example (es6/drawing-repl.js) into a device library
script (duck.js: the duck outline, return { outline: duck }) and a job that loads it (v107l: await load("duck")),
plus the JSON bodies for POST /job.
v116: also job-spiral.json, job-cap.json and job-handle.json (compact spiral / scriber jobs). Usage: job-fixtures.py OUTDIR"""
import json, os, sys
here = os.path.dirname(os.path.abspath(__file__))
# v116: SPINE_PRINT_SCRIPT left es6/drawing-repl.js in the v108i Examples reorg; keep the same text here
# so duck.js and the duck jobs stay byte-identical to the earlier fixtures.
SPINE_PRINT_SCRIPT = """// Duck cookie cutter: the spine, then the blade on top of it (v107: placeat placement).
// Every brick of every layer is one bead along the outline, offset by the brick's x
// (ramp in, one lap, complementary ramp + wipe; the seam moves on per bead). After the
// last bead the nozzle follows the outline at z = hs to its start, where the blade
// (a helix on the outline) begins: cookieCutter = stack(spine, blade).
// The script only DEFINES the job; the app / the board call print3D(p) etc.
// Reuse: const { DuckCutter } = await load("Examples/duckCookieCutter") in your own script
// (DuckCutter({area}) is a printable block whose start pose is the cookie centroid: placeat([x, y, θ], cutter)).
const { seq, seg, biarc, scale, placeat, deg } = await load("blocks");
const { cookieCutter, brickPreview, printInfo } = await load("brickwork");

// the cutter outline: duck (closed, CCW)
const duckData = [
  [94 / 6, 94 * deg], [5, -90 * deg], [5, 20 * deg], [3, 170 * deg],
  [2, -20 * deg], [3, -90 * deg], [15, 220 * deg], [5.4, -135 * deg],
  [13.297, 25 * deg], [3, -80 * deg], [4, 160 * deg],
];
const open = seq(...duckData.map((s) => seg(...s)));
const closed = seq(open, biarc(open.interface(), [0, 0, 0]));
const duck = scale(closed, Math.sqrt(2000 / Math.abs(closed.area()))); // 2000 mm² = 20 cm²

// parametric cutter: area = cookie area in mm² (2000 mm² = 20 cm²), hs = spine height,
// H = blade height, hl = layer height; see help("brickwork/cookieCutter")
const DuckCutter = (o = {}) => cookieCutter(duck, { area: 2000, ...o });
const cutter = DuckCutter({ area: 2000, hs: 5, H: 10, hl: 0.2 });

// plate placement: the cookie centroid at the centre of the 200 mm plate
const job = placeat([100, 100, 0], cutter);

return {
  name: "cutter",
  DuckCutter,
  duckOutline: duck,
  block: cutter,
  printer: { tol: 0.02, nominalWidth: 0.75, nominalSpeed: 20, maxSpeed: 30 },
  print3D: (p) => job,
  render3D: (ui, p) => ui.show3D(job, p),
  render2D: (ui) => {
    ui.show(cutter.outline, { name: "duck", stroke: "ink" });
    ui.show(brickPreview(cutter.cross, cutter.opts), { width: 0.05 });
  },
  info: (p) => printInfo(job, p),
};
"""
spine = SPINE_PRINT_SCRIPT
a = spine.index("// the cutter outline: duck")
b = spine.index("\n", spine.index("const duck = scale(")) + 1
lib = spine[:b] + 'print("duck library: area", Math.abs(duck.area()).toFixed(0));\nreturn { outline: duck };\n'
job = spine[:a] + 'const { outline: duck } = await load("duck");\n' + spine[b:]
out = sys.argv[1]
w = lambda n, s: open(os.path.join(out, n), "w", encoding="utf-8").write(s)
w("duck.js", lib)
w("job-lib.json", json.dumps({"name": "duck via device library", "script": job, "printer": {"filamentDiameter": 1.75}, "mode": "paced"}))
w("job-full.json", json.dumps({"name": "spine example", "script": spine, "start": False}))
w("job-syntax.json", json.dumps({"name": "bad", "script": "const a = 1;\nconst b = ;\n"}))
w("job-runtime.json", json.dumps({"name": "oops", "script": "print(1)\n\n\nnull.x\n"}))
w("job-nothing.json", json.dumps({"name": "quiet", "script": "print('hello')\n"}))
w("big.js", "//" + "x" * 33000 + "\n")

# v116: compact jobs for the new spiral / scriber blocks. Each script is well under 2.5 KB, so
# compileNeed(chars) = 12288 + 19 * chars stays far below the ESP32 free heap.
PRINTER = {"tol": 0.05, "nominalWidth": 0.7, "nominalSpeed": 20, "maxSpeed": 30}
RET = ('\nreturn {\n  print3D: () => placeat([100, 100, 0], part),\n'
       '  printer: { tol: 0.05, nominalWidth: 0.7, nominalSpeed: 20, maxSpeed: 30 },\n};\n')
COOL = "cooling: { speed: 20, minSpeed: 6, kCool: 0.038 }"  # v118 default kCool

spiral = """// v116 smoke: 3-layer spiralDisk + 3-layer conical annulus
const { spiralDisk, annulus } = await load("spoke");
const { placeat, stack } = await load("blocks");
const part = stack(
  spiralDisk({ R: 10, layers: 3, hl: 0.2, z0: 0, w: 0.85, %s }),
  annulus({ R: 10, rTop: 9.4, rIn: 4, layers: 3, hl: 0.2, z0: 0.6, w: 0.85, %s }),
);
""" % (COOL, COOL) + RET

# snippet-style scriberCap (v118: blade r 4 matches handle storage plastic ID 4.5; v117a: rCapBot 12, rCapTop 10, bodyH 6.5, morphBot 1.5, morphTop 3, wi 0.50, profiledHelix, cooling: true): spiralDisk base + bulged hex profiledSpokeMesh + tapered annulus + helix blade
cap = """// v116 smoke: scriberCap (v115 4-part cap)
const {
  profiledSpokeMesh, profiledHelix, spiralDisk, annulus,
  fourierProfile, smoothstep, lerp,
} = await load("spoke");
const { placeat, stack } = await load("blocks");
const part = stack(
  spiralDisk({ R: 12, layers: 5, hl: 0.2, z0: 0, w: 0.85, chamferBottom: 1, cooling: true }),
  profiledSpokeMesh({
    H: 6.5, hl: 0.2, z0: 1, n: 18, m: 5, wo: 0.85, wi: 0.5, autoWidth: true, cooling: true,
    rOuter: fourierProfile({
      base: (z) => 12.075 + (11.575 - 12.075) * (1 - smoothstep(1, 2.5, z)) + (9.58706 - 12.075) * (1 - (1 - smoothstep(4.5, 7.5, z))),
      harmonics: [
        { k: 6, amp: (z) => -0.7 * smoothstep(1, 2.5, z) * (1 - smoothstep(4.5, 7.5, z)) },
        { k: 12, amp: (z) => 0.126 * smoothstep(1, 2.5, z) * (1 - smoothstep(4.5, 7.5, z)) },
      ],
    }),
    rInner: 3.15,
  }),
  annulus({ R: 10.0005, rTop: 9.40049, rIn: 2.9, layers: 3, hl: 0.2, z0: 7.5, w: 0.85, cooling: true }),
  profiledHelix({ r: 4, w: 1, wTop: 0.5, H: 11, hl: 0.2, z0: 8.1, cooling: true }),
);
""" + RET

# snippet-style scriberHandle (v118: bore radii are plastic IDs, centerline + wi/2; v118d: bell detent from z=7.5 over 3.5 mm, depth 0.4): annulus base + hex profiledSpokeMesh + flush conical annulus collar
handle = """// v116 smoke: scriberHandle (v115, compile only)
const {
  profiledSpokeMesh, annulus,
  fourierProfile, smoothstep, lerp,
} = await load("spoke");
const { placeat, stack } = await load("blocks");
const part = stack(
  annulus({ R: 9.59329, rIn: 4.85316, layers: 3, hl: 0.2, z0: 0, w: 0.85, chamferBottom: 0.4, cooling: true }),
  profiledSpokeMesh({
    H: 78.4, hl: 0.2, z0: 0.6, n: 18, m: 5, wo: 0.85, wi: 0.55, autoWidth: true, cooling: true,
    rOuter: fourierProfile({
      base: (z) => lerp(9.5 * (1 - 0.03 * (1 - smoothstep(0, 12.8, z))), 6, smoothstep(60.184, 79, z)) + Math.sin(Math.PI * smoothstep(0, 69.592, z)) * 0.475 - Math.max(0, 0.4 - z),
      harmonics: [
        { k: 6, amp: (z) => -0.55 * smoothstep(4.8, 12, z) * (1 - smoothstep(54.5392, 70.5328, z)) },
        { k: 12, amp: (z) => 0.099 * smoothstep(4.8, 12, z) * (1 - smoothstep(54.5392, 70.5328, z)) },
      ],
    }),
    rInner: (_phi, z) => lerp(4.69446, 3.425, smoothstep(65.5, 67, z)) + 0.8 * Math.max(0, 1 - z / 2) + 0.4 * 0.5 * (1 - Math.cos(2 * Math.PI * ((z > 7.5 && z < 11) ? (z - 7.5) / 3.5 : 0))),
  }),
  annulus({ R: 6.25, rTop: 5.4, rIn: 4, layers: 30, hl: 0.2, z0: 79, w: 0.65, cooling: true }),
);
""" + RET

# v118e: execute retained built-ins during the compile-only smoke job (no extra board restart)
spiral = """if (Math.pow(2, 3) !== 8 || Math.cbrt(27) !== 3) throw new Error("Math.pow / Math.cbrt smoke check failed");
""" + spiral
w("job-spiral.json", json.dumps({"name": "spiralDisk + conical annulus", "script": spiral, "start": False}))
w("job-cap.json", json.dumps({"name": "scriberCap", "script": cap, "printer": {"filamentDiameter": 1.75}, "mode": "paced"}))
w("job-handle.json", json.dumps({"name": "scriberHandle", "script": handle, "start": False}))

# v118g: default Tripod, compile only
tripod = """// v118g smoke: default Hingebot Tripod (compile only)
const { tripod } = await load("tripod");
const { placeat } = await load("blocks");
const part = tripod();
return { print3D: () => placeat([100, 100, 0], part) };
"""
w("job-tripod.json", json.dumps({"name": "tripod", "script": tripod, "start": False}))

# v118j: default Capstan example, loaded from the board's built-in Examples
w("job-capstan.json", json.dumps({"name": "Examples/PowerTransmission/capstan", "script": 'return await load("Examples/PowerTransmission/capstan");', "mode": "paced", "printer": {"filamentDiameter": 1.75}}))
