/**
 * v107g: the progress traits the board pushes to the app over the /sync WebSocket (esp32-stream/README.md "v107g").
 * Shared by the board (esp32-stream/main.js, preloaded: constants only, nothing mutable at module level) and the app
 * (es6/device-client.js makeBoardLink).
 *
 *   TRAITS   names of the numeric traits (JSON numbers as the board reports them)
 */
export const TRAITS = Object.freeze(["hash", "state", "mode", "lines", "acks", "bytes", "z", "free"]);
export const TEXT_TRAITS = Object.freeze(["name"]);
