/**
 * v107g: GET /sync, one WebSocket that pushes the progress traits to the app (es6/sync-schema.js) instead of the app
 * polling /status and /progress (each poll a new HTTP request; the board crashed when the app polled during long jobs).
 *
 *   makeSyncHub({WebSocket, Timer, fill, log, everyMs})  -> {attach(socket, binary), close(), get clients()}
 *     fill(o) writes the current trait values into o (hash, state, mode, lines, acks, bytes, z, free, name)
 *     attach(): the socket the HTTP server detached after the 101 handshake; one client at a time (a new one closes the
 *     old one). On connect every trait is sent, then every everyMs only the ones that changed:
 *     binary = false: one JSON text frame {"lines":38913,"acks":38909}; binary = true: one binary frame of
 *     [id u8][value] per numeric trait (sync-schema encode), text traits (name) as a JSON text frame.
 * Preloaded: nothing mutable at module level (XS freezes it into flash); the hub, its buffer and state are made when
 * main.js calls makeSyncHub on the first /sync request.
 */
import { TRAITS, TEXT_TRAITS, encode } from "es6/sync-schema";

export function makeSyncHub({ WebSocket, Timer, fill, log, everyMs = 1000 }) {
  let client = null, binary = false, writable = 0, timer = null, full = true, count = 0;
  const cur = {}, last = {}, changed = [];
  const buf = new ArrayBuffer(64), view = new DataView(buf);
  function drop(c, why) {
    if (client !== c) return;
    client = null;
    if (timer) { Timer.clear(timer); timer = null; }
    log("sync: client " + why);
  }
  function send(c, data, bin) {
    if (data.byteLength + 10 > writable) return false;     // the next tick sends the newer values (no queue)
    writable = c.write(data, { binary: bin });
    return true;
  }
  function tick() {
    const c = client;
    if (!c || !writable) return;
    fill(cur);
    changed.length = 0;
    for (const t of TRAITS) if (full || cur[t[1]] !== last[t[1]]) changed.push(t[1]);
    let text = null;
    for (const k of TEXT_TRAITS) if (full || cur[k] !== last[k]) { text = text || {}; text[k] = cur[k] || ""; }
    if (!changed.length && !text) return;
    try {
      let ok = true;
      if (binary) {
        if (changed.length) ok = send(c, new Uint8Array(buf, 0, encode(view, cur, changed)), true);
        if (ok && text) ok = send(c, ArrayBuffer.fromString(JSON.stringify(text)), false);
      }
      else {
        const o = text || {};
        for (const k of changed) o[k] = cur[k];
        ok = send(c, ArrayBuffer.fromString(JSON.stringify(o)), false);
      }
      if (!ok) return;
      for (const t of TRAITS) last[t[1]] = cur[t[1]];
      for (const k of TEXT_TRAITS) last[k] = cur[k];
      full = false;
    } catch (e) {
      try { c.close(); } catch (e2) {}
      drop(c, "write error " + e);
    }
  }
  return {
    attach(socket, bin) {
      if (client) { const old = client; drop(old, "replaced by a new one"); try { old.close(); } catch (e) {} }
      binary = !!bin; writable = 0; full = true; count++;
      const c = new WebSocket({
        attach: socket,
        onReadable(n) { if (n) this.read(n); },        // the app sends nothing; anything it does send is discarded
        onWritable(n) { if (client && client !== this) return;   // (client is still null if this runs inside the constructor)
          const first = !writable; writable = n; if (first) tick(); },
        onClose() { drop(c, "closed"); },
        onError() { drop(c, "error"); },
      });
      client = c;
      timer = Timer.repeat(tick, everyMs);
      log("sync: client " + count + " connected (" + (binary ? "ws-bin" : "ws-json") + ")");
    },
    close() { if (client) { const c = client; drop(c, "closed by the board"); try { c.close(); } catch (e) {} } },
    get clients() { return client ? 1 : 0; },
  };
}
