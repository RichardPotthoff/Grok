/**
 * Small orbit viewer for a toolpath tube. Same lighting idea as the
 * cookie-cutter preview, but the mesh is a sweep along an existing path.
 *
 * Shaders: "custom" (original directional) or "phong".
 * Double-click / double-tap the canvas to toggle.
 */

import * as M4 from "./m4.js";

const DEG = Math.PI / 180;

const VS_CUSTOM = `
attribute vec3 a_position;
attribute vec3 a_normal;
uniform mat4 u_matrix;
varying vec4 v_color;
void main() {
  gl_Position = u_matrix * vec4(a_position, 1.0);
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

const FS_CUSTOM = `
precision mediump float;
varying vec4 v_color;
void main() { gl_FragColor = v_color; }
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
precision mediump float;
varying vec3 v_normal;
varying vec3 v_pos;
uniform vec3 u_viewPos;
void main() {
  vec3 N = normalize(v_normal);
  vec3 V = normalize(u_viewPos - v_pos);

  // multi-axis diffuse (same idea as the custom shader) so every face gets some light
  vec3 diff = vec3(0.0);
  diff += max(N.x, 0.0) * vec3(0.55, 0.48, 0.38);
  diff += max(-N.x, 0.0) * vec3(0.25, 0.38, 0.36);
  diff += max(N.y, 0.0) * vec3(0.42, 0.46, 0.36);
  diff += max(-N.y, 0.0) * vec3(0.30, 0.26, 0.22);
  diff += max(N.z, 0.0) * vec3(0.38, 0.46, 0.52);
  diff += max(-N.z, 0.0) * vec3(0.48, 0.44, 0.28);

  // specular from a light that is always somewhat above and toward the camera
  vec3 L = normalize(vec3(0.3, 0.4, 0.8) + 0.5 * V);
  vec3 R = reflect(-L, N);
  float spec = pow(max(dot(R, V), 0.0), 24.0);

  vec3 ambient = vec3(0.16, 0.14, 0.12);
  vec3 color = ambient + diff + spec * vec3(0.45, 0.42, 0.38);
  gl_FragColor = vec4(color, 1.0);
}
`;

export class PathView {
  constructor(canvas) {
    this.canvas = canvas;
    this.gl = canvas.getContext("webgl", { antialias: true, alpha: false });
    this.camera = { fov: 30 * DEG, target: [0, 0, 0], azim: 35 * DEG, elev: 28 * DEG, dist: 80 };
    this.mesh = null;
    this.shader = "custom";
    this._dragging = false;
    this._prev = [0, 0];
    this._pinch = 0;
    this._progs = {};
    if (!this.gl) return;
    this._init();
    this._bind();
    this.draw();
  }

  setMesh(mesh) {
    this.mesh = mesh && mesh.indices && mesh.indices.length ? mesh : null;
    if (!this.gl) return;
    const gl = this.gl;
    if (this.mesh) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
      gl.bufferData(gl.ARRAY_BUFFER, this.mesh.vertices, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, this.mesh.indices, gl.STATIC_DRAW);
      this._fit();
    }
    this.draw();
  }

  setShader(name) {
    if (name === this.shader) return;
    this.shader = name === "phong" ? "phong" : "custom";
    this.draw();
  }

  _fit() {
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
    const span = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 10);
    this.camera.dist = span * 2.4;
  }

  _init() {
    const gl = this.gl;
    this._progs.custom = this._makeProg(VS_CUSTOM, FS_CUSTOM);
    this._progs.phong = this._makeProg(VS_PHONG, FS_PHONG);
    this.vbo = gl.createBuffer();
    this.ibo = gl.createBuffer();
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
    let lastTap = 0;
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
    c.addEventListener("pointerup", (e) => {
      this._dragging = false;
      const now = Date.now();
      if (now - lastTap < 350) {
        this.setShader(this.shader === "custom" ? "phong" : "custom");
      }
      lastTap = now;
    });
    c.addEventListener("dblclick", () => {
      this.setShader(this.shader === "custom" ? "phong" : "custom");
    });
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
    if (!this.mesh) return;
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);

    const prog = this._progs[this.shader] || this._progs.custom;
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

    const asp = Math.max(rect.width, 1) / Math.max(rect.height, 1);
    const proj = M4.persp(this.camera.fov, asp, Math.max(0.5, this.camera.dist / 50), this.camera.dist * 6);
    const view = M4.camMat(this.camera.target, this.camera.azim, this.camera.elev, this.camera.dist);
    const mvp = M4.mMul(proj, view);
    gl.uniformMatrix4fv(mat, false, new Float32Array(mvp));

    if (this.shader === "phong") {
      const nLoc = gl.getUniformLocation(prog, "u_normalMatrix");
      if (nLoc) gl.uniformMatrix3fv(nLoc, false, new Float32Array([
        1, 0, 0,
        0, 1, 0,
        0, 0, 1,
      ]));
      const viewPos = gl.getUniformLocation(prog, "u_viewPos");
      if (viewPos) {
        const az = this.camera.azim, el = this.camera.elev, d = this.camera.dist;
        const cx = this.camera.target[0] + d * Math.cos(el) * Math.sin(az);
        const cy = this.camera.target[1] + d * Math.cos(el) * Math.cos(az);
        const cz = this.camera.target[2] + d * Math.sin(el);
        gl.uniform3f(viewPos, cx, cy, cz);
      }
    }

    const n = this.mesh.indices.length;
    const type = n > 65535 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
    if (type === gl.UNSIGNED_INT && !gl.getExtension("OES_element_index_uint")) {
      gl.drawElements(gl.TRIANGLES, Math.min(n, 65535), gl.UNSIGNED_SHORT, 0);
      return;
    }
    if (type === gl.UNSIGNED_SHORT && this.mesh.indices instanceof Uint32Array) {
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(this.mesh.indices), gl.STATIC_DRAW);
    }
    gl.drawElements(gl.TRIANGLES, n, type, 0);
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
  model.on("change:shader", () => view.setShader(model.get("shader") || "custom"));
  requestAnimationFrame(() => view.draw());
}
