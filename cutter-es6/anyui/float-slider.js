// anyui/float-slider.js (adapted from RichardPotthoff/anyui)
function render({ model, el }) {
  el.classList.add("anyui-slider");

  const header = document.createElement("div");
  header.className = "anyui-slider-head";

  const description = document.createElement("label");
  description.className = "anyui-slider-label";

  const valWrap = document.createElement("span");
  valWrap.className = "anyui-slider-val";

  const readout = document.createElement("input");
  readout.type = "number";
  readout.className = "anyui-slider-num";

  const unitEl = document.createElement("span");
  unitEl.className = "anyui-slider-unit";

  valWrap.appendChild(readout);
  valWrap.appendChild(unitEl);
  header.appendChild(description);
  header.appendChild(valWrap);

  const slider = document.createElement("input");
  slider.type = "range";
  slider.className = "anyui-slider-range";

  el.appendChild(header);
  el.appendChild(slider);

  const formatValue = (val) => {
    const n = Number(val);
    if (!Number.isFinite(n)) return "0";
    const fmt = model.get("readout_format");
    if (fmt) {
      const m = String(fmt).match(/\.(\d+)f/);
      if (m) return n.toFixed(parseInt(m[1], 10));
    }
    return String(Number(n.toPrecision(12)));
  };

  const updateUI = () => {
    const isVert = model.get("orientation") === "vertical";
    const val = model.get("value") ?? 0;
    const min = model.get("min");
    const max = model.get("max");
    const step = model.get("step");
    const disabled = !!model.get("disabled");
    const unit = model.get("unit") || "";

    el.classList.toggle("anyui-slider-vertical", isVert);
    description.textContent = model.get("description") || "";
    unitEl.textContent = unit ? " " + unit : "";
    unitEl.style.display = unit ? "" : "none";

    slider.min = min ?? 0;
    slider.max = max ?? 1;
    slider.step = step != null && step > 0 ? step : "any";
    slider.value = String(val);
    slider.disabled = disabled;

    readout.min = min ?? "";
    readout.max = max ?? "";
    readout.step = step != null && step > 0 ? step : "any";
    readout.disabled = disabled;
    if (document.activeElement !== readout) {
      readout.value = formatValue(val);
    } else {
      // External trait change (e.g. Reset) still updates readout even if focused
      const cur = parseFloat(readout.value);
      if (!Number.isFinite(cur) || Math.abs(cur - Number(val)) > 1e-12) {
        readout.value = formatValue(val);
      }
    }
  };

  const onSlider = () => {
    const v = parseFloat(slider.value);
    if (!Number.isFinite(v)) return;
    model.set("value", v);
    model.save_changes();
  };

  const onReadout = () => {
    let v = parseFloat(readout.value);
    if (!Number.isFinite(v)) {
      readout.value = formatValue(model.get("value") ?? 0);
      return;
    }
    const min = model.get("min"), max = model.get("max");
    if (Number.isFinite(min)) v = Math.max(min, v);
    if (Number.isFinite(max)) v = Math.min(max, v);
    model.set("value", v);
    model.save_changes();
  };

  slider.addEventListener("input", onSlider);
  readout.addEventListener("change", onReadout);

  const traits = ["value", "min", "max", "step", "orientation", "description", "unit", "readout_format", "disabled"];
  traits.forEach((t) => model.on(`change:${t}`, updateUI));
  updateUI();

  return () => {
    traits.forEach((t) => model.off(`change:${t}`, updateUI));
    slider.removeEventListener("input", onSlider);
    readout.removeEventListener("change", onReadout);
    header.remove();
    slider.remove();
  };
}

export default { render };
