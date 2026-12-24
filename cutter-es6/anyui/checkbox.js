// anyui/checkbox.js
function render({ model, el }) {
  const label = document.createElement("label");
  label.className = "anyui-checkbox";

  const input = document.createElement("input");
  input.type = "checkbox";

  const span = document.createElement("span");

  label.appendChild(input);
  label.appendChild(span);
  el.appendChild(label);

  const updateUI = () => {
    input.checked = !!model.get("value");
    input.disabled = !!model.get("disabled");
    span.textContent = model.get("description") || "";
  };

  const onChange = () => {
    model.set("value", !!input.checked);
    model.save_changes();
  };

  input.addEventListener("change", onChange);
  const traits = ["value", "description", "disabled"];
  traits.forEach((t) => model.on(`change:${t}`, updateUI));
  updateUI();

  return () => {
    traits.forEach((t) => model.off(`change:${t}`, updateUI));
    input.removeEventListener("change", onChange);
    label.remove();
  };
}

export default { render };
