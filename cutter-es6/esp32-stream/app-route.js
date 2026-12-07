/**
 * /app/, /app, /app/download: the single-file Drawing app, served from flash (v91).
 *
 * The page is a flash resource built by tools/build-app.py (appdata/cutter-app.gz = gzip, cutter-app.raw = the
 * same bytes uncompressed, cutter-app.meta = sizes + etag). Nothing is copied to RAM: the response body is a
 * Uint8Array VIEW of the resource, written in onWritable(count)-sized pieces (a few KB), so a transfer costs the
 * socket buffers only, not 70 KB / 240 KB of heap.
 *
 *   GET /app/ or /app          gzip (content-encoding: gzip) when the browser accepts it, else the raw page
 *   GET /app/download          the raw page, content-disposition: attachment; filename="cutter-drawing.html"
 *   GET /app/download?gz=1     the same with gzip + content-encoding (for testing what a browser saves)
 *
 * Policy while a G-code stream runs (isBusy() returns a message): REFUSED with 503 + retry-after. A page transfer
 * is ~71 KB of TCP (gzip) or 243 KB (download) plus a second socket; the stream's paced "ok" handshake and the
 * 10 ms heartbeat are what the printer feeds on, so the app waits until the stream has stopped. At most
 * `maxActive` (2) transfers at a time, the third gets 503 too. Injectable (Resource, isBusy, now) for host tests.
 */

const GZ = "cutter-app.gz", RAW = "cutter-app.raw", META = "cutter-app.meta";
const TEXT = "text/plain; charset=utf-8";

function refuse(status, retryAfter, message) {
  const body = ArrayBuffer.fromString(message + "\n");
  return {
    pos: 0,
    onResponse(response) {
      response.status = status;
      response.headers.set("content-type", TEXT);
      response.headers.set("content-length", body.byteLength);
      response.headers.set("cache-control", "no-store");
      if (retryAfter) response.headers.set("retry-after", retryAfter);
      this.respond(response);
    },
    onWritable(count) {
      const r = this.route, n = Math.min(count, body.byteLength - r.pos);
      if (n > 0) { this.write(new Uint8Array(body, r.pos, n)); r.pos += n; }
    },
  };
}

/** Does an Accept-Encoding header allow gzip (a "gzip" token whose q is not 0)? */
export function acceptsGzip(value) {
  if (!value) return false;
  for (const part of String(value).toLowerCase().split(",")) {
    const [tok, ...params] = part.trim().split(";");
    if (tok.trim() !== "gzip" && tok.trim() !== "*") continue;
    const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
    if (q !== undefined && !(Number(q.slice(2)) > 0)) continue;
    return true;
  }
  return false;
}

export function makeAppRoute({ Resource, isBusy = () => null, now = () => 0, log = () => {}, maxActive = 2, staleMs = 60000 }) {
  const active = new Map();   // token -> start time; entries older than staleMs are dropped (a client that vanished)
  let seq = 0;
  const exists = (name) => { try { return !!Resource.exists(name); } catch (e) { return false; } };
  const meta = () => {
    try { return JSON.parse(String.fromArrayBuffer(new Resource(META))); } catch (e) { return {}; }
  };

  function handle(request) {
    const p = request.path;
    const download = p === "/app/download";
    if (!download && p !== "/app" && p !== "/app/") return undefined;

    if (!exists(GZ) && !exists(RAW))
      return refuse(503, 0, "app not built: run `python3 esp32-stream/tools/build-app.py` in cutter-es6, then mcconfig again");
    const busy = isBusy();
    if (busy) return refuse(503, "30", "the app is not served while a stream is running (" + busy + "); try again when it has stopped");
    const t = now();
    for (const [k, t0] of active) if (t - t0 > staleMs) active.delete(k);
    if (active.size >= maxActive) return refuse(503, "5", "busy: " + active.size + " app transfers in progress; try again in a few seconds");

    const q = request.query || "";
    const wantGz = download ? /(^|&)gz=1(&|$)/.test(q) : acceptsGzip(request.headers && request.headers.get("accept-encoding"));
    const useGz = exists(GZ) && (wantGz || !exists(RAW));
    if (!useGz && !exists(RAW)) return refuse(406, 0, "this browser does not accept gzip and no uncompressed copy is in flash");
    const m = meta();
    const etag = m.etag ? '"' + m.etag + (useGz ? "-gz" : "") + '"' : "";
    const notModified = !download && etag && request.headers && request.headers.get("if-none-match") === etag;
    const token = ++seq;
    if (!notModified) active.set(token, t);
    const release = () => { active.delete(token); };

    return {
      pos: 0, data: undefined, size: 0,
      onResponse(response) {
        response.headers.set("content-type", "text/html; charset=utf-8");
        response.headers.set("x-content-type-options", "nosniff");
        response.headers.set("vary", "accept-encoding");
        if (etag) response.headers.set("etag", etag);
        if (notModified) {
          response.status = 304;
          response.headers.set("cache-control", "no-cache");
          response.headers.set("content-length", 0);
          this.respond(response);
          return;
        }
        const r = this.route;
        r.data = new Resource(useGz ? GZ : RAW);   // flash-mapped: no copy
        r.size = r.data.byteLength;
        response.headers.set("content-length", r.size);
        if (useGz) response.headers.set("content-encoding", "gzip");
        if (download) {
          response.headers.set("content-disposition", 'attachment; filename="cutter-drawing.html"');
          response.headers.set("cache-control", "no-store");
        } else
          response.headers.set("cache-control", "no-cache");   // revalidate with the etag: 304 after the first load
        log(`app: ${p}${q ? "?" + q : ""} ${useGz ? "gzip" : "raw"} ${r.size} B`);
        this.respond(response);
      },
      onWritable(count) {
        const r = this.route, n = Math.min(count, r.size - r.pos);
        if (n > 0) { this.write(new Uint8Array(r.data, r.pos, n)); r.pos += n; }
      },
      onDone: release,
      onError: release,
    };
  }
  return { handle, active };
}
