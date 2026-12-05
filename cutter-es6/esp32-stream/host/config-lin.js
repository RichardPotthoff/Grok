// Host build only: mcconfig does not generate mc/config for x-cli-lin, so the same keys as manifest.json
// "config" (and the mcconfig command line on the device) come from environment variables here:
// ESP32_STREAM_<key>, e.g. ESP32_STREAM_autostart=paced (see host/run-host.sh).
function hostEnv(name) @ "xs_host_getenv";
const keys = ["ssid", "password", "baud", "inflight", "autostart", "sliceMs", "ring", "hash", "httpPort",
  "txPin", "rxPin", "serialDevice", "exitWhenDone", "testBytes"];
const config = {};
for (const k of keys) { const v = hostEnv("ESP32_STREAM_" + k); if (v !== undefined) config[k] = v; }
export default config;
