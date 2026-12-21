import { AnyuiWidget, widgetManager } from "../anyui/anyui-model.js";
import { renderStage, renderScript, renderLog, renderGallery } from "./drawing-ui.js";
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
      lod: "surface", // v108h: "full" | "lines" | "surface" (v108k: default "surface")
      shader: "phong", // "phong" | "flat"
      showPlate: true,
      clipOn: false, // v102 (v100/v101 had clipMode)
      clipZ: null, // null = top of the mesh
      clipTop: [0.878, 0.478, 0.22, 1], // v102: inside color + alpha at the clip plane
      clipBot: [0.878, 0.478, 0.22, 1], // v102: inside color + alpha Δz below
      clipDz: 0.2,
    };
    super({ ...defaultState, ...initialState });
    this._esm = { render: renderPreview3d };
  }
  setMesh(mesh) {
    this.set("mesh", mesh);
    this.save_changes();
    if (this._view) this._view.setMesh(mesh);
  }
  setLod(lod) {
    const mode = lod === "lines" || lod === "surface" ? lod : "full";
    this.set("lod", mode);
    this.save_changes();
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
  /** v102: { on, top: [r,g,b,a], bot: [r,g,b,a], dz } */
  setClipSettings(c) {
    const was = this.get("clipOn") === true;
    if (c.on !== undefined) this.set("clipOn", !!c.on);
    if (Array.isArray(c.top)) this.set("clipTop", c.top.slice(0, 4));
    if (Array.isArray(c.bot)) this.set("clipBot", c.bot.slice(0, 4));
    if (+c.dz > 0) this.set("clipDz", +c.dz);
    // turning clipping on starts at the top of the mesh
    if (!was && this.get("clipOn") === true && this._view) this.set("clipZ", this._view.clipZ);
    this.save_changes();
  }
  setClipZ(z) {
    this.set("clipZ", z == null ? null : +z);
    this.save_changes();
    if (this._view) this._view.setClip({ z: z == null ? null : +z });
  }
  get clipOn() { return this.get("clipOn") === true; }
  get clipZ() { return this._view ? this._view.clipZ : this.get("clipZ"); }
  static {
    widgetManager.register_class(this);
  }
}
export class GalleryWidget extends AnyuiWidget {
  constructor(initialState = {}) {
    super({ items: [], cwd: "", ...initialState });
    this._esm = { render: renderGallery };
  }
  static {
    widgetManager.register_class(this);
  }
}
