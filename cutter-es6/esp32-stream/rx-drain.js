/*
 * How drainRx decides whether to call serial.read, and how many bytes to ask for.
 * Kept in its own module so Node tests can import it without embedded:io/serial.
 *
 * The IDF uart driver (uart_driver_install) has its own ISR that moves bytes from the
 * hardware RX FIFO into a ring buffer. UART_STATUS.rxfifo_cnt is then almost always 0
 * even when uart_read_bytes / uart_get_buffered_data_len would return data. v80 gated
 * every native drain on rxfifo_cnt, so a paced stream on driver=idf sent a window of
 * lines, printer_sim replied "ok\n", and the ESP never counted the acks (rxPolled=0).
 *
 * The Moddable serial path reads the hardware FIFO directly; for that driver we still
 * trust only rxfifo_cnt (v79 read garbage when the RX pointers were stale; that was the UART1 alias, see v84).
 *
 * v85 added a pointer-based gate and an RxCapture. Hardware (full duck, driver=moddablefix) did not confirm the
 * stale-counter hypothesis: rx.total was exactly 3 bytes per "ok\n" with both rxfix=0 and rxfix=1, stale=0, ghostBytes=0.
 * The v84 "2328 bytes for 59 acks" figure and a v85 overcount (rxCallback+rxPolled=134619 vs rx.total=105258, rxfix=1 only)
 * were the diagnostic counters, not extra FIFO reads.
 *
 * v86: drainRx can copy into o.stage and defer deliver until the loop finishes, so a shared 64-byte buf cannot be
 * overwritten mid-deliver. makeRxLoop() is the serial-io path: it refuses to nest (counts o.counts.nested), attributes
 * each byte to "callback" or "poll" at the read itself, and only then calls deliver (which may pump / write / onWritable).
 *
 * v87: hardware (v86 rxfix=0, port closed and reopened in the same boot) showed rxfifo_cnt lagging the read / write
 * pointers by a constant 2 bytes. A gate that reads only rxfifo_cnt bytes then leaves 2 bytes in the FIFO for good
 * ("k\n" of the last "ok\n": nothing pushes them out once the sender waits for that ack). The pointers (UART_MEM_RX_STATUS)
 * are what uart_ll_read_rxfifo / uart_ll_get_rxfifo_len (stock Moddable serial.c) go by, so the default gate for driver
 * moddable and moddablefix is now pointer based (rxfix=0 keeps the count gate as an explicit diagnostic).
 * flushRx() drains whatever a previous run left, by the pointers, bounded; the capture counts count-vs-pointer mismatches.
 */

export const MAX_DRAIN = 512;

/**
 * @param {string} driver  "idf" | "moddable" | "pty" | ...
 * @param {number} hwRxCount  UART_STATUS.rxfifo_cnt, or < 0 if it is not available
 * @param {number} bufLen
 * @returns {number} bytes to request from serial.read, or 0 to skip this pass
 */
export function rxRequest(driver, hwRxCount, bufLen) {
  if (driver === "idf") return bufLen;          // ring may hold data even when the HW FIFO is empty
  if (hwRxCount > 0) return hwRxCount > bufLen ? bufLen : hwRxCount;
  if (hwRxCount < 0) return bufLen;             // no hardware counter (host / stub): try a read
  return 0;                                     // moddable: rxfifo_cnt is 0, do not read
}

/**
 * Drain a serial-like object. serial.read(buf) fills buf and returns the byte count.
 * getHwRxCount() returns STATUS.rxfifo_cnt, or a negative number if unknown.
 * deliver(buf, n) is called with the base buffer and the byte count (same as serial-io.js).
 * @returns {number} total bytes delivered; hits is set on info.limitHits when max is reached
 */
export function drainRx(serial, o) {
  const buf = o.buf, max = o.max ?? MAX_DRAIN, driver = o.driver;
  const getHw = o.getHwRxCount, deliver = o.deliver;
  const info = o.info || {};
  const cap = o.capture || null, getInfo = o.getRxInfo || null;
  const stage = o.stage || null;          // if set, copy each read here and do not deliver until the loop ends
  let total = 0;
  for (;;) {
    const hw = getHw ? getHw() : -1;
    const avail = rxRequest(driver, hw, buf.length);
    if (!(avail > 0)) break;
    const view = avail >= buf.length ? buf : new Uint8Array(buf.buffer, buf.byteOffset || 0, avail);
    const i0 = getInfo ? getInfo() : -1;
    const n = serial.read(view);
    if (cap) cap.read(buf, n, view.length, i0, getInfo ? getInfo() : -1);
    if (!(n > 0)) break;
    let k = n;
    if (stage) {
      if (total + k > stage.length) k = stage.length - total;
      for (let i = 0; i < k; i++) stage[total + i] = buf[i];
    } else if (deliver) deliver(buf, k);
    total += k;
    if (total >= max || (stage && total >= stage.length)) { info.limitHits = (info.limitHits || 0) + 1; break; }
  }
  if (stage && deliver && total > 0) deliver(stage, total);
  return total;
}

/**
 * v86: one non-reentrant drain used by serial-io. Bytes are attributed to "callback" or "poll" at the read,
 * then deliver runs (may write / ack / onWritable) with the drain still marked busy so a nested call is
 * counted in counts.nested and reads nothing. o.serial / o.deliver may be filled in after construction.
 */
export function makeRxLoop(o) {
  const counts = o.counts;
  const stage = o.stage || new Uint8Array(o.max || MAX_DRAIN);
  let busy = 0;
  function drain(source) {
    if (busy) { if (counts) counts.nested++; return 0; }
    busy = 1;
    try {
      const n = drainRx(o.serial, { driver: o.driver, getHwRxCount: o.getHwRxCount, buf: o.buf, max: o.max || MAX_DRAIN,
        info: o.info, capture: o.capture, getRxInfo: o.getRxInfo, stage, deliver: null });
      if (counts) {
        if (source === "callback") counts.callback += n;
        else counts.polled += n;
      }
      if (n > 0 && o.deliver) o.deliver(stage, n);
      return n;
    } finally { busy = 0; }
  }
  return { drain, counts, get busy() { return busy; } };
}


// ---- v85: pointer based receive count + capture ----
export const RX_FIFO = 128;
/** UartDiag.rxInfo word -> {cnt, rd, wr}; w < 0 = unknown */
export function rxInfoDecode(w) { return { cnt: w & 0xff, rd: (w >>> 8) & 0x7ff, wr: (w >>> 19) & 0x7ff }; }
/** IDF uart_ll_get_rxfifo_len(): equal pointers + any counter = full */
export function rxAvailStock(cnt, rd, wr) {
  if (wr > rd) return wr - rd;
  if (wr < rd) return wr + RX_FIFO - rd;
  return cnt > 0 ? RX_FIFO : 0;
}
/** equal pointers mean empty unless the counter itself says the FIFO is full */
export function rxAvailFixed(cnt, rd, wr) {
  if (wr > rd) return wr - rd;
  if (wr < rd) return wr + RX_FIFO - rd;
  return cnt >= RX_FIFO ? RX_FIFO : 0;
}
/**
 * What the drain loop asks the driver for. v87: the pointer based count for moddable and moddablefix unless rxFix is 0
 * (then the old rxfifo_cnt gate, which strands bytes when the count lags the pointers); idf and hosts without
 * hardware access use the plain count (or null = always try).
 */
export function makeRxGate(driver, rxFix, getInfo, getCnt) {
  if (driver === "idf" || !getInfo) return getCnt || null;
  if (rxFix) return () => { const w = getInfo(); if (w < 0) return -1; const i = rxInfoDecode(w); return rxAvailFixed(i.cnt, i.rd, i.wr); };
  return getCnt || null;
}

/**
 * Throw away what is in the receive FIFO now, by the pointers (never by the count alone): read until the pointers are
 * equal. Bounded (o.maxReads, default 32 reads) because bytes may keep arriving and a stale count must not loop forever.
 * o: {driver, buf, getRxInfo, maxReads}. Returns {discarded, reads, staleCnt, residual, before, after} (before / after = decoded rxInfo or null).
 * staleCnt: the count still says bytes with equal pointers (nothing to read); residual: pointer-visible bytes left (still arriving).
 */
export function flushRx(serial, o) {
  const buf = o.buf, getInfo = o.getRxInfo || null, maxReads = o.maxReads || 32;
  const hw = !!getInfo && o.driver !== "idf";
  const w0 = hw ? getInfo() : -1;
  const out = { discarded: 0, reads: 0, staleCnt: 0, residual: 0, before: w0 >= 0 ? rxInfoDecode(w0) : null, after: null };
  for (let r = 0; r < maxReads; r++) {
    let req = buf.length;
    if (hw) {
      const w = getInfo();
      if (w < 0) break;
      const i = rxInfoDecode(w);
      const avail = rxAvailFixed(i.cnt, i.rd, i.wr);
      if (avail <= 0) { out.staleCnt = i.cnt; break; }
      if (avail < req) req = avail;
    }
    const view = req >= buf.length ? buf : new Uint8Array(buf.buffer, buf.byteOffset || 0, req);
    const n = serial.read(view);
    out.reads++;
    if (!(n > 0)) break;
    out.discarded += n;
  }
  if (hw) {
    const w = getInfo();
    if (w >= 0) { out.after = rxInfoDecode(w); out.residual = rxAvailFixed(out.after.cnt, out.after.rd, out.after.wr); }
  }
  return out;
}

const hex2 = (b) => (b + 256).toString(16).slice(1);
const pr = (b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : ".");

/**
 * Records what the drain loop got: the first `cap` bytes, the last 64, per-read facts for the first `reads` reads
 * (requested, rxfifo_cnt before / after, returned, rd / wr pointers before / after) and totals. Fixed size: nothing grows.
 * phantom = bytes returned by reads that started with an empty FIFO by the pointers (or beyond what the pointers promised).
 */
export function makeRxCapture(cap = 256, reads = 64) {
  const bytes = new Uint8Array(cap), tail = new Uint8Array(64);
  const r8 = new Uint8Array(reads * 4), r16 = new Uint16Array(reads * 4);
  let c, dumped = false;
  const reset = () => { c = { total: 0, reads: 0, zero: 0, stale: 0, ghostReads: 0, ghostBytes: 0, maxRead: 0, hasInfo: false, mismatch: 0, maxOffset: 0, stranded: 0, lastOffset: 0, first: -1, fCnt: 0, fRd: 0, fWr: 0 }; dumped = false; };
  reset();
  return {
    reset,
    get c() { return c; },
    get dumped() { return dumped; },
    set dumped(v) { dumped = !!v; },
    /** buf: bytes just read (first n valid), req: size of the view given to read(), i0 / i1: UartDiag.rxInfo before / after (-1 = none) */
    read(buf, n, req, i0, i1) {
      const k = c.reads++;
      if (!(n > 0)) { c.zero++; n = 0; }
      if (n > c.maxRead) c.maxRead = n;
      if (i0 >= 0) {
        c.hasInfo = true;
        const a = rxInfoDecode(i0);
        if (a.rd === a.wr && a.cnt > 0 && a.cnt < RX_FIFO) c.stale++;
        const promised = rxAvailFixed(a.cnt, a.rd, a.wr);
        if (n > promised) { c.ghostReads++; c.ghostBytes += n - promised; }
        // v87: pointer difference minus rxfifo_cnt before the read (a byte that arrives between the two register reads
        // gives a transient +-1; a constant offset is the lagging count seen on hardware)
        const off = promised - a.cnt;
        if (off !== 0) {
          c.mismatch++;
          if (Math.abs(off) > Math.abs(c.maxOffset)) c.maxOffset = off;
          if (c.first < 0) { c.first = k; c.fCnt = a.cnt; c.fRd = a.rd; c.fWr = a.wr; }
        }
      }
      if (i1 >= 0) {
        const e = rxInfoDecode(i1), pe = rxAvailFixed(e.cnt, e.rd, e.wr);
        c.lastOffset = pe - e.cnt;
        if (e.cnt === 0 && pe > 0) c.stranded++;   // after the read the count says empty but the pointers still show bytes
      }
      if (k < reads) {
        const b = i0 >= 0 ? rxInfoDecode(i0) : { cnt: 0, rd: 0, wr: 0 }, e = i1 >= 0 ? rxInfoDecode(i1) : { cnt: 0, rd: 0, wr: 0 };
        r8[4 * k] = req > 255 ? 255 : req; r8[4 * k + 1] = b.cnt; r8[4 * k + 2] = n > 255 ? 255 : n; r8[4 * k + 3] = e.cnt;
        r16[4 * k] = b.rd; r16[4 * k + 1] = b.wr; r16[4 * k + 2] = e.rd; r16[4 * k + 3] = e.wr;
      }
      for (let i = 0; i < n; i++) {
        const v = buf[i], at = c.total++;
        if (at < cap) bytes[at] = v;
        tail[at & 63] = v;
      }
    },
    summary(head = 48) {
      const k = Math.min(head, c.total, cap);
      let h = "", a = "";
      for (let i = 0; i < k; i++) { h += hex2(bytes[i]); a += pr(bytes[i]); }
      return { total: c.total, reads: c.reads, zero: c.zero, stale: c.stale, ghostReads: c.ghostReads, ghostBytes: c.ghostBytes, maxRead: c.maxRead, mismatch: c.mismatch, maxOffset: c.maxOffset, stranded: c.stranded, lastOffset: c.lastOffset, firstMismatch: c.first, head: h, headAscii: a };
    },
    /** console lines: totals, hex + ascii of the first bytes (32 per line), the tail, the first per-read facts */
    lines(label, o) {
      const nHex = (o && o.hex) || 128, nReads = (o && o.reads) || 24;
      const out = [`rx capture [${label}]: ${c.total} B in ${c.reads} reads (zero=${c.zero} stale=${c.stale} ghostReads=${c.ghostReads} ghostBytes=${c.ghostBytes} maxRead=${c.maxRead} mismatch=${c.mismatch} maxOffset=${c.maxOffset} stranded=${c.stranded}) first ${Math.min(c.total, nHex, cap)} B:`];
      const shown = Math.min(c.total, nHex, cap);
      for (let i = 0; i < shown; i += 32) {
        let h = "", a = "";
        for (let j = i; j < Math.min(i + 32, shown); j++) { h += hex2(bytes[j]); a += pr(bytes[j]); }
        out.push(`rx[${(i + 10000).toString().slice(1)}] ${h} |${a}|`);
      }
      if (c.total > cap) {
        let h = "", a = "";
        for (let j = c.total - 64; j < c.total; j++) { const v = tail[j & 63]; h += hex2(v); a += pr(v); }
        out.push(`rx[tail ${c.total - 64}..] ${h} |${a}|`);
      }
      const nr = c.hasInfo ? Math.min(c.reads, reads, nReads) : 0;     // per-read pointer facts only exist with hardware access
      let line = "";
      for (let k = 0; k < nr; k++) {
        line += ` #${k} req${r8[4 * k]} cnt${r8[4 * k + 1]}>${r8[4 * k + 3]} rw${r16[4 * k]}/${r16[4 * k + 1]}>${r16[4 * k + 2]}/${r16[4 * k + 3]} n${r8[4 * k + 2]} |`;
        if (k % 4 === 3 || k === nr - 1) { out.push("rx reads:" + line); line = ""; }
      }
      return out;
    },
  };
}

/** one line for "rx check" / the log: how often and by how much the count and the pointers disagreed */
export function mismatchLine(c) {
  if (!c.hasInfo) return "count-vs-pointer: n/a";
  return `count-vs-pointer: mismatch ${c.mismatch}/${c.reads} reads maxOffset ${c.maxOffset} lastOffset ${c.lastOffset} stranded ${c.stranded}` +
    (c.first >= 0 ? ` first read #${c.first} cnt${c.fCnt} rd${c.fRd} wr${c.fWr}` : " first none");
}
/** UART_CONF1 word -> thresholds (receive FIFO full threshold, receive timeout) */
export function conf1Decode(w) { return { full: w & 0x7f, tout: (w >>> 24) & 0x7f, toutEn: (w >>> 31) & 1 }; }
