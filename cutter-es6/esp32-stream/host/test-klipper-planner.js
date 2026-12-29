// K5b: minimum_cruise_ratio compared with Klipper toolhead.py.
import { TrapezoidPlanner } from "../../es6/klipper-host.js";
import { plannerVectors } from "./klipper-planner-vectors.js";
const log = typeof print === "function" ? print : console.log;
let n = 0, fails = 0;
function ok(c, m) { if (c) n++; else { fails++; if (fails < 30) log("FAIL: " + m); } }
function near(a, b, m) { ok(Number.isFinite(a) && Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b)), m + " (" + a + " vs " + b + ")"); }

for (let k = 0; k < plannerVectors.length; k++) {
  const v = plannerVectors[k];
  const p = new TrapezoidPlanner({ maxVelocity: 100, maxAccel: 1000, minimum_cruise_ratio: v.ratio });
  for (const m of v.moves) p.add(m[0], m[1], m[2], 0, m[3]);
  ok(p.plan(false) === v.moves.length, "flush count");
  for (let i = 0; i < v.expected.length; i++) {
    const m = p.front(), e = v.expected[i];
    const a = [m.startV, m.cruiseV, m.endV, m.accelT, m.cruiseT, m.decelT];
    let same = true;
    for (let j = 0; j < 6; j++) if (!(Math.abs(a[j] - e[j]) <= 1e-6 * Math.max(1, Math.abs(e[j])))) same = false;
    ok(same, "Klipper vector " + k + " move " + i + ": " + a.join(",") + " vs " + e.join(","));
    near(m.accelD + m.cruiseD + m.decelD, m.d, "profile distance");
    p.pop();
  }
}

{
  let previousDuration = 0;
  for (const ratio of [0, 0.25, 0.5, 0.75]) {
    const p = new TrapezoidPlanner({ maxVelocity: 300, maxAccel: 1000, minimumCruiseRatio: ratio });
    p.add(20, 0, 0, 0, 200); p.plan();
    const m = p.front();
    near(m.cruiseV, Math.sqrt(20000 * (1 - ratio)), "single move peak");
    near(m.cruiseD / 20, ratio, "cruise fraction");
    ok(m.duration >= previousDuration, "higher ratio takes longer");
    previousDuration = m.duration;
  }
  ok(new TrapezoidPlanner().minimumCruiseRatio === 0.5, "Klipper default minimum_cruise_ratio");
  for (const ratio of [-0.1, 1, NaN]) {
    let threw = false;
    try { new TrapezoidPlanner({ minimumCruiseRatio: ratio }); } catch (e) { threw = true; }
    ok(threw, "invalid ratio rejected");
  }
}
{
  const p = new TrapezoidPlanner({ lookahead: 4, minimumCruiseRatio: 0.5 });
  let previous = 0, count = 0;
  function drain(lazy) {
    p.plan(lazy);
    while (p.ready) {
      const m = p.front();
      near(m.startV, previous, "lookahead continuity");
      previous = m.endV; count++;
      p.pop();
    }
  }
  for (let i = 1; i <= 40; i++) {
    if (p.count === p.capacity) drain(true);
    p.add(i * 2, Math.sin(i * 0.2), 0, 0, 30 + (i % 5) * 10);
  }
  drain(false);
  ok(count === 40, "all lookahead moves emitted");
  near(previous, 0, "final stop");
}
log((fails ? "FAIL" : "PASS") + " test-klipper-planner: " + n + " checks, " + fails + " failures");
if (fails) throw new Error("test-klipper-planner failed");
