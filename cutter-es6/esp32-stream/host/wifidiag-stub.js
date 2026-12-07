/* Linux host build: no IDF Wi-Fi events. wifi-session.js still logs from onChanged; reason stays unknown. */
const WifiDiag = {
  native: false,
  BUF_WORDS: 1 + 16 * 3,
  install() {},
  take(out) {
    if (!out) return;
    const w = new Uint32Array(out.buffer, out.byteOffset, Math.min(WifiDiag.BUF_WORDS, out.byteLength >> 2));
    w[0] = 0;
  },
  setLog() {},
};
export default WifiDiag;
