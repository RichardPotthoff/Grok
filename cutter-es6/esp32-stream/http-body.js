/**
 * v92 HTTP helpers for the job / script routes of the Moddable embedded HTTP server (embedded:network/http/server).
 *
 *   bodyRoute(request, {maxBytes, begin(length) -> {chunk(view), end() -> result | Promise, abort?()}}, headers)
 *     reads a request body as it arrives (onReadable, this.read(count)) without buffering it unless the handler does,
 *     then answers with JSON: result = {status?, body} (or a thrown Error with .status). Bodies over maxBytes, or
 *     without content-length, are drained and refused (413 / 411) without calling begin().
 *   jsonRoute(status, obj, headers)        a JSON reply
 *   textRoute(status, type, text, headers) any text reply
 *   cors(origin, allowed)                  the CORS headers for this origin, or {} (see below)
 *
 * CORS (an offline copy of the app on http://localhost:8000 talking to http://10.0.0.39): only origins in the
 * allow-list get `access-control-allow-origin`; default http://localhost:* and http://127.0.0.1:*, plus the
 * config key `corsOrigins` (comma separated, "*" = any). POST /job requires content-type application/json,
 * so a cross-origin page cannot send a job as a "simple" request without the preflight that the allow-list refuses.
 */
/** v95: the Origin is the board itself (the app served from http://10.0.0.39/app/ sends Origin http://10.0.0.39 on
 *  POST): its host[:port] equals the request's Host header, or the board's own IP address */
export function sameOrigin(origin, host, ip) {
  const m = /^https?:\/\/([^\/]+)$/i.exec(String(origin || ""));
  if (!m) return false;
  const norm = (x) => String(x).toLowerCase().replace(/:(80|443)$/, "");
  const h = norm(m[1]);
  return (!!host && h === norm(host)) || (!!ip && (h === norm(ip) || h.split(":")[0] === norm(ip)));
}
export function corsAllowed(origin, extra, host, ip) {
  if (!origin) return false;
  if (sameOrigin(origin, host, ip)) return true;
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return true;
  if (!extra) return false;
  for (const o of String(extra).split(",")) {
    const t = o.trim();
    if (t && (t === "*" || t === origin)) return true;
  }
  return false;
}
export function cors(origin, extra, host, ip) {
  if (!corsAllowed(origin, extra, host, ip)) return null;
  return [["access-control-allow-origin", origin], ["vary", "origin"]];
}
export const PREFLIGHT = Object.freeze([
  ["access-control-allow-methods", "GET, POST, PUT, DELETE, OPTIONS"],
  ["access-control-allow-headers", "content-type"],
  ["access-control-allow-private-network", "true"],
  ["access-control-max-age", "600"],
].map(Object.freeze));

export function textRoute(status, type, text, headers) {
  const data = ArrayBuffer.fromString(text);
  return {
    pos: 0,
    onResponse(response) {
      response.status = status;
      response.headers.set("content-type", type);
      response.headers.set("content-length", data.byteLength);
      response.headers.set("cache-control", "no-store");
      if (headers) for (const [k, v] of headers) response.headers.set(k, v);
      this.respond(response);
    },
    onWritable(count) {
      const r = this.route, n = Math.min(count, data.byteLength - r.pos);
      if (n > 0) { this.write(new Uint8Array(data, r.pos, n)); r.pos += n; }
    },
  };
}
export const jsonRoute = (status, obj, headers) => textRoute(status, "application/json", JSON.stringify(obj), headers);

const msg = (e) => String(e && e.message !== undefined ? e.message : e);

export function bodyRoute(request, opts, headers) {
  const te = request.headers.get("transfer-encoding");
  const len = Number(request.headers.get("content-length"));
  let early = null, handler = null, data = null, pos = 0, status = 200;
  if (te && te.toLowerCase() !== "identity") early = [411, { ok: false, error: "send a content-length (chunked bodies are not supported)" }];
  else if (!(len >= 0) || request.headers.get("content-length") === undefined) early = [411, { ok: false, error: "content-length required" }];
  else if (len > opts.maxBytes) early = [413, { ok: false, error: "body too large: " + len + " > " + opts.maxBytes + " bytes" }];
  else {
    try { handler = opts.begin(len); } catch (e) { early = [e.status || 400, { ok: false, error: msg(e) }]; }
  }
  const fail = (e) => { if (handler && handler.abort) { try { handler.abort(); } catch (e2) {} } handler = null; early = [e.status || 400, { ok: false, error: msg(e) }]; };
  return {
    pos: 0,
    onReadable(count) {
      const b = this.read(count);           // drained even when refused, so the reply comes after the whole body
      if (!handler || early || !b) return;
      try { handler.chunk(new Uint8Array(b)); } catch (e) { fail(e); }
    },
    onResponse(response) {
      const conn = this;
      const send = (st, obj) => {
        status = st;
        data = ArrayBuffer.fromString(JSON.stringify(obj));
        response.status = status;
        response.headers.set("content-type", "application/json");
        response.headers.set("content-length", data.byteLength);
        response.headers.set("cache-control", "no-store");
        if (headers) for (const [k, v] of headers) response.headers.set(k, v);
        conn.respond(response);
      };
      if (early) { send(early[0], early[1]); return; }
      let r;
      try { r = handler.end(); } catch (e) { send(e.status || 500, { ok: false, error: msg(e) }); return; }
      Promise.resolve(r).then(
        (v) => send((v && v.status) || 200, v && v.body !== undefined ? v.body : v),
        (e) => send(e.status || 500, { ok: false, error: msg(e) }),
      );
    },
    onWritable(count) {
      const n = Math.min(count, data.byteLength - pos);
      if (n > 0) { this.write(new Uint8Array(data, pos, n)); pos += n; }
    },
    onError() { if (handler && handler.abort) { try { handler.abort(); } catch (e) {} } handler = null; },
  };
}
