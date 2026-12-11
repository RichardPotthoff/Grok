import { AnyuiWidget, widgetManager } from "../anyui/anyui-model.js";
import { renderStage, renderScript, renderLog, renderObjects } from "./drawing-ui.js";
import { renderPreview3d } from "./preview3d.js";

export class StageWidget extends AnyuiWidget {
  constructor(initialState = {}) {
    super({ strokes: [], ...initialState });
    this._esm = { render: renderStage };
  }
  fit() {
    return this._fit ? this._fit() : false;
  }
  static {
    widgetManager.register_class(this);
  }
}

export class ScriptWidget extends AnyuiWidget {
  constructor(initialState = {}) {
    super({ value: "", name: "Script", ...initialState });
    this._esm = { render: renderScript };
  }
  static {
    widgetManager.register_class(this);
  }
}

export class LogWidget extends AnyuiWidget {
  constructor(initialState = {}) {
    super({ lines: [], ...initialState });
    this._esm = { render: renderLog };
  }
  static {
    widgetManager.register_class(this);
  }
}

export class Preview3dWidget extends AnyuiWidget {
  constructor(initialState = {}) {
    const defaultState = {
      mesh: null,
      shader: "phong", // "phong" | "flat"
      showPlate: true,
      clipMode: "off", // v100: "off" | "seethrough" | "solid" | "depth"
      clipZ: null, // null = top of the mesh
      clipLayerH: 0.2,
    };
    super({ ...defaultState, ...initialState });
    this._esm = { render: renderPreview3d };
  }
  setMesh(mesh) {
    this.set("mesh", mesh);
    this.save_changes();
    if (this._view) this._view.setMesh(mesh);
  }
  setShader(shader) {
    const name = shader === "flat" ? "flat" : "phong";
    this.set("shader", name);
    this.save_changes();
    if (this._view) this._view.setShader(name);
  }
  setShowPlate(on) {
    this.set("showPlate", !!on);
    this.save_changes();
    if (this._view) this._view.setShowPlate(!!on);
  }
  setClipMode(mode) {
    const m = ["off", "seethrough", "solid", "depth"].includes(mode) ? mode : "off";
    this.set("clipMode", m);
    if (this._view) this._view.setClip(m);
    // turning clipping on starts at the top of the mesh
    if (m !== "off" && this._view) this.set("clipZ", this._view.clipZ);
    this.save_changes();
  }
  setClipZ(z) {
    this.set("clipZ", z == null ? null : +z);
    this.save_changes();
    if (this._view) this._view.setClip(undefined, z == null ? null : +z);
  }
  setClipLayerH(h) {
    const v = +h > 0 ? +h : 0.2;
    this.set("clipLayerH", v);
    this.save_changes();
    if (this._view) this._view.setClip(undefined, undefined, v);
  }
  get clipMode() { return this.get("clipMode") || "off"; }
  get clipZ() { return this._view ? this._view.clipZ : this.get("clipZ"); }
  get clipLayerH() { return this.get("clipLayerH") || 0.2; }
  static {
    widgetManager.register_class(this);
  }
}
export class ObjectsWidget extends AnyuiWidget {
  constructor(initialState = {}) {
    super({ items: [], ...initialState });
    this._esm = { render: renderObjects };
  }
  static {
    widgetManager.register_class(this);
  }
}
