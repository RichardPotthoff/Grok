/**
 * Small orbit viewer for a toolpath tube.
 *
 * Shaders: "phong" (default) or "flat" (directional / axis-colored normals).
 * Optional 200×200 build plate at z=0 with a 10 mm grid. The plate is not
 * included in the camera fit. The grid is equally visible from above and
 * below. Center lines (x=100, y=100) carry 1/5/10 mm ruler ticks.
 */

import * as M4 from "./m4.js";
import { GcodePlayer } from "./printer-sim.js";
import { tubeMesh } from "./gcode.js";

const DEG = Math.PI / 180;
// v102: Z clip on/off; inside (cut) faces fade from top RGBA at the clip plane to bottom RGBA Δz below.
const CLIP_DEFAULTS = { top: [0.878, 0.478, 0.22, 1], bot: [0.878, 0.478, 0.22, 1], dz: 0.2 };
function clipRgba(v, fallback) {
  if (!Array.isArray(v) || v.length < 4) return fallback.slice();
  const c = v.slice(0, 4).map(Number);
  if (!c.every(Number.isFinite)) return fallback.slice();
  return c.map((x) => Math.max(0, Math.min(1, x)));
}

const VS_FLAT = `
attribute vec3 a_position;
attribute vec3 a_normal;
uniform mat4 u_matrix;
varying vec4 v_color;
varying float v_z;
void main() {
  gl_Position = u_matrix * vec4(a_position, 1.0);
  v_z = a_position.z;
  float wxp = max(a_normal.x, 0.0);
  float wxn = max(-a_normal.x, 0.0);
  float wyp = max(a_normal.y, 0.0);
  float wyn = max(-a_normal.y, 0.0);
  float wzp = max(a_normal.z, 0.0);
  float wzn = max(-a_normal.z, 0.0);
  v_color = vec4(0.10, 0.09, 0.08, 1.0);
  v_color.xyz += wxp*wxp * vec3(0.92, 0.82, 0.62);
  v_color.xyz += wxn*wxn * vec3(0.35, 0.62, 0.60);
  v_color.xyz += wyp*wyp * vec3(0.70, 0.78, 0.58);
  v_color.xyz += wyn*wyn * vec3(0.45, 0.38, 0.32);
  v_color.xyz += wzp*wzp * vec3(0.55, 0.70, 0.86);
  v_color.xyz += wzn*wzn * vec3(0.78, 0.72, 0.40);
}
`;

const FS_FLAT = `
// v102: Z clip (plane parallel to the build plate). Inside (cut) faces are back-facing:
// tubeMesh (gcode.js loft) winds its faces CCW outward.
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform int u_clipOn;
uniform float u_clipZ;
uniform float u_clipDz;
uniform vec4 u_clipTop;
uniform vec4 u_clipBot;
varying vec4 v_color;
varying highp float v_z;
void main() {
  if (u_clipOn != 0) {
    if (v_z > u_clipZ) discard;
    if (!gl_FrontFacing) {
      float t = clamp((u_clipZ - v_z) / max(u_clipDz, 0.001), 0.0, 1.0);
      vec4 ic = mix(u_clipTop, u_clipBot, t);
      if (ic.a < 0.005) discard;
      gl_FragColor = ic;
      return;
    }
  }
  gl_FragColor = vec4(v_color.xyz, 1.0);
}
`;

const VS_PHONG = `
attribute vec3 a_position;
attribute vec3 a_normal;
uniform mat4 u_matrix;
uniform mat3 u_normalMatrix;
varying vec3 v_normal;
varying vec3 v_pos;
void main() {
  gl_Position = u_matrix * vec4(a_position, 1.0);
  v_pos = a_position;
  v_normal = normalize(u_normalMatrix * a_normal);
}
`;

const FS_PHONG = `
// v102: Z clip (plane parallel to the build plate). Inside (cut) faces are back-facing:
// tubeMesh (gcode.js loft) winds its faces CCW outward.
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform int u_clipOn;
uniform float u_clipZ;
uniform float u_clipDz;
uniform vec4 u_clipTop;
uniform vec4 u_clipBot;
varying vec3 v_normal;
varying highp vec3 v_pos;
uniform vec3 u_viewPos;
void main() {
  vec3 N = normalize(v_normal);
  vec3 V = normalize(u_viewPos - v_pos);

  vec3 diff = vec3(0.0);
  diff += max(N.x, 0.0) * vec3(0.55, 0.48, 0.38);
  diff += max(-N.x, 0.0) * vec3(0.25, 0.38, 0.36);
  diff += max(N.y, 0.0) * vec3(0.42, 0.46, 0.36);
  diff += max(-N.y, 0.0) * vec3(0.30, 0.26, 0.22);
  diff += max(N.z, 0.0) * vec3(0.38, 0.46, 0.52);
  diff += max(-N.z, 0.0) * vec3(0.48, 0.44, 0.28);

  // v108k: specular light mirrored across the build plate (z = -0.8), so vertical walls catch
  // highlights when viewed from above, as they did from below. Diffuse / normal colours unchanged.
  vec3 L = normalize(vec3(0.3, 0.4, -0.8) + 0.5 * V);
  vec3 R = reflect(-L, N);
  float spec = pow(max(dot(R, V), 0.0), 24.0);

  vec3 ambient = vec3(0.16, 0.14, 0.12);
  vec3 color = ambient + diff + spec * vec3(0.45, 0.42, 0.38);
  if (u_clipOn != 0) {
    if (v_pos.z > u_clipZ) discard;
    if (!gl_FrontFacing) {
      float t = clamp((u_clipZ - v_pos.z) / max(u_clipDz, 0.001), 0.0, 1.0);
      vec4 ic = mix(u_clipTop, u_clipBot, t);
      if (ic.a < 0.005) discard;
      gl_FragColor = ic;
      return;
    }
  }
  gl_FragColor = vec4(color, 1.0);
}
`;

// Simple colored lines for the build plate, nozzle, and v108h "lines" LOD (with optional Z clip).
const VS_LINE = `
attribute vec3 a_position;
attribute vec3 a_color;
uniform mat4 u_matrix;
varying vec3 v_color;
varying float v_z;
void main() {
  gl_Position = u_matrix * vec4(a_position, 1.0);
  v_color = a_color;
  v_z = a_position.z;
}
`;

const FS_LINE = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec3 v_color;
varying highp float v_z;
uniform float u_alpha;
uniform int u_clipOn;
uniform float u_clipZ;
void main() {
  if (u_clipOn != 0 && v_z > u_clipZ) discard;
  gl_FragColor = vec4(v_color, u_alpha);
}
`;


// v108f: camera basis for azimuth / elevation. The eye is at target + dist * dir, dir = (cos el cos az, cos el sin az, sin el).
// right / up are the analytic spherical basis (same as the rows of M4.camMat): unit length and orthogonal for every
// elevation, also straight down / up (el = +-90 deg), so there is no gimbal lock. Default view: from the south (-y),
// slightly from the right and above, as you look into a 3D printer (+x right, +y away).
export const DEFAULT_AZIM = -80 * DEG;
export const DEFAULT_ELEV = 28 * DEG;
export function cameraBasis(azim, elev) {
  const s = Math.sin(azim), c = Math.cos(azim), se = Math.sin(elev), ce = Math.cos(elev);
  return { dir: [c * ce, s * ce, se], right: [-s, c, 0], up: [-c * se, -s * se, ce] };
}

export class PathView {
  constructor(canvas) {
    this.canvas = canvas;
    this.gl = canvas.getContext("webgl", { antialias: true, alpha: false });
    this.camera = { fov: 30 * DEG, target: [0, 0, 0], azim: DEFAULT_AZIM, elev: DEFAULT_ELEV, dist: 80 }; // v108f: from the south
    this.mesh = null;
    this.shader = "phong";
    this.showPlate = true;
    this.clipOn = false;
    this.clipZ = null;
    this.clipTop = CLIP_DEFAULTS.top.slice();
    this.clipBot = CLIP_DEFAULTS.bot.slice();
    this.clipDz = CLIP_DEFAULTS.dz;
    this.zMin = 0;
    this.zMax = 0;
    this.span = 10;
    this.drawCount = null; // v103 Print Sim: indices to draw (null = the whole mesh)
    this.nozzle = null;    // v103 Print Sim: { x, y, z } of the nozzle cone, null = none
    this._progs = {};
    this._plate = null;
    if (!this.gl) return;
    this._init();
    this._bind();
    this.draw();
  }

  setMesh(mesh) {
    const same = !!mesh && mesh === this.mesh;
    const hasTris = !!(mesh && mesh.indices && mesh.indices.length);
    const hasLines = !!(mesh && ((mesh.kind === "lines" && mesh.count > 0) || (mesh.lines && mesh.lineCount > 0)));
    this.mesh = hasTris || hasLines ? mesh : null;
    if (!same) { this.drawCount = null; this.nozzle = null; this.clipZ = null; } // v107e: a new mesh puts the Z clip back on top
    if (!this.mesh) { this.zMin = 0; this.zMax = 0; }
    if (!this.gl) return;
    const gl = this.gl;
    if (this.mesh) {
      if (hasTris) {
        gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
        gl.bufferData(gl.ARRAY_BUFFER, this.mesh.vertices, gl.STATIC_DRAW);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, this.mesh.indices, gl.STATIC_DRAW);
      }
      if (hasLines) {
        const lv = this.mesh.kind === "lines" ? this.mesh.vertices : this.mesh.lines;
        gl.bindBuffer(gl.ARRAY_BUFFER, this.lineVbo);
        gl.bufferData(gl.ARRAY_BUFFER, lv, gl.STATIC_DRAW);
      }
      this._fit();
    }
    if (this.clipOn && this.mesh && (this.clipZ == null || this.clipZ > this.zMax)) this.clipZ = this.zMax;
    this._clipChanged();
    if (this.onMesh) this.onMesh();
  }

  /** v103 Print Sim: s = { count, nozzle: {x, y, z} } or null (back to the whole mesh, no nozzle). */
  setSim(s) {
    this.drawCount = s && s.count != null ? s.count : null;
    this.nozzle = s && s.nozzle ? s.nozzle : null;
    this.draw();
  }

  /** v102: c = { on, z, top: [r,g,b,a], bot: [r,g,b,a], dz }; undefined fields stay as they are. */
  setClip(c = {}) {
    if (c.on !== undefined) this.clipOn = !!c.on;
    if (c.z !== undefined) this.clipZ = c.z == null || !Number.isFinite(+c.z) ? null : +c.z;
    if (c.top !== undefined) this.clipTop = clipRgba(c.top, this.clipTop);
    if (c.bot !== undefined) this.clipBot = clipRgba(c.bot, this.clipBot);
    if (c.dz !== undefined && +c.dz > 0) this.clipDz = +c.dz;
    // Turning clipping on, or a new mesh: an unset or too high clipZ goes to the top.
    // (only once a mesh is loaded: with no mesh zMax is 0 and clipZ stays unset = top)
    if (this.mesh && this.clipOn && (this.clipZ == null || this.clipZ > this.zMax)) this.clipZ = this.zMax;
    this._clipChanged();
  }

  _clipChanged() {
    if (this.onClip) this.onClip();
    this.draw();
  }

  setShader(name) {
    this.shader = name === "flat" ? "flat" : "phong";
    this.draw();
  }

  setShowPlate(on) {
    this.showPlate = !!on;
    this.draw();
  }

  _fit() {
    // Fit to the path mesh only — the build plate is ignored.
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    const scan = (v) => {
      if (!v) return;
      for (let i = 0; i < v.length; i += 6) {
        const x = v[i], y = v[i + 1], z = v[i + 2];
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (z < minZ) minZ = z;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (z > maxZ) maxZ = z;
      }
    };
    scan(this.mesh.vertices);
    if (this.mesh.lines) scan(this.mesh.lines);
    if (!Number.isFinite(minX)) { minX = minY = minZ = 0; maxX = maxY = maxZ = 10; }
    this.camera.target = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
    this.zMin = minZ;
    this.zMax = maxZ;
    const span = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 10);
    this.span = span;
    this.camera.dist = span * 2.4;
  }

  _init() {
    const gl = this.gl;
    this._progs.flat = this._makeProg(VS_FLAT, FS_FLAT);
    this._progs.phong = this._makeProg(VS_PHONG, FS_PHONG);
    this._progs.line = this._makeProg(VS_LINE, FS_LINE);
    this.vbo = gl.createBuffer();
    this.ibo = gl.createBuffer();
    this.lineVbo = gl.createBuffer();
    this.nozVbo = gl.createBuffer();
    this._plate = buildPlate();
    this.plateVbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.plateVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this._plate.vertices, gl.STATIC_DRAW);
  }

  _makeProg(vsSrc, fsSrc) {
    const gl = this.gl;
    const vs = compile(gl, gl.VERTEX_SHADER, vsSrc);
    const fs = compile(gl, gl.FRAGMENT_SHADER, fsSrc);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    return prog;
  }

  _bind() {
    const c = this.canvas;
    c.style.touchAction = "none";
    // v108f: pointer events only (touch events fired as well and fought with the one-finger orbit).
    // 1 pointer: orbit. 2 pointers: pinch-zoom + pan (never orbit). Pointers are tracked by id.
    this._ptrs = new Map();
    this._gesture = null;
    const pinchState = () => {
      const [a, b] = [...this._ptrs.values()];
      return { d: Math.hypot(a[0] - b[0], a[1] - b[1]), mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] };
    };
    const resetGesture = () => {
      // after a pointer is added or lifted: re-anchor, so the view never jumps
      if (this._ptrs.size >= 2) this._gesture = { kind: "pinch", ...pinchState() };
      else if (this._ptrs.size === 1) this._gesture = { kind: "orbit", prev: [...this._ptrs.values()][0] };
      else this._gesture = null;
    };
    c.addEventListener("pointerdown", (e) => {
      try { c.setPointerCapture(e.pointerId); } catch {}
      this._ptrs.set(e.pointerId, [e.clientX, e.clientY]);
      resetGesture();
    });
    c.addEventListener("pointermove", (e) => {
      if (!this._ptrs.has(e.pointerId) || !this._gesture) return;
      this._ptrs.set(e.pointerId, [e.clientX, e.clientY]);
      const g = this._gesture;
      if (this._ptrs.size >= 2) {
        if (g.kind !== "pinch") { resetGesture(); return; }
        const now = pinchState();
        if (g.d > 0 && now.d > 0) this.camera.dist *= g.d / now.d;
        this.panBy(now.mid[0] - g.mid[0], now.mid[1] - g.mid[1]);
        this._gesture = { kind: "pinch", ...now };
        this.draw();
        return;
      }
      if (g.kind !== "orbit") return; // 2 -> 1 pointer: orbit only after re-anchoring
      const dx = e.clientX - g.prev[0];
      const dy = e.clientY - g.prev[1];
      this.camera.azim = (this.camera.azim - dx * 0.008) % (Math.PI * 2);
      this.camera.elev = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, this.camera.elev + dy * 0.008)); // v108f: straight down / up
      g.prev = [e.clientX, e.clientY];
      this.draw();
    });
    const lift = (e) => {
      if (!this._ptrs.delete(e.pointerId)) return;
      resetGesture();
    };
    c.addEventListener("pointerup", lift);
    c.addEventListener("pointercancel", lift);
    c.addEventListener("wheel", (e) => {
      e.preventDefault();
      this.camera.dist *= e.deltaY < 0 ? 0.92 : 1.08;
      this.draw();
    }, { passive: false });
    if (typeof ResizeObserver !== "undefined") {
      this._ro = new ResizeObserver(() => this.draw());
      this._ro.observe(c);
    }
  }

  /** v108f: two-finger pan. Move the target so that the plate follows the fingers by (dx, dy) screen pixels. */
  panBy(dx, dy) {
    const rect = this.canvas.getBoundingClientRect();
    const perPx = (2 * this.camera.dist * Math.tan(this.camera.fov / 2)) / Math.max(rect.height, 1);
    const { right, up } = cameraBasis(this.camera.azim, this.camera.elev);
    for (let i = 0; i < 3; i++) this.camera.target[i] += (-dx * right[i] + dy * up[i]) * perPx;
  }

  draw() {
    const gl = this.gl;
    if (!gl) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width * dpr));
    const h = Math.max(1, Math.round(rect.height * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    gl.viewport(0, 0, w, h);
    gl.clearColor(0.086, 0.082, 0.075, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);

    const asp = Math.max(rect.width, 1) / Math.max(rect.height, 1);
    const proj = M4.persp(this.camera.fov, asp, Math.max(0.5, this.camera.dist / 50), this.camera.dist * 6);
    const view = M4.camMat(this.camera.target, this.camera.azim, this.camera.elev, this.camera.dist);
    const mvp = M4.mMul(proj, view);

    const clipOn = this.clipOn && this.clipZ != null;
    // Path mesh (triangles)
    if (this.mesh && this.mesh.indices && this.mesh.indices.length) {
      const prog = this._progs[this.shader] || this._progs.phong;
      gl.useProgram(prog);
      const pos = gl.getAttribLocation(prog, "a_position");
      const nrm = gl.getAttribLocation(prog, "a_normal");
      const mat = gl.getUniformLocation(prog, "u_matrix");

      gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
      gl.enableVertexAttribArray(pos);
      gl.vertexAttribPointer(pos, 3, gl.FLOAT, false, 24, 0);
      gl.enableVertexAttribArray(nrm);
      gl.vertexAttribPointer(nrm, 3, gl.FLOAT, false, 24, 12);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
      gl.uniformMatrix4fv(mat, false, new Float32Array(mvp));

      gl.uniform1i(gl.getUniformLocation(prog, "u_clipOn"), clipOn ? 1 : 0);
      gl.uniform1f(gl.getUniformLocation(prog, "u_clipZ"), clipOn ? this.clipZ : 0);
      gl.uniform1f(gl.getUniformLocation(prog, "u_clipDz"), this.clipDz);
      gl.uniform4fv(gl.getUniformLocation(prog, "u_clipTop"), new Float32Array(this.clipTop));
      gl.uniform4fv(gl.getUniformLocation(prog, "u_clipBot"), new Float32Array(this.clipBot));

      {
        if (this.shader === "phong") {
          const nLoc = gl.getUniformLocation(prog, "u_normalMatrix");
          if (nLoc) gl.uniformMatrix3fv(nLoc, false, new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]));
        }
        const viewPos = gl.getUniformLocation(prog, "u_viewPos");
        if (viewPos) {
          const az = this.camera.azim, el = this.camera.elev, d = this.camera.dist;
          // v100 fix: same eye position as M4.camPos / camMat (x uses cos(az), y uses sin(az))
          const cx = this.camera.target[0] + d * Math.cos(el) * Math.cos(az);
          const cy = this.camera.target[1] + d * Math.cos(el) * Math.sin(az);
          const cz = this.camera.target[2] + d * Math.sin(el);
          gl.uniform3f(viewPos, cx, cy, cz);
        }
      }

      const n = this.mesh.indices.length;
      const nDraw = this.drawCount == null ? n : Math.max(0, Math.min(n, this.drawCount)); // v103
      const type = n > 65535 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
      let draw;
      if (type === gl.UNSIGNED_INT && !gl.getExtension("OES_element_index_uint")) {
        draw = () => gl.drawElements(gl.TRIANGLES, Math.min(nDraw, 65535), gl.UNSIGNED_SHORT, 0);
      } else {
        if (type === gl.UNSIGNED_SHORT && this.mesh.indices instanceof Uint32Array) {
          gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(this.mesh.indices), gl.STATIC_DRAW);
        }
        draw = () => gl.drawElements(gl.TRIANGLES, nDraw, type, 0);
      }
      // v102: inside-face alpha. Both ~0: see through (back faces culled). Both ~1: opaque, one draw.
      // Otherwise translucent inside: pass 1 opaque front faces, pass 2 blended back faces (no depth writes).
      const topA = this.clipTop[3], botA = this.clipBot[3];
      if (clipOn && (topA < 0.995 || botA < 0.995)) {
        gl.enable(gl.CULL_FACE);
        gl.cullFace(gl.BACK);
        draw();
        if (!(topA < 0.005 && botA < 0.005)) {
          gl.cullFace(gl.FRONT);
          gl.enable(gl.BLEND);
          gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
          gl.depthMask(false);
          draw();
        }
        gl.depthMask(true);
        gl.disable(gl.BLEND);
        gl.disable(gl.CULL_FACE);
      } else {
        gl.disable(gl.CULL_FACE);
        draw();
      }
    }

    // v108h: "lines" LOD (or fallback centerline strokes on a "surface" mesh)
    if (this.mesh && ((this.mesh.kind === "lines" && this.mesh.count > 0) || (this.mesh.lines && this.mesh.lineCount > 0))) {
      const prog = this._progs.line;
      gl.useProgram(prog);
      const pos = gl.getAttribLocation(prog, "a_position");
      const col = gl.getAttribLocation(prog, "a_color");
      gl.bindBuffer(gl.ARRAY_BUFFER, this.lineVbo);
      gl.enableVertexAttribArray(pos);
      gl.vertexAttribPointer(pos, 3, gl.FLOAT, false, 24, 0);
      gl.enableVertexAttribArray(col);
      gl.vertexAttribPointer(col, 3, gl.FLOAT, false, 24, 12);
      gl.uniformMatrix4fv(gl.getUniformLocation(prog, "u_matrix"), false, new Float32Array(mvp));
      gl.uniform1f(gl.getUniformLocation(prog, "u_alpha"), 1.0);
      gl.uniform1i(gl.getUniformLocation(prog, "u_clipOn"), clipOn ? 1 : 0);
      gl.uniform1f(gl.getUniformLocation(prog, "u_clipZ"), clipOn ? this.clipZ : 0);
      const total = this.mesh.kind === "lines" ? this.mesh.count : this.mesh.lineCount;
      const nDraw = this.mesh.kind === "lines" && this.drawCount != null ? Math.max(0, Math.min(total, this.drawCount)) : total;
      gl.lineWidth(1);
      if (nDraw > 0) gl.drawArrays(gl.LINES, 0, nDraw);
    }

    // v103: nozzle cone of the Print Sim (opaque, depth tested, not cut by the Z clip)
    if (this.nozzle) this._drawNozzle(mvp);

    // Build plate (lines). Same alpha from above and below. Depth test
    // keeps the mesh in front when looking down; depth writes are off so
    // the see-through plate does not occlude the model from below.
    if (this.showPlate && this._plate) {
      const prog = this._progs.line;
      gl.useProgram(prog);
      const pos = gl.getAttribLocation(prog, "a_position");
      const col = gl.getAttribLocation(prog, "a_color");
      const mat = gl.getUniformLocation(prog, "u_matrix");
      const alpha = gl.getUniformLocation(prog, "u_alpha");

      gl.bindBuffer(gl.ARRAY_BUFFER, this.plateVbo);
      gl.enableVertexAttribArray(pos);
      gl.vertexAttribPointer(pos, 3, gl.FLOAT, false, 24, 0);
      gl.enableVertexAttribArray(col);
      gl.vertexAttribPointer(col, 3, gl.FLOAT, false, 24, 12);
      gl.uniformMatrix4fv(mat, false, new Float32Array(mvp));
      gl.uniform1f(alpha, 0.85);
      gl.uniform1i(gl.getUniformLocation(prog, "u_clipOn"), 0);

      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.lineWidth(1);
      gl.drawArrays(gl.LINES, 0, this._plate.count);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }
  }

  _drawNozzle(mvp) {
    const gl = this.gl;
    const h = Math.max(3, Math.min(14, this.span * 0.08));
    const verts = nozzleVerts(this.nozzle.x, this.nozzle.y, this.nozzle.z, h, h * 0.38);
    const prog = this._progs.line;
    gl.useProgram(prog);
    const pos = gl.getAttribLocation(prog, "a_position");
    const col = gl.getAttribLocation(prog, "a_color");
    gl.bindBuffer(gl.ARRAY_BUFFER, this.nozVbo);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(pos);
    gl.vertexAttribPointer(pos, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(col);
    gl.vertexAttribPointer(col, 3, gl.FLOAT, false, 24, 12);
    gl.uniformMatrix4fv(gl.getUniformLocation(prog, "u_matrix"), false, new Float32Array(mvp));
    gl.uniform1f(gl.getUniformLocation(prog, "u_alpha"), 1);
    gl.uniform1i(gl.getUniformLocation(prog, "u_clipOn"), 0);
    gl.disable(gl.CULL_FACE);
    gl.drawArrays(gl.TRIANGLES, 0, verts.length / 6);
  }

  destroy() {
    this.stopAutoRotate?.();
    this._ro?.disconnect();
    this.onMesh = null;
  }
}

/**
 * v103: brass nozzle cone, tip at (x, y, z) pointing down, base h above it, plus a short collar.
 * Returns xyz + rgb per vertex (the "line" program) with the light baked into the colors.
 */
export function nozzleVerts(x, y, z, h, r, seg = 14) {
  const out = [];
  const L = [0.3, 0.4, 0.8];
  const ll = Math.hypot(...L);
  const shade = (nx, ny, nz, base) => {
    const d = Math.max(0, (nx * L[0] + ny * L[1] + nz * L[2]) / ll);
    const k = 0.45 + 0.55 * d;
    return [base[0] * k, base[1] * k, base[2] * k];
  };
  const brass = [0.92, 0.72, 0.28];
  const tri = (a, b, c, n, base) => {
    const col = shade(n[0], n[1], n[2], base);
    for (const p of [a, b, c]) out.push(p[0], p[1], p[2], col[0], col[1], col[2]);
  };
  const cone = h * 0.6; // conical part; above it a cylinder collar
  const tip = [x, y, z];
  const ring = (zz, rr, i) => [x + rr * Math.cos((i / seg) * 2 * Math.PI), y + rr * Math.sin((i / seg) * 2 * Math.PI), zz];
  const slope = r / cone;
  for (let i = 0; i < seg; i++) {
    const a = ring(z + cone, r, i), b = ring(z + cone, r, i + 1);
    const am = ((i + 0.5) / seg) * 2 * Math.PI;
    const n = [Math.cos(am), Math.sin(am), slope]; // outward and a bit down
    tri(tip, b, a, n, brass);
    const a2 = ring(z + h, r, i), b2 = ring(z + h, r, i + 1);
    const nc = [Math.cos(am), Math.sin(am), 0];
    tri(a, b, a2, nc, [0.78, 0.60, 0.22]);
    tri(b, b2, a2, nc, [0.78, 0.60, 0.22]);
    tri([x, y, z + h], a2, b2, [0, 0, 1], [0.78, 0.60, 0.22]);
  }
  return new Float32Array(out);
}

function compile(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  return sh;
}

/** 200×200 plate at z=0, 10 mm grid, thicker axes at 0. Origin at corner.
 *  Ruler ticks on the center lines (x=100, y=100): 1 / 5 / 10 mm. */
export function buildPlate() {
  const size = 200;
  const step = 10;
  const mid = size / 2;
  const verts = [];
  const push = (x, y, z, r, g, b) => {
    verts.push(x, y, z, r, g, b);
  };
  // grid lines
  for (let i = 0; i <= size; i += step) {
    const axis = i === 0;
    const c = axis ? [0.85, 0.55, 0.35] : [0.35, 0.32, 0.28];
    push(i, 0, 0, ...c);
    push(i, size, 0, ...c);
    push(0, i, 0, ...c);
    push(size, i, 0, ...c);
  }
  // Subtle ruler ticks on the two center grid lines, like a scale:
  // 1 mm short, 5 mm a bit longer, 10 mm longest.
  const tick = [0.50, 0.46, 0.40];
  const tickLen = (i) => (i % 10 === 0 ? 2.4 : i % 5 === 0 ? 1.6 : 0.8);
  for (let i = 0; i <= size; i += 1) {
    const L = tickLen(i);
    // ticks on x = mid, extending along ±x
    push(mid - L, i, 0, ...tick);
    push(mid + L, i, 0, ...tick);
    // ticks on y = mid, extending along ±y
    push(i, mid - L, 0, ...tick);
    push(i, mid + L, 0, ...tick);
  }
  return {
    vertices: new Float32Array(verts),
    count: verts.length / 6,
  };
}

export function renderPreview3d({ model, el }) {
  el.replaceChildren();
  el.classList.add("stage-slot");
  el.style.display = "flex";
  el.style.flex = "1 1 auto";
  el.style.minWidth = "0";
  el.style.minHeight = "0";
  el.style.position = "relative";
  const canvas = document.createElement("canvas");
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  canvas.style.display = "block";
  el.append(canvas);
  // v105: a re-render (the layout changed: anyui boxes re-create their children) hands the Print Sim over
  // to the new view: the player, a followed live sim, Play state and the drawn progress survive.
  const old = model._view;
  const keep = old && old.printSim && old.printSim.detach ? old.printSim.detach() : null;
  if (old && old.destroy) old.destroy();
  const view = new PathView(canvas);
  model._view = view;
  const mesh = model.get("mesh");
  if (mesh) view.setMesh(mesh);
  model.on("change:mesh", () => view.setMesh(model.get("mesh")));
  const shader = model.get("shader");
  if (shader) view.setShader(shader);
  model.on("change:shader", () => view.setShader(model.get("shader") || "phong"));
  const plate = model.get("showPlate");
  if (plate != null) view.setShowPlate(plate);
  model.on("change:showPlate", () => view.setShowPlate(model.get("showPlate") !== false));
  const syncClip = () => view.setClip({
    on: model.get("clipOn") === true,
    z: model.get("clipZ") ?? null,
    top: model.get("clipTop"),
    bot: model.get("clipBot"),
    dz: model.get("clipDz") || 0.2,
  });
  view.onClip = () => {
    model.set("clipZ", view.clipZ);
    model.set("clipOn", view.clipOn);
  };
  syncClip();
  for (const k of ["clipOn", "clipTop", "clipBot", "clipDz"]) model.on("change:" + k, syncClip);
  addClipSlider(el, view);
  addPrintSim(el, view, keep, model);
  addAutoRotate(el, view, model);
  requestAnimationFrame(() => view.draw());
}

/** v118o: slow turntable for the interactive preview only; gallery thumbnails use PathView directly. */
function addAutoRotate(el, view, model) {
  const controls = [...el.children].filter((c) => c !== view.canvas);
  const start = document.createElement("button");
  start.type = "button";
  start.className = "preview-start-animation";
  start.textContent = "Start animation";
  start.style.cssText = "position:absolute;left:8px;top:8px;z-index:3;font:12px system-ui,sans-serif;color:#e8e0d0;"
    + "background:rgba(30,28,25,.86);border:1px solid rgba(232,224,208,.28);border-radius:6px;height:32px;padding:0 10px;cursor:pointer;touch-action:manipulation;";
  el.append(start);
  controls.push(start);
  let raf = 0, last = null;
  const tick = (t) => {
    raf = 0;
    if (!model._autoRotate) return;
    const dt = last == null ? 0 : Math.min(0.1, Math.max(0, (t - last) / 1000));
    last = t;
    if (view.gl && view.mesh && view.canvas.clientWidth && view.canvas.clientHeight) {
      view.camera.azim = (view.camera.azim + 0.25 * dt) % (Math.PI * 2); // 0.25 rad/s: one turn in about 25 s
      view.draw();
    }
    raf = requestAnimationFrame(tick);
  };
  const set = (on) => {
    model._autoRotate = on;
    for (const c of controls) c.style.visibility = on ? "hidden" : "";
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    last = null;
    if (on) raf = requestAnimationFrame(tick);
    if (model.onAutoRotate) model.onAutoRotate(on);
  };
  // Capture phase: the Z-clip slider stops propagation, but touching it must also stop the rotation.
  for (const type of ["pointerdown", "touchstart", "mousedown", "click"]) {
    el.addEventListener(type, (e) => {
      if (type === "click" && start.contains(e.target)) return;
      if (model._autoRotate) set(false);
    }, { capture: true, passive: true });
  }
  start.addEventListener("click", () => set(true));
  // Starting the print simulator from the Editor should reveal its controls.
  const sim = view.printSim;
  if (sim) {
    const play = sim.play, follow = sim.follow;
    sim.play = (...args) => { if (model._autoRotate) set(false); return play(...args); };
    sim.follow = (...args) => { if (model._autoRotate) set(false); return follow(...args); };
  }
  view.stopAutoRotate = () => { if (raf) cancelAnimationFrame(raf); raf = 0; };
  set(model._autoRotate !== false);
}

/**
 * v103 Print Sim: plays the G-code of the mesh through the printer digital twin (es6/printer-sim.js)
 * and shows the print growing, with a nozzle cone and the printer state. Collapsed by default;
 * with the bar closed, or at 100% and stopped, the view is the plain full mesh as in v102.
 * G-code comes from mesh.getLines() (tubeMesh / gcodeToMesh) and is generated on the first Play
 * or scrub only; mesh.moveEndIdx[k] is the index count after the k-th G0/G1 (shifted by mesh.moveOffset).
 * v104: fan % in the readout; v105: "Preheated" / "Cold start" toggle (default Preheated: PrinterSim
 * preheatFirst, the first setpoints are reached at once so Play starts printing, later changes ramp in real time); view.printSim = {play, pause, sim, state, follow, onState} for the
 * Printer panel (App Sim source, temperature controls) and the ESP32 loopback / mirror (follow(sim): draw the
 * mesh up to a live PrinterSim's moveIndex, without the local player).
 */
function addPrintSim(el, view, keep = null, model = null) {
  const css = (e, s) => { e.style.cssText = s; return e; };
  const box = css(document.createElement("div"), "position:absolute;left:8px;right:60px;bottom:8px;z-index:2;display:flex;"
    + "flex-direction:column;align-items:flex-start;gap:4px;font:12px system-ui,sans-serif;color:#e8e0d0;touch-action:manipulation;user-select:none;-webkit-user-select:none;");
  const btnCss = "font:inherit;color:#e8e0d0;background:rgba(232,224,208,.12);border:1px solid rgba(232,224,208,.28);border-radius:6px;"
    + "min-width:32px;height:28px;padding:0 8px;cursor:pointer;";
  const mkBtn = (txt, title) => { const b = css(document.createElement("button"), btnCss); b.type = "button"; b.textContent = txt; b.title = title; return b; };
  const toggle = mkBtn("▶ Print Sim", "Print simulator: play the G-code through the printer model");
  const bar = css(document.createElement("div"), "display:none;flex-direction:column;gap:4px;max-width:100%;box-sizing:border-box;padding:6px 8px;"
    + "background:rgba(30,28,25,.86);border:1px solid rgba(232,224,208,.25);border-radius:8px;");
  const row = css(document.createElement("div"), "display:flex;align-items:center;gap:6px;");
  const close = mkBtn("✕", "Close the simulator (full mesh again)");
  const play = mkBtn("▶", "Play / pause");
  const reset = mkBtn("⏮", "Back to the start");
  const speed = css(document.createElement("select"), btnCss + "padding:0 4px;");
  for (const v of [1, 5, 20, 100]) speed.append(new Option(v + "×", String(v), false, v === 5));
  speed.title = "Simulation speed";
  let preheated = keep ? keep.preheated : true; // v105
  const heat = mkBtn("", "");
  const showHeat = () => {
    heat.textContent = preheated ? "🔥 Preheated" : "🌡 Cold start";
    heat.title = preheated
      ? "Preheated: the heaters start at the job's first setpoints, so the print starts at once; later changes and cooldown ramp in real time. Tap to start cold (22 °C)."
      : "Cold start: M109 / M190 wait while the heaters warm up from 22 °C (nozzle 3 °C/s, bed 1 °C/s). Tap for preheated.";
    heat.style.background = preheated ? "rgba(224,122,56,.35)" : "rgba(232,224,208,.12)";
  };
  showHeat();
  const scrub = document.createElement("input");
  scrub.type = "range"; scrub.min = "0"; scrub.max = "1000"; scrub.value = "0"; scrub.step = "1";
  scrub.title = "Timeline (0–100% of the moves)";
  css(scrub, "flex:1 1 120px;min-width:80px;accent-color:#e07a38;margin:0;");
  row.append(close, play, reset, speed, heat, scrub);
  const info = css(document.createElement("div"), "white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums;opacity:.92;");
  bar.append(row, info);
  box.append(toggle, bar);
  el.append(box);

  let open = false, active = false, playing = false, dragging = false;
  let player = null, loading = null, lastState = null, raf = 0, lastT = 0, seekTo = null;
  let meshRef = null;
  let follow = null; // v104: a live PrinterSim (ESP32 loopback / mirror) drawn instead of the player

  const mm = (s) => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(r).padStart(2, "0"); };
  const needsTube = () => !!(view.mesh && view.mesh.playPath && view.mesh.playPath.kind === "script");
  const canSim = () => needsTube() || !!(view.mesh && typeof view.mesh.getLines === "function" && view.mesh.moveEndIdx);

  const show = () => {
    toggle.style.display = open ? "none" : "";
    bar.style.display = open ? "flex" : "none";
    const ok = canSim();
    for (const e of [play, reset, speed, heat, scrub]) { const on = ok && !follow; e.disabled = !on; e.style.opacity = on ? "1" : "0.45"; }
    play.textContent = playing ? "⏸" : "▶";
    play.style.background = playing ? "#e07a38" : "rgba(232,224,208,.12)";
    const s = lastState;
    if (follow) info.textContent = s ? follow.label + "  T: " + Math.round(s.nozzle.temp) + "/" + Math.round(s.nozzle.target) + "°  B: " + Math.round(s.bed.temp) + "/" + Math.round(s.bed.target)
      + "°  fan " + s.fanPct + "%  buf " + s.bufferUsed + "/" + s.bufferSize + "  line " + s.linesReceived + "  " + mm(s.simTime) : follow.label;
    else if (!ok) info.textContent = view.mesh ? "No G-code for this mesh" : "No mesh yet";
    else if (!s) info.textContent = loading ? "Generating G-code…" : "Press ▶ to simulate the print";
    else {
      const wait = s.blocked && s.blocked !== "buffer" ? " · wait " + s.blocked : "";
      info.textContent = "T: " + Math.round(s.nozzle.temp) + "/" + Math.round(s.nozzle.target) + "°  B: " + Math.round(s.bed.temp) + "/" + Math.round(s.bed.target)
        + "°  fan " + s.fanPct + "%  buf " + s.bufferUsed + "/" + s.bufferSize + "  line " + s.linesCompleted + "/" + s.totalLines + "  " + mm(s.simTime) + wait;
    }
    if (s && !dragging && s.fraction != null) scrub.value = String(Math.round(s.fraction * 1000));
  };

  /** Mesh indices to draw after n completed G0/G1 moves. */
  const countFor = (n) => {
    const t = view.mesh.moveEndIdx;
    const k = Math.min(n - (view.mesh.moveOffset || 0), t.length);
    return k <= 0 ? 0 : t[k - 1];
  };
  const apply = (s) => {
    lastState = s;
    if (active && view.mesh && view.mesh.moveEndIdx) view.setSim({ count: countFor(s.moveIndex), nozzle: { x: s.pos.x, y: s.pos.y, z: s.pos.z } });
    else view.setSim(null);
    show();
    if (api.onState) api.onState(s);
  };
  const ensure = async () => {
    if (player) return player;
    if (!canSim()) return null;
    // v118e: preview Play (also reset / scrub) reveals tubeMesh, which keeps each bead's width and hl
    if (needsTube()) {
      const src = view.mesh.playPath;
      const tube = tubeMesh(src.block, src.printer || {});
      tube.lod = "full";
      Object.defineProperty(tube, "playPath", { value: { kind: "tube", block: src.block, printer: src.printer }, configurable: true });
      if (model) { model.set("mesh", tube); model.save_changes(); }
      view.setMesh(tube);
    }
    const mesh = view.mesh;
    loading = (async () => { await new Promise((r) => setTimeout(r, 0)); return mesh.getLines(); })(); // lets "Generating" paint
    show();
    const lines = await loading;
    loading = null;
    if (view.mesh !== mesh) return null; // another mesh arrived meanwhile
    player = new GcodePlayer(lines, { instantTemp: false, preheatFirst: preheated });
    return player;
  };
  const stop = () => { playing = false; if (raf) cancelAnimationFrame(raf); raf = 0; };
  const finish = (s) => { stop(); active = false; apply(s); };
  const frame = (t) => {
    raf = 0;
    if (!playing || !player) return;
    const dt = Math.min(0.1, Math.max(0, (t - lastT) / 1000));
    lastT = t;
    if (!dragging) {
      const s = player.update(dt * Number(speed.value));
      if (s.done) return finish(s);
      apply(s);
    }
    raf = requestAnimationFrame(frame);
  };

  heat.addEventListener("click", () => {
    preheated = !preheated;
    showHeat();
    if (!player) return;
    player.sim.opts.preheatFirst = preheated; // from the start again, so the choice applies
    stop();
    player.reset();
    active = true;
    apply(player.getState());
  });
  toggle.addEventListener("click", () => { open = true; show(); });
  close.addEventListener("click", () => { open = false; stop(); unfollow(); active = false; view.setSim(null); show(); });
  const doPlay = async () => {
    unfollow();
    const p = await ensure();
    if (!p) { show(); return false; }
    if (p.done || p.getState().fraction >= 1) p.reset();
    active = true;
    playing = true;
    lastT = performance.now();
    apply(p.getState());
    raf = requestAnimationFrame(frame);
    return true;
  };
  play.addEventListener("click", async () => {
    if (playing) { stop(); show(); return; }
    await doPlay();
  });
  // v104: a live PrinterSim stepped elsewhere (es6/device-client.js loopback / mirror)
  let followRaf = 0;
  const followFrame = () => {
    followRaf = 0;
    if (!follow) return;
    const s = follow.sim.getState();
    const n = view.mesh && view.mesh.moveEndIdx ? view.mesh.moveEndIdx.length + (view.mesh.moveOffset || 0) : 0;
    s.fraction = n ? Math.min(1, s.moveIndex / n) : null;
    apply(s);
    followRaf = requestAnimationFrame(followFrame);
  };
  function unfollow() {
    if (!follow) return;
    follow = null;
    if (followRaf) cancelAnimationFrame(followRaf);
    followRaf = 0;
    active = false;
    view.setSim(null);
  }
  const api = {
    onState: null,
    /** open the bar and play the mesh's G-code (App Sim source); false when there is nothing to play */
    play: async () => { open = true; if (playing) return true; return doPlay(); },
    pause: () => { stop(); show(); },
    get playing() { return playing; },
    /** the PrinterSim in use: the followed one, else the player's (null before the first Play / scrub) */
    sim: () => (follow ? follow.sim : player ? player.sim : null),
    state: () => lastState,
    /** draw a live PrinterSim (null: back to the local player); label goes in front of the readout */
    follow: (sim, label = "live") => {
      if (!sim) { unfollow(); show(); return; }
      stop();
      follow = { sim, label };
      open = true;
      active = true;
      if (!followRaf) followRaf = requestAnimationFrame(followFrame);
      show();
    },
  };
  /** v105: hand over to the next view of this widget (re-render): stop this one's frame loops, return the state */
  api.detach = () => {
    const was = { open, playing, active, player, follow, lastState, meshRef, preheated, speed: speed.value };
    stop();
    if (followRaf) cancelAnimationFrame(followRaf);
    followRaf = 0;
    follow = null;
    view.onMesh = null;
    return was;
  };
  view.printSim = api;
  reset.addEventListener("click", async () => {
    const p = await ensure();
    if (!p) return;
    stop();
    p.reset();
    active = true;
    apply(p.getState());
  });
  const doSeek = async () => {
    const f = seekTo;
    seekTo = null;
    const p = await ensure();
    if (!p || f == null) return;
    const s = p.seekFraction(f);
    active = s.fraction < 1;
    apply(s);
  };
  scrub.addEventListener("input", () => {
    const first = seekTo === null;
    seekTo = Number(scrub.value) / 1000;
    if (first) requestAnimationFrame(doSeek); // at most one seek per frame while dragging
  });
  scrub.addEventListener("pointerdown", () => { dragging = true; });
  const undrag = () => { dragging = false; if (playing && !raf) { lastT = performance.now(); raf = requestAnimationFrame(frame); } };
  scrub.addEventListener("pointerup", undrag);
  scrub.addEventListener("pointercancel", undrag);
  scrub.addEventListener("change", undrag);

  const stopEv = (e) => e.stopPropagation();
  for (const t of ["pointerdown", "pointermove", "pointerup", "touchstart", "touchmove", "touchend", "wheel", "mousedown", "mousemove"]) {
    box.addEventListener(t, stopEv, { passive: true });
  }

  view.onMesh = () => {
    if (view.mesh === meshRef) return;
    meshRef = view.mesh;
    stop();
    active = !!follow;
    player = null;
    loading = null;
    lastState = null;
    seekTo = null;
    show();
  };
  meshRef = view.mesh;
  if (keep) {
    // v105: continue where the previous view of this widget was (see renderPreview3d)
    open = keep.open;
    speed.value = keep.speed;
    showHeat();
    if (keep.meshRef === view.mesh) { player = keep.player; lastState = keep.lastState; active = keep.active; }
    if (keep.follow) {
      follow = keep.follow;
      active = true;
      followRaf = requestAnimationFrame(followFrame);
    } else if (keep.playing && player) {
      playing = true;
      lastT = performance.now();
      raf = requestAnimationFrame(frame);
    }
    if (lastState && !follow) apply(lastState);
  }
  show();
}

/**
 * v100: vertical Z-clip slider on the right edge of the 3D preview, shown while
 * Z clip is on. A custom pointer-driven track (no native range input),
 * so it behaves the same with touch on iPad Safari; its pointer/touch events
 * stop here and never reach the canvas orbit controls.
 */
function addClipSlider(el, view) {
  const box = document.createElement("div");
  box.style.cssText = "position:absolute;right:8px;top:10px;bottom:10px;width:46px;display:none;"
    + "flex-direction:column;align-items:center;gap:6px;touch-action:none;user-select:none;-webkit-user-select:none;z-index:2;";
  const label = document.createElement("div");
  label.style.cssText = "font:12px system-ui,sans-serif;color:#e8e0d0;white-space:nowrap;pointer-events:none;";
  const track = document.createElement("div");
  track.style.cssText = "position:relative;flex:1 1 auto;width:44px;touch-action:none;cursor:pointer;";
  const rail = document.createElement("div");
  rail.style.cssText = "position:absolute;left:20px;top:0;bottom:0;width:4px;border-radius:2px;background:rgba(232,224,208,.35);";
  const thumb = document.createElement("div");
  thumb.style.cssText = "position:absolute;left:10px;width:24px;height:24px;margin-top:-12px;border-radius:50%;"
    + "background:#e07a38;border:2px solid #f7f3ea;box-sizing:border-box;pointer-events:none;";
  track.append(rail, thumb);
  box.append(label, track);
  el.append(box);

  const stop = (e) => e.stopPropagation();
  for (const t of ["pointerdown", "pointermove", "pointerup", "touchstart", "touchmove", "touchend", "wheel", "mousedown", "mousemove"]) {
    box.addEventListener(t, stop, { passive: true });
  }

  const update = () => {
    const on = view.clipOn;
    box.style.display = on ? "flex" : "none";
    if (!on) return;
    const has = !!view.mesh && view.zMax > 0;
    track.style.opacity = has ? "1" : "0.4";
    const z = view.clipZ == null ? view.zMax : view.clipZ;
    label.textContent = has ? `${z.toFixed(1)} mm` : "—";
    const f = has ? Math.max(0, Math.min(1, z / view.zMax)) : 1;
    thumb.style.top = `${(1 - f) * 100}%`;
  };
  const prev = view.onClip;
  view.onClip = () => { prev?.(); update(); };

  let active = null;
  const setFromY = (clientY) => {
    if (!view.mesh || !(view.zMax > 0)) return;
    const r = track.getBoundingClientRect();
    const f = 1 - Math.max(0, Math.min(1, (clientY - r.top) / Math.max(1, r.height)));
    view.clipZ = Math.round(f * view.zMax * 100) / 100;
    view._clipChanged();
  };
  track.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    active = e.pointerId;
    try { track.setPointerCapture(e.pointerId); } catch {}
    setFromY(e.clientY);
  });
  track.addEventListener("pointermove", (e) => {
    if (active !== e.pointerId) return;
    setFromY(e.clientY);
  });
  const end = (e) => { if (active === e.pointerId) active = null; };
  track.addEventListener("pointerup", end);
  track.addEventListener("pointercancel", end);
  update();
}
