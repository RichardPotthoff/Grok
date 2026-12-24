// anyui/int-slider.js (adapted from RichardPotthoff/anyui)
function render({ model, el }) {
  el.classList.add("anyui-slider", "anyui-int-slider");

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

  const clampInt = (raw) => {
    let v = Math.round(Number(raw));
    const min = model.get("min"), max = model.get("max");
    if (Number.isFinite(min)) v = Math.max(Math.round(min), v);
    if (Number.isFinite(max)) v = Math.min(Math.round(max), v);
    return v;
  };

  const updateUI = () => {
    const isVert = model.get("orientation") === "vertical";
    const val = Math.round(Number(model.get("value") ?? 0));
    const min = model.get("min") ?? 0;
    const max = model.get("max") ?? 100;
    const step = Math.max(1, Math.round(Number(model.get("step") ?? 1)));
    const disabled = !!model.get("disabled");
    const unit = model.get("unit") || "";

    el.classList.toggle("anyui-slider-vertical", isVert);
    description.textContent = model.get("description") || "";
    unitEl.textContent = unit ? " " + unit : "";
    unitEl.style.display = unit ? "" : "none";

    slider.min = String(min);
    slider.max = String(max);
    slider.step = String(step);
    slider.value = String(val);
    slider.disabled = disabled;

    readout.min = String(min);
    readout.max = String(max);
    readout.step = String(step);
    readout.disabled = disabled;
    readout.value = String(val);
  };

  const onSlider = () => {
    const v = clampInt(slider.value);
    if (!Number.isFinite(v)) return;
    model.set("value", v);
    model.save_changes();
  };

  const onReadout = () => {
    const parsed = parseFloat(readout.value);
    if (!Number.isFinite(parsed)) {
      readout.value = String(Math.round(Number(model.get("value") ?? 0)));
      return;
    }
    const v = clampInt(parsed);
    model.set("value", v);
    model.save_changes();
  };

  slider.addEventListener("input", onSlider);
  readout.addEventListener("change", onReadout);

  const traits = ["value", "min", "max", "step", "orientation", "description", "unit", "disabled"];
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
