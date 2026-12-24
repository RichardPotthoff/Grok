// anyui/int-slider-cls.js (adapted from RichardPotthoff/anyui)
import { AnyuiWidget, widgetManager } from './anyui-model.js';
import { loadCSS } from './css-loader.js'; //@exclude-iife

import _esm from './int-slider.js';
const _css_promise = loadCSS(new URL('./int-slider.css', import.meta.url).href); //@exclude-iife
//const _css_promise = Promise.resolve(); //@include-iife

export default class IntSlider extends AnyuiWidget {
  constructor(initialState = {}) {
    const defaults = {
      value: 0,
      min: 0,
      max: 100,
      step: 1,
      description: "",
      unit: "",
      orientation: "horizontal",
      disabled: false,
    };
    super({ ...defaults, ...initialState });
    this._esm = _esm;
    this._css_promise = _css_promise;
  }
  static { widgetManager.register_class(this); }
}
