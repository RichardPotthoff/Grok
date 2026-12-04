import { generate } from "./gcode-job.js";
onmessage = async (e) => {
  const { seq, src, name } = e.data;
  const r = await generate(src, name);
  postMessage({ seq, r });
};
