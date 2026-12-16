// Print the full G-code of a case: node bench-gcode.js duck gen > duck.gen.gcode   (kind gen | ring)
import { gcodeTo } from "./bench-drains.js";
import { print, args } from "./bench-util.js";
gcodeTo(args[0] || "duck", args[1] || "gen", print);
