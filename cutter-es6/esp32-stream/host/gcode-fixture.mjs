#!/usr/bin/env node
// v94: write the app's spine example as G-code (what "Send G-code" uploads; V8 bytes, checksum 6b7c6f19, 35084 lines)
//   node host/gcode-fixture.mjs out.gcode
import { writeFileSync } from "node:fs";
import { DrawingRepl, SPINE_PRINT_SCRIPT } from "../../es6/drawing-repl.js";
import { printerDefaults, gcodeLines } from "../../es6/gcode.js";
import { makeJobRunner } from "../job-runner.js";

const r = await makeJobRunner({ DrawingRepl, printerDefaults, log: () => {} }).run({ script: SPINE_PRINT_SCRIPT });
if (!r.ok) throw new Error(JSON.stringify(r.error));
const parts = [];
for (const line of gcodeLines(r.block, r.printer)) parts.push(line + "\n");
writeFileSync(process.argv[2], parts.join(""));
