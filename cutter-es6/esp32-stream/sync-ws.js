/**
 * v107g: GET /sync, one WebSocket that pushes the progress traits to the app (es6/sync-schema.js) instead of the app
 * polling /status and /progress (each poll a new HTTP request; the board crashed when the app polled during long jobs).
 *
 *   makeSyncHub({WebSocket, Timer, fill, log, everyMs})  -> {attach(socket), close(), get clients()}
 *     fill(o) writes the current trait values into o (hash, state, mode, lines, acks, bytes, z, free, name)
 *     attach(): the socket the HTTP server detached after the 101 handshake; one client at a time (a new one closes the
 *     old one). On connect every trait is sent, then every everyMs only the ones that changed, as one JSON text frame
 *     {"lines":38913,"acks":38909} (ws-json; v107i: the only format).
 * Preloaded: nothing mutable at module level (XS freezes it into flash); the hub and its state are made when
 * main.js calls makeSyncHub on the first /sync request.
 */
import { TRAITS, TEXT_TRAITS } from "es6/sync-schema";

export function makeSyncHub({ WebSocket, Timer, fill, log, everyMs = 1000 }) {
  let client = null, writable = 0, timer = null, full = true, count = 0;
  const cur = {}, last = {}, changed = [];
  function drop(c, why) {
    if (client !== c) return;
    client = null;
    if (timer) { Timer.clear(timer); timer = null; }
    log("sync: client " + why);
  }
  function send(c, data) {
    if (data.byteLength + 10 > writable) return false;     // the next tick sends the newer values (no queue)
    writable = c.write(data, { binary: false });
    return true;
  }
  function tick() {
    const c = client;
    if (!c || !writable) return;
    fill(cur);
    changed.length = 0;
    for (const t of TRAITS) if (full || cur[t] !== last[t]) changed.push(t);
    let text = null;
    for (const k of TEXT_TRAITS) if (full || cur[k] !== last[k]) { text = text || {}; text[k] = cur[k] || ""; }
    if (!changed.length && !text) return;
    try {
      const o = text || {};
      for (const k of changed) o[k] = cur[k];
      const ok = send(c, ArrayBuffer.fromString(JSON.stringify(o)));
      if (!ok) return;
      for (const t of TRAITS) last[t] = cur[t];
      for (const k of TEXT_TRAITS) last[k] = cur[k];
      full = false;
    } catch (e) {
      try { c.close(); } catch (e2) {}
      drop(c, "write error " + e);
    }
  }
  return {
    attach(socket) {
      if (client) { const old = client; drop(old, "replaced by a new one"); try { old.close(); } catch (e) {} }
      writable = 0; full = true; count++;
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
      log("sync: client " + count + " connected (ws-json)");
    },
    close() { if (client) { const c = client; drop(c, "closed by the board"); try { c.close(); } catch (e) {} } },
    get clients() { return client ? 1 : 0; },
  };
}
