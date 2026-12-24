// anyui/checkbox-cls.js
import { AnyuiWidget, widgetManager } from './anyui-model.js';
import { loadCSS } from './css-loader.js'; //@exclude-iife

import _esm from './checkbox.js';
const _css_promise = loadCSS(new URL('./checkbox.css', import.meta.url).href); //@exclude-iife
//const _css_promise = Promise.resolve(); //@include-iife

export default class Checkbox extends AnyuiWidget {
  constructor(initialState = {}) {
    const defaults = { value: false, description: "", disabled: false };
    super({ ...defaults, ...initialState });
    this._esm = _esm;
    this._css_promise = _css_promise;
  }
  static { widgetManager.register_class(this); }
}
