/**
 * Small orbit viewer for a toolpath tube.
 *
 * Shaders: "phong" (default) or "flat" (directional / axis-colored normals).
 * Optional 200×200 build plate at z=0 with a 10 mm grid. The plate is not
 * included in the camera fit. The grid is equally visible from above and
 * below. Center lines (x=100, y=100) carry 1/5/10 mm ruler ticks.
 */

import * as M4 from "./m4.js";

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

  vec3 L = normalize(vec3(0.3, 0.4, 0.8) + 0.5 * V);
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

// Simple colored lines for the build plate (no lighting).
const VS_LINE = `
attribute vec3 a_position;
attribute vec3 a_color;
uniform mat4 u_matrix;
varying vec3 v_color;
void main() {
  gl_Position = u_matrix * vec4(a_position, 1.0);
  v_color = a_color;
}
`;

const FS_LINE = `
precision mediump float;
varying vec3 v_color;
uniform float u_alpha;
void main() { gl_FragColor = vec4(v_color, u_alpha); }
`;

export class PathView {
  constructor(canvas) {
    this.canvas = canvas;
    this.gl = canvas.getContext("webgl", { antialias: true, alpha: false });
    this.camera = { fov: 30 * DEG, target: [0, 0, 0], azim: 35 * DEG, elev: 28 * DEG, dist: 80 };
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
    this._dragging = false;
    this._prev = [0, 0];
    this._pinch = 0;
    this._progs = {};
    this._plate = null;
    if (!this.gl) return;
    this._init();
    this._bind();
    this.draw();
  }

  setMesh(mesh) {
    this.mesh = mesh && mesh.indices && mesh.indices.length ? mesh : null;
    if (!this.mesh) { this.zMin = 0; this.zMax = 0; }
    if (!this.gl) return;
    const gl = this.gl;
    if (this.mesh) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
      gl.bufferData(gl.ARRAY_BUFFER, this.mesh.vertices, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, this.mesh.indices, gl.STATIC_DRAW);
      this._fit();
    }
    if (this.clipOn && this.mesh && (this.clipZ == null || this.clipZ > this.zMax)) this.clipZ = this.zMax;
    this._clipChanged();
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
    const v = this.mesh.vertices;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < v.length; i += 6) {
      const x = v[i], y = v[i + 1], z = v[i + 2];
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
    }
    this.camera.target = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
    this.zMin = minZ;
    this.zMax = maxZ;
    const span = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 10);
    this.camera.dist = span * 2.4;
  }

  _init() {
    const gl = this.gl;
    this._progs.flat = this._makeProg(VS_FLAT, FS_FLAT);
    this._progs.phong = this._makeProg(VS_PHONG, FS_PHONG);
    this._progs.line = this._makeProg(VS_LINE, FS_LINE);
    this.vbo = gl.createBuffer();
    this.ibo = gl.createBuffer();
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
    c.addEventListener("pointerdown", (e) => {
      c.setPointerCapture(e.pointerId);
      this._dragging = true;
      this._prev = [e.clientX, e.clientY];
    });
    c.addEventListener("pointermove", (e) => {
      if (!this._dragging) return;
      const dx = e.clientX - this._prev[0];
      const dy = e.clientY - this._prev[1];
      this.camera.azim = (this.camera.azim - dx * 0.008) % (Math.PI * 2);
      this.camera.elev = Math.max(-1.2, Math.min(1.2, this.camera.elev + dy * 0.008));
      this._prev = [e.clientX, e.clientY];
      this.draw();
    });
    c.addEventListener("pointerup", () => { this._dragging = false; });
    c.addEventListener("wheel", (e) => {
      e.preventDefault();
      this.camera.dist *= e.deltaY < 0 ? 0.92 : 1.08;
      this.draw();
    }, { passive: false });
    c.addEventListener("touchmove", (e) => {
      if (e.touches.length !== 2) return;
      e.preventDefault();
      const d = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY,
      );
      if (this._pinch) this.camera.dist *= this._pinch / d;
      this._pinch = d;
      this.draw();
    }, { passive: false });
    c.addEventListener("touchend", () => { this._pinch = 0; });
    if (typeof ResizeObserver !== "undefined") {
      this._ro = new ResizeObserver(() => this.draw());
      this._ro.observe(c);
    }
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

    // Path mesh
    if (this.mesh) {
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

      const clipOn = this.clipOn && this.clipZ != null;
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
      const type = n > 65535 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
      let draw;
      if (type === gl.UNSIGNED_INT && !gl.getExtension("OES_element_index_uint")) {
        draw = () => gl.drawElements(gl.TRIANGLES, Math.min(n, 65535), gl.UNSIGNED_SHORT, 0);
      } else {
        if (type === gl.UNSIGNED_SHORT && this.mesh.indices instanceof Uint32Array) {
          gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(this.mesh.indices), gl.STATIC_DRAW);
        }
        draw = () => gl.drawElements(gl.TRIANGLES, n, type, 0);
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

      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.lineWidth(1);
      gl.drawArrays(gl.LINES, 0, this._plate.count);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }
  }

  destroy() {
    this._ro?.disconnect();
  }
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
  requestAnimationFrame(() => view.draw());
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
