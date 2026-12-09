/*
 * Wi-Fi station with retry for the Moddable ESP32 ECMA-419 interface
 * (`embedded:network/interface/wifi`). ESP-IDF reports connection=200 on every
 * STA_DISCONNECTED and does not retry by itself. Moddable does not pass the
 * disconnect reason to JS (onChanged is only "connection" / "address"; the
 * older wifi module's second argument is 0 or -1). v89: an optional WifiDiag
 * native helper (wifidiag-native.c) registers a second IDF event handler and
 * returns the reason code; without it, events are still logged from onChanged
 * with reason "unknown".
 *
 * v90: the first failure (any reason, typically 202 AUTH_FAIL after a reset) retries
 * immediately (retryMs, default 0) with no scan and no hint. Hardware (boot 7d07a32a):
 * the Xfinity AP rejects the first 802.11 auth for a MAC it still thinks is associated;
 * the password is fine and DHCP is not involved. The diagnostic scan and hint run only
 * if a later attempt also fails. After that first retry, backoff is 1, 2, 4, … s, capped
 * at 10 s, forever. After readyMs (20 s) without an IP, onTimeout() runs once so the
 * boot chain can continue; retries keep going. onUp() is the first IP, onReup() a later one.
 *
 * A 0 ms first retry is safe: JS onChanged is delivered after the IDF STA_DISCONNECTED
 * handler has returned, so esp_wifi_connect() is not re-entered from the event callback.
 * No extra tick is required.
 *
 * Timer, now, WiFi, log and optional WifiDiag are injected so the state machine
 * can be tested under Node with a mock radio (host/test-wifi-session.js).
 *
 * Knobs:
 *   retryMs           delay before the first retry (default 0); later retries use backoff
 *   preDisconnect     call wifi.disconnect() before the first connect() (v89 experiment)
 *   attemptTimeoutMs  if still not up after this many ms, disconnect and retry
 *   idfLog            WifiDiag.setLog(3) so IDF `wifi:state: …` lines appear
 */
const BACKOFF0 = 1000, BACKOFF_CAP = 10000, READY_MS = 20000;
const EVT_ASSOCIATED = 1, EVT_DISCONNECT = 2, EVT_GOTIP = 3;
const DIAG_WORDS = 1 + 16 * 3;

/** IDF wifi_err_reason_t (esp_wifi_types_generic.h). 4 is ASSOC_EXPIRE in older IDF, DISASSOC_DUE_TO_INACTIVITY in 6.1. */
export const WIFI_REASONS = {
  1: "UNSPECIFIED", 2: "AUTH_EXPIRE", 3: "AUTH_LEAVE", 4: "ASSOC_EXPIRE",
  5: "ASSOC_TOOMANY", 6: "CLASS2_FROM_NONAUTH", 7: "CLASS3_FROM_NONASSOC",
  8: "ASSOC_LEAVE", 9: "ASSOC_NOT_AUTHED", 14: "MIC_FAILURE",
  15: "4WAY_HANDSHAKE_TIMEOUT", 16: "GROUP_KEY_UPDATE_TIMEOUT", 17: "IE_IN_4WAY_DIFFERS",
  23: "802_1X_AUTH_FAILED", 200: "BEACON_TIMEOUT", 201: "NO_AP_FOUND",
  202: "AUTH_FAIL", 203: "ASSOC_FAIL", 204: "HANDSHAKE_TIMEOUT",
  205: "CONNECTION_FAIL", 206: "AP_TSF_RESET", 207: "ROAMING",
  210: "NO_AP_FOUND_W_COMPATIBLE_SECURITY", 211: "NO_AP_FOUND_IN_AUTHMODE_THRESHOLD",
  212: "NO_AP_FOUND_IN_RSSI_THRESHOLD",
};

export function wifiReasonName(code) {
  if (code === undefined || code === null) return "unknown";
  return WIFI_REASONS[code] || ("REASON_" + code);
}

export { BACKOFF0, BACKOFF_CAP, READY_MS, EVT_ASSOCIATED, EVT_DISCONNECT, EVT_GOTIP };

export function nextBackoff(ms) {
  const n = ms * 2;
  return n > BACKOFF_CAP ? BACKOFF_CAP : n;
}

function connectOptions(ssid, password) {
  return password ? { SSID: ssid, password: password } : { SSID: ssid };
}

function pullNative(WifiDiag, buf) {
  if (!WifiDiag || !WifiDiag.take) return [];
  try {
    const out = buf || new Uint8Array(DIAG_WORDS * 4);
    WifiDiag.take(out);
    const w = new Uint32Array(out.buffer, out.byteOffset, DIAG_WORDS);
    const n = w[0], evs = [];
    for (let i = 0; i < n && i < 16; i++) evs.push({ kind: w[1 + i * 3], reason: w[2 + i * 3], tMs: w[3 + i * 3] });
    return evs;
  } catch (e) {
    return [];
  }
}

export function startWiFi(options) {
  const WiFi = options.WiFi, Timer = options.Timer, log = options.log;
  const now = options.now;
  const ssid = options.ssid, password = options.password;
  const readyMs = options.readyMs === undefined ? READY_MS : options.readyMs;
  const WifiDiag = options.WifiDiag || null;
  const preDisconnect = !!options.preDisconnect;
  const attemptTimeoutMs = options.attemptTimeoutMs | 0;
  const idfLog = !!options.idfLog;
  const retryMs = options.retryMs === undefined || options.retryMs === null ? 0 : Math.max(0, options.retryMs | 0);
  const info = options.info || { state: "off" };
  const callbacks = {
    onUp: options.onUp,
    onReup: options.onReup,
    onDown: options.onDown,
    onTimeout: options.onTimeout,
  };

  if (!ssid) {
    log("wifi: no ssid (mcconfig ... ssid=NAME password=SECRET)");
    info.state = "off";
    if (callbacks.onTimeout) callbacks.onTimeout();
    return { info: info, close: function () {}, leave: function () {} };
  }

  const t0 = now();
  let attempt = 0, delay = BACKOFF0, phase = "idle";
  let hadIp = false, upOnce = false, timeoutOnce = false, scanned = false;
  let failStreak = 0, firstRetryDone = false;
  let retryTimer = null, readyTimer = null, attemptTimer = null, wifi = null;
  let everCalledConnect = false, sawConnecting = false, associatedThis = false;
  let didPreDisconnect = false;
  let leaving = false;           // v95: leave() before a restart: no more retries
  const diagBuf = new Uint8Array(DIAG_WORDS * 4);
  if (!info.attemptsLog) info.attemptsLog = [];
  if (!info.events) info.events = [];

  function elapsed() { return now() - t0; }
  function setInfo(partial) {
    for (const k in partial) info[k] = partial[k];
  }
  function clearRetry() {
    if (retryTimer && Timer.clear) Timer.clear(retryTimer);
    retryTimer = null;
  }
  function clearAttemptTimer() {
    if (attemptTimer && Timer.clear) Timer.clear(attemptTimer);
    attemptTimer = null;
  }
  function rec() {
    let a = info.attemptsLog[info.attemptsLog.length - 1];
    if (!a || a.n !== attempt) {
      a = { n: attempt, startMs: elapsed(), associated: false };
      if (info.attemptsLog.length >= 16) info.attemptsLog.shift();
      info.attemptsLog.push(a);
    }
    return a;
  }
  function pushEvent(row) {
    if (info.events.length >= 32) info.events.shift();
    info.events.push(row);
  }
  function applyNative(evs) {
    for (let i = 0; i < evs.length; i++) {
      const ev = evs[i];
      if (ev.kind === EVT_ASSOCIATED) {
        associatedThis = true;
        const a = attempt ? rec() : null;
        if (a) a.associated = true;
        const ms = elapsed();
        log("wifi: associated at " + ms + " ms (attempt " + attempt + ")");
        pushEvent({ event: "associated", ms: ms, attempt: attempt });
      } else if (ev.kind === EVT_DISCONNECT && ev.reason) {
        const a = attempt ? rec() : null;
        if (a) {
          a.fail = a.fail || { ms: elapsed(), reason: ev.reason, name: wifiReasonName(ev.reason) };
          a.associated = a.associated || associatedThis;
        }
      }
    }
  }

  function tryConnect() {
    const c = wifi.connection;
    if (c === 300) {
      log("wifi: attempt " + (attempt + 1) + " skipped (already connecting) at " + elapsed() + " ms");
      return;
    }
    if (c >= 500) return;
    attempt++;
    associatedThis = false;
    sawConnecting = false;
    setInfo({ state: "connecting", attempts: attempt });
    phase = "connecting";
    rec();
    try {
      everCalledConnect = true;
      wifi.connect(connectOptions(ssid, password));
      if (wifi.connection === 300) sawConnecting = true;
      log("wifi: attempt " + attempt + " at " + elapsed() + " ms");
      pushEvent({ event: "connect", ms: elapsed(), attempt: attempt });
      if (attemptTimeoutMs > 0) {
        clearAttemptTimer();
        const which = attempt, limit = attemptTimeoutMs;
        attemptTimer = Timer.set(function () {
          attemptTimer = null;
          if (phase !== "connecting" || attempt !== which) return;
          log("wifi: attempt " + which + " timed out after " + limit + " ms; disconnecting");
          pushEvent({ event: "attemptTimeout", ms: elapsed(), attempt: which, delayMs: limit });
          try { if (wifi.disconnect) wifi.disconnect(); } catch (e) {}
        }, attemptTimeoutMs);
      }
    } catch (e) {
      log("wifi: attempt " + attempt + " failed to start (" + e + ") at " + elapsed() + " ms");
      scheduleRetry();
    }
  }

  function scheduleRetry() {
    if (retryTimer || leaving) return;
    phase = "waiting";
    let wait;
    if (!firstRetryDone) {
      firstRetryDone = true;
      wait = retryMs;
    } else {
      wait = delay;
      delay = nextBackoff(delay);
    }
    const a = rec();
    a.retryMs = wait;
    log("wifi: retry in " + wait + " ms (attempt " + attempt + ", " + elapsed() + " ms elapsed)");
    pushEvent({ event: "retry", ms: elapsed(), attempt: attempt, delayMs: wait });
    // wait 0: call connect() now. Safe because onChanged already runs after the IDF
    // disconnect handler has returned (no extra tick needed).
    if (wait <= 0) {
      tryConnect();
      return;
    }
    retryTimer = Timer.set(function () {
      retryTimer = null;
      tryConnect();
    }, wait);
  }

  function scanThenRetry() {
    if (scanned) { scheduleRetry(); return; }
    scanned = true;
    phase = "scanning";
    let found = null, others = 0;
    try {
      wifi.scan({
        onFound: function (r) {
          if (r && r.SSID === ssid) found = r;
          else others++;
        },
        onComplete: function () {
          if (found) {
            const ch = found.channel, rssi = found.RSSI, sec = found.security;
            log("wifi: scan found \"" + ssid + "\" ch=" + ch + " rssi=" + rssi + " security=" + sec + "; " + others + " other network(s)");
            setInfo({ scan: { found: true, channel: ch, rssi: rssi, security: sec, others: others } });
          } else {
            log("wifi: scan did not find \"" + ssid + "\" (" + others + " other network(s) visible)");
            setInfo({ scan: { found: false, others: others } });
          }
          log("wifi: hint: one AUTH_FAIL (or AUTH_EXPIRE / ASSOC_FAIL) on the first attempt then a successful join is normal — the router often rejects 802.11 auth for a MAC it still thinks is associated after a reset, and the password is fine. This scan runs only because a later attempt also failed. Typical causes then are a wrong password, a 5 GHz-only SSID (this ESP32 is 2.4 GHz only), WPA3-only security, or special characters in the password mangled by the mcconfig command line (see README)");
          scheduleRetry();
        },
      });
    } catch (e) {
      log("wifi: scan failed (" + e + ")");
      setInfo({ scan: { error: String(e) } });
      scheduleRetry();
    }
  }

  function onUp() {
    const ip = wifi.address, connectMs = elapsed();
    associatedThis = true;
    const a = rec();
    a.associated = true;
    a.ip = ip;
    a.gotIpMs = connectMs;
    if (info.firstAttemptAssociated === undefined) info.firstAttemptAssociated = true;
    setInfo({ state: "up", ip: ip, ssid: wifi.SSID || ssid, connectMs: connectMs, attempts: attempt });
    log("wifi: IP address " + ip + "  (attempt " + attempt + ", connect " + connectMs + " ms)");
    pushEvent({ event: "gotIP", ms: connectMs, attempt: attempt, ip: ip });
    delay = BACKOFF0;
    failStreak = 0;
    firstRetryDone = false;
    if (!upOnce) {
      upOnce = true;
      if (callbacks.onUp) callbacks.onUp(info);
    } else if (callbacks.onReup) {
      callbacks.onReup(info);
    }
  }

  function onChanged(property) {
    if (property !== "connection" && property !== "address") return;
    if (!everCalledConnect) return;
    const native = pullNative(WifiDiag, diagBuf);
    applyNative(native);
    const c = this.connection;
    if (c === 300) sawConnecting = true;
    if (c === 400) {
      if (!associatedThis) {
        associatedThis = true;
        const a = rec();
        a.associated = true;
        log("wifi: associated at " + elapsed() + " ms (attempt " + attempt + ")");
        pushEvent({ event: "associated", ms: elapsed(), attempt: attempt });
      }
      return;
    }
    if (c >= 500) {
      if (phase === "up" && info.ip === this.address) return;
      clearRetry();
      clearAttemptTimer();
      const wasUp = phase === "up";
      phase = "up";
      hadIp = true;
      if (!wasUp || info.ip !== this.address) onUp();
      return;
    }
    if (c <= 200) {
      if (!sawConnecting) return;
      if (phase === "waiting" || phase === "scanning") return;
      clearAttemptTimer();
      const wasUp = phase === "up" || hadIp && info.state === "up";
      const a = rec();
      let reason, name = "unknown";
      for (let i = native.length - 1; i >= 0; i--) {
        if (native[i].kind === EVT_DISCONNECT) { reason = native[i].reason; name = wifiReasonName(reason); break; }
      }
      if (reason !== undefined) {
        a.fail = { ms: elapsed(), reason: reason, name: name };
      } else if (!a.fail) {
        a.fail = { ms: elapsed(), name: "unknown" };
      } else {
        reason = a.fail.reason;
        name = a.fail.name || "unknown";
      }
      a.associated = a.associated || associatedThis;
      if (attempt === 1 && info.firstAttemptAssociated === undefined) info.firstAttemptAssociated = !!a.associated;
      const why = reason !== undefined ? (reason + " " + name) : "unknown";
      log("wifi: disconnect " + why + " at " + elapsed() + " ms (attempt " + attempt + ", associated " + (a.associated ? "yes" : "no") + ")");
      pushEvent({ event: "disconnect", ms: elapsed(), attempt: attempt, reason: reason, name: name, associated: !!a.associated });
      setInfo({ state: "down", ip: undefined, attempts: attempt });
      phase = "down";
      sawConnecting = false;
      if (wasUp && callbacks.onDown) callbacks.onDown(info);
      failStreak++;
      if (failStreak === 1) scheduleRetry();
      else if (!scanned) scanThenRetry();
      else scheduleRetry();
    }
  }

  wifi = new WiFi({ onChanged: onChanged });
  if (WifiDiag && WifiDiag.install) {
    try { WifiDiag.install(); } catch (e) { log("wifi: WifiDiag.install failed (" + e + ")"); }
  }
  if (idfLog && WifiDiag && WifiDiag.setLog) {
    try { WifiDiag.setLog(3); log("wifi: idf wifi log level INFO"); } catch (e) {}
  }
  setInfo({ state: "connecting", attempts: 0, ssid: ssid });
  if (preDisconnect && wifi.disconnect) {
    didPreDisconnect = true;
    try { wifi.disconnect(); log("wifi: pre-disconnect before first connect"); } catch (e) { log("wifi: pre-disconnect failed (" + e + ")"); }
    pushEvent({ event: "preDisconnect", ms: elapsed(), attempt: 0 });
  }
  if (readyMs > 0) {
    readyTimer = Timer.set(function () {
      readyTimer = null;
      if (upOnce || timeoutOnce) return;
      timeoutOnce = true;
      log("wifi: no IP after " + elapsed() + " ms; continuing without Wi-Fi, still retrying");
      if (callbacks.onTimeout) callbacks.onTimeout();
    }, readyMs);
  }
  tryConnect();

  return {
    info: info,
    /** v95: before a restart: stop retrying and disconnect, so the access point sees the station leave */
    leave: function () {
      leaving = true;
      clearRetry();
      clearAttemptTimer();
      if (readyTimer && Timer.clear) Timer.clear(readyTimer);
      readyTimer = null;
      try { if (wifi && wifi.disconnect) { wifi.disconnect(); log("wifi: disconnected before the restart"); } }
      catch (e) { log("wifi: disconnect before the restart failed (" + e + ")"); }
    },
    close: function () {
      clearRetry();
      clearAttemptTimer();
      if (readyTimer && Timer.clear) Timer.clear(readyTimer);
      readyTimer = null;
      if (wifi && wifi.close) wifi.close();
    },
  };
}
