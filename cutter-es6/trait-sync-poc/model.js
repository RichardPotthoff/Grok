// Minimal trait model in the style of anyui-model.js / anywidget:
// get(), set() buffers, save_changes() fires change:* then posts update_state to the bridge.
// remote updates use apply_remote(), which updates state and fires change:* but does NOT post back
// (this is what prevents echo loops).
export class TraitModel {
  constructor(state, bridge) { this.state = { ...state }; this._buffer = {}; this.listeners = {}; this.bridge = bridge; }
  get(k) { return this.state[k]; }
  set(k, v) { this._buffer[k] = v; this.state[k] = v; }
  on(ev, cb) { (this.listeners[ev] ||= []).push(cb); }
  trigger(ev, ...a) { (this.listeners[ev] || []).forEach((cb) => cb(...a)); }
  save_changes() {
    const changes = { ...this._buffer }; this._buffer = {};
    for (const [k, v] of Object.entries(changes)) this.trigger("change:" + k, v, "local");
    if (Object.keys(changes).length) this.bridge({ method: "update_state", state: changes });
  }
  apply_remote(changes) {
    for (const [k, v] of Object.entries(changes)) this.state[k] = v;
    for (const [k, v] of Object.entries(changes)) this.trigger("change:" + k, v, "remote");
  }
}
