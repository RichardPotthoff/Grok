/*
 * Wi-Fi station with retry for the Moddable ESP32 ECMA-419 interface
 * (`embedded:network/interface/wifi`). ESP-IDF reports connection=200 on every
 * STA_DISCONNECTED and does not retry by itself; the reason code is not exposed.
 * connect() throws "already connecting" if called while connection===300.
 * `secure` is ignored by the native bind and is not passed.
 *
 * Backoff: 1, 2, 4, … s, capped at 10 s, retrying forever. After readyMs (20 s)
 * without an IP, onTimeout() runs once so the boot chain can continue; retries
 * keep going in the background. onUp() is the first IP, onReup() a later one.
 *
 * Timer, now, WiFi and log are injected so the state machine can be tested
 * under Node with a mock radio (host/test-wifi-session.js).
 */
const BACKOFF0 = 1000, BACKOFF_CAP = 10000, READY_MS = 20000;

export { BACKOFF0, BACKOFF_CAP, READY_MS };

export function nextBackoff(ms) {
  const n = ms * 2;
  return n > BACKOFF_CAP ? BACKOFF_CAP : n;
}

function connectOptions(ssid, password) {
  return password ? { SSID: ssid, password: password } : { SSID: ssid };
}

export function startWiFi(options) {
  const WiFi = options.WiFi, Timer = options.Timer, log = options.log;
  const now = options.now;
  const ssid = options.ssid, password = options.password;
  const readyMs = options.readyMs === undefined ? READY_MS : options.readyMs;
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
    return { info: info, close: function () {} };
  }

  const t0 = now();
  let attempt = 0, delay = BACKOFF0, phase = "idle";
  let hadIp = false, upOnce = false, timeoutOnce = false, scanned = false;
  let retryTimer = null, readyTimer = null, wifi = null;
  let everCalledConnect = false;

  function elapsed() { return now() - t0; }
  function setInfo(partial) {
    for (const k in partial) info[k] = partial[k];
  }
  function clearRetry() {
    if (retryTimer && Timer.clear) Timer.clear(retryTimer);
    retryTimer = null;
  }

  function tryConnect() {
    const c = wifi.connection;
    if (c === 300) {
      log("wifi: attempt " + (attempt + 1) + " skipped (already connecting) at " + elapsed() + " ms");
      return;
    }
    if (c >= 500) return;
    attempt++;
    setInfo({ state: "connecting", attempts: attempt });
    phase = "connecting";
    try {
      everCalledConnect = true;
      wifi.connect(connectOptions(ssid, password));
      log("wifi: attempt " + attempt + " at " + elapsed() + " ms");
    } catch (e) {
      log("wifi: attempt " + attempt + " failed to start (" + e + ") at " + elapsed() + " ms");
      scheduleRetry();
    }
  }

  function scheduleRetry() {
    if (retryTimer) return;
    phase = "waiting";
    const wait = delay;
    delay = nextBackoff(delay);
    log("wifi: retry in " + wait + " ms (attempt " + attempt + ", " + elapsed() + " ms elapsed)");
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
        onFound: function (rec) {
          if (rec && rec.SSID === ssid) found = rec;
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
          log("wifi: hint: typical causes are a wrong password, a 5 GHz-only SSID (this ESP32 is 2.4 GHz only), WPA3-only security, or special characters in the password mangled by the mcconfig command line (see README)");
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
    setInfo({ state: "up", ip: ip, ssid: wifi.SSID || ssid, connectMs: connectMs, attempts: attempt });
    log("wifi: IP address " + ip + "  (attempt " + attempt + ", connect " + connectMs + " ms)");
    delay = BACKOFF0;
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
    const c = this.connection;
    if (c >= 500) {
      if (phase === "up" && info.ip === this.address) return;
      clearRetry();
      const wasUp = phase === "up";
      phase = "up";
      hadIp = true;
      if (!wasUp || info.ip !== this.address) onUp();
      return;
    }
    if (c <= 200) {
      if (phase === "waiting" || phase === "scanning") return;
      const wasUp = phase === "up" || hadIp && info.state === "up";
      log("wifi: disconnected (attempt " + attempt + ", " + elapsed() + " ms)");
      setInfo({ state: "down", ip: undefined, attempts: attempt });
      phase = "down";
      if (wasUp && callbacks.onDown) callbacks.onDown(info);
      if (!scanned) scanThenRetry();
      else scheduleRetry();
    }
  }

  wifi = new WiFi({ onChanged: onChanged });
  setInfo({ state: "connecting", attempts: 0, ssid: ssid });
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
    close: function () {
      clearRetry();
      if (readyTimer && Timer.clear) Timer.clear(readyTimer);
      readyTimer = null;
      if (wifi && wifi.close) wifi.close();
    },
  };
}
