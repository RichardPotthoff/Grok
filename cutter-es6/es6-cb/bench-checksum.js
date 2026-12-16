// Reference checksums for ../esp32-bench (same Hasher): node bench-checksum.js   (xst: run-xs.sh style wrapper)
import { gcodeTo } from "./bench-drains.js";
import { print, Hasher } from "./bench-util.js";
for (const kind of ["gen", "ring"]) {
  const h = new Hasher();
  gcodeTo("duck", kind, (l) => h.add(l));
  print(`checksum ${kind}: fnv1a32=${h.hex()} lines=${h.lines} yields=${h.yields} bytes=${h.bytes}`);
}
