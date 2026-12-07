#!/usr/bin/env python3
"""v92 test fixtures: split the app's SPINE_PRINT_SCRIPT example (es6/drawing-repl.js) into a device library
script (duck.js: the duck outline, store("outline", duck)) and a job that loads it (await load("duck/outline")),
plus the JSON bodies for POST /job. Usage: job-fixtures.py OUTDIR"""
import json, os, sys
here = os.path.dirname(os.path.abspath(__file__))
src = open(os.path.join(here, "..", "..", "es6", "drawing-repl.js"), encoding="utf-8").read()
k = "export const SPINE_PRINT_SCRIPT = `"
i = src.index(k) + len(k)
spine = src[i:src.index("`;", i)]
a = spine.index("// the cutter outline: duck")
b = spine.index("\n", spine.index("const duck = scale(")) + 1
lib = spine[:b] + 'store("outline", duck);\nprint("duck library: area", Math.abs(duck.area()).toFixed(0));\n'
job = spine[:a] + 'const duck = await load("duck/outline");\n' + spine[b:]
out = sys.argv[1]
w = lambda n, s: open(os.path.join(out, n), "w", encoding="utf-8").write(s)
w("duck.js", lib)
w("job-lib.json", json.dumps({"name": "duck via device library", "script": job, "printer": {"filamentDiameter": 1.75}, "mode": "paced"}))
w("job-full.json", json.dumps({"name": "spine example", "script": spine, "start": False}))
w("job-syntax.json", json.dumps({"name": "bad", "script": "const a = 1;\nconst b = ;\n"}))
w("job-runtime.json", json.dumps({"name": "oops", "script": "print(1)\n\n\nnull.x\n"}))
w("job-nothing.json", json.dumps({"name": "quiet", "script": "print('hello')\n"}))
w("big.js", "//" + "x" * 33000 + "\n")
