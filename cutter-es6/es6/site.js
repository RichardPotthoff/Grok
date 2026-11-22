/**
 * Built-in (site) modules. Read-only.
 * load() checks the user store first, then this map.
 * A user script with the same path shadows the site version.
 */

import { ataSigned, ataBest } from "./ata.js";
import {
  intersectCircleCircle,
  intersectCircleLine,
  intersectLineLine,
  intersect,
} from "./intersect.js";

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
  "ataBest(from, to, radii) — tries sign combinations, minimal total |Δθ|");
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

export function siteHas(key) {
  return site.has(key);
}

export function siteGet(key) {
  return site.get(key);
}

export function siteList() {
  return [...site.keys()].sort();
}
