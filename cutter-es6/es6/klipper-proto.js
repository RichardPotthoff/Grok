// N4c: call String.prototype.charCodeAt directly; s.charCodeAt(i) boxes the primitive in XS.
const charCodeAt = String.prototype.charCodeAt;
// Klipper MCU binary protocol. Reference: klippy/msgproto.py, src/command.c.
// Encoders write into a caller-provided Uint8Array and return the position after the encoded data.
// No module-level mutable state and no platform dependencies.

export const MESSAGE_MIN = 5;
export const MESSAGE_MAX = 64;
export const MESSAGE_HEADER_SIZE = 2;
export const MESSAGE_TRAILER_SIZE = 3;
export const MESSAGE_PAYLOAD_MAX = 59;
export const MESSAGE_SEQ_MASK = 0x0f;
export const MESSAGE_DEST = 0x10;
export const MESSAGE_SYNC = 0x7e;

export const PT_UINT32 = 0;
export const PT_INT32 = 1;
export const PT_UINT16 = 2;
export const PT_INT16 = 3;
export const PT_BYTE = 4;
export const PT_STRING = 5;
export const PT_PROGMEM_BUFFER = 6;
export const PT_BUFFER = 7;
export const PT_MAX_LENGTH = Object.freeze([5, 5, 3, 3, 2, 64, 64, 64]);

export const ACK = 1;
export const NAK = -1;
export const DATA = 0;

function need(out, pos, n) {
  if (pos < 0 || pos + n > out.length) throw new RangeError("Klipper buffer overflow or truncated data");
}

// crc16_ccitt as in klippy/msgproto.py; returns a number (wire order is big-endian).
export function crc16Ccitt(buf, start = 0, end = buf.length) {
  let crc = 0xffff;
  for (let i = start; i < end; i++) {
    let d = buf[i];
    d ^= crc & 0xff;
    d ^= (d & 0x0f) << 4;
    crc = ((d << 8) | (crc >> 8)) ^ (d >> 4) ^ (d << 3);
  }
  return crc >>> 0;
}

export function vlqLength(v) {
  if (v >= 0xc000000 || v < -0x4000000) return 5;
  if (v >= 0x180000 || v < -0x80000) return 4;
  if (v >= 0x3000 || v < -0x1000) return 3;
  if (v >= 0x60 || v < -0x20) return 2;
  return 1;
}

// PT_uint32, PT_int32, PT_uint16, PT_int16 and PT_byte share this encoding in Klipper.
export function encodeVLQ(out, pos, v) {
  if (!Number.isInteger(v) || v < -2147483648 || v > 4294967295)
    throw new RangeError("Klipper integer out of 32-bit range: " + v);
  need(out, pos, vlqLength(v));
  if (v >= 0xc000000 || v < -0x4000000) out[pos++] = ((v < 0 ? v >> 28 : v >>> 28) & 0x7f) | 0x80;
  if (v >= 0x180000 || v < -0x80000) out[pos++] = ((v >>> 21) & 0x7f) | 0x80;
  if (v >= 0x3000 || v < -0x1000) out[pos++] = ((v >>> 14) & 0x7f) | 0x80;
  if (v >= 0x60 || v < -0x20) out[pos++] = ((v >>> 7) & 0x7f) | 0x80;
  out[pos++] = v & 0x7f;
  return pos;
}
export const encodeUint32 = encodeVLQ;
export const encodeInt32 = encodeVLQ;
export const encodeUint16 = encodeVLQ;
export const encodeInt16 = encodeVLQ;
export const encodeByte = encodeVLQ;

// Reusable cursor for decoding without allocating a result array.
export class Cursor {
  constructor() { this.pos = 0; this.value = 0; this.msgid = 0; }
  decode(buf, pos = this.pos, signed = false, end = buf.length) {
    if (pos < 0 || pos >= end) throw new RangeError("Truncated Klipper VLQ");
    let c = buf[pos++];
    let v = c & 0x7f;
    if ((c & 0x60) === 0x60) v |= -0x20;
    let n = 1;
    while (c & 0x80) {
      if (pos >= end) throw new RangeError("Truncated Klipper VLQ");
      if (n >= 5) throw new RangeError("Klipper VLQ longer than 5 bytes");
      c = buf[pos++];
      // msgproto.py keeps signed values as unbounded integers; do not truncate them to 32 bits.
      v = v * 128 + (c & 0x7f);
      n++;
    }
    this.pos = pos;
    if (!signed) {
      v = v % 4294967296;
      if (v < 0) v += 4294967296;
    }
    this.value = v;
    return this.value;
  }
}

export function decodeVLQ(buf, pos, signed, cursor, end = buf.length) {
  return cursor.decode(buf, pos, signed, end);
}
export function decodeInt32(buf, pos, cursor, end = buf.length) { return cursor.decode(buf, pos, true, end); }
export function decodeUint32(buf, pos, cursor, end = buf.length) { return cursor.decode(buf, pos, false, end); }
export function decodeUint16(buf, pos, cursor, end = buf.length) { return cursor.decode(buf, pos, false, end); }
export function decodeInt16(buf, pos, cursor, end = buf.length) { return cursor.decode(buf, pos, true, end); }
export function decodeByte(buf, pos, cursor, end = buf.length) { return cursor.decode(buf, pos, false, end); }

function isHigh(c) { return c >= 0xd800 && c <= 0xdbff; }
function isLow(c) { return c >= 0xdc00 && c <= 0xdfff; }

export function utf8Length(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = charCodeAt.call(s, i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (isHigh(c) && i + 1 < s.length && isLow(charCodeAt.call(s, i + 1))) { n += 4; i++; }
    else n += 3;
  }
  return n;
}

export function writeUTF8(out, pos, s) {
  for (let i = 0; i < s.length; i++) {
    let c = charCodeAt.call(s, i);
    if (isHigh(c) && i + 1 < s.length && isLow(charCodeAt.call(s, i + 1))) {
      c = 0x10000 + ((c - 0xd800) << 10) + (charCodeAt.call(s, i + 1) - 0xdc00);
      i++;
    } else if (c >= 0xd800 && c <= 0xdfff) c = 0xfffd;
    if (c < 0x80) out[pos++] = c;
    else if (c < 0x800) { out[pos++] = 0xc0 | (c >> 6); out[pos++] = 0x80 | (c & 63); }
    else if (c < 0x10000) {
      out[pos++] = 0xe0 | (c >> 12); out[pos++] = 0x80 | ((c >> 6) & 63); out[pos++] = 0x80 | (c & 63);
    } else {
      out[pos++] = 0xf0 | (c >> 18); out[pos++] = 0x80 | ((c >> 12) & 63);
      out[pos++] = 0x80 | ((c >> 6) & 63); out[pos++] = 0x80 | (c & 63);
    }
  }
  return pos;
}

export function readUTF8(buf, start = 0, end = buf.length) {
  let s = "", chunk = "";
  for (let i = start; i < end;) {
    const c = buf[i++];
    let cp = c;
    if (c >= 0xf0 && c < 0xf8) {
      cp = ((c & 7) << 18) | ((buf[i] & 63) << 12) | ((buf[i + 1] & 63) << 6) | (buf[i + 2] & 63); i += 3;
    } else if (c >= 0xe0) {
      cp = ((c & 15) << 12) | ((buf[i] & 63) << 6) | (buf[i + 1] & 63); i += 2;
    } else if (c >= 0xc0) {
      cp = ((c & 31) << 6) | (buf[i] & 63); i += 1;
    }
    if (cp > 0xffff) {
      cp -= 0x10000;
      chunk += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 1023));
    } else chunk += String.fromCharCode(cp);
    if (chunk.length >= 512) { s += chunk; chunk = ""; }
  }
  return s + chunk;
}

// PT_buffer / PT_string / PT_progmem_buffer: one length byte followed by bytes.
// A JS string is encoded as UTF-8.
export function encodeBuffer(out, pos, v) {
  const isStr = typeof v === "string";
  const n = isStr ? utf8Length(v) : v.length;
  if (n > 255) throw new RangeError("Klipper buffer longer than 255 bytes");
  need(out, pos, n + 1);
  out[pos++] = n;
  if (isStr) return writeUTF8(out, pos, v);
  for (let i = 0; i < n; i++) out[pos + i] = v[i];
  return pos + n;
}
export const encodeString = encodeBuffer;
export const encodeProgmemBuffer = encodeBuffer;

export function bufferLengthAt(buf, pos, end = buf.length) {
  if (pos < 0 || pos >= end) throw new RangeError("Truncated Klipper buffer length");
  const n = buf[pos];
  if (pos + 1 + n > end) throw new RangeError("Truncated Klipper buffer");
  return n;
}
// Returns a view into buf. cursor, if given, is advanced past the buffer.
export function decodeBuffer(buf, pos, cursor = null, end = buf.length) {
  const n = bufferLengthAt(buf, pos, end);
  if (cursor) cursor.pos = pos + 1 + n;
  return buf.subarray(pos + 1, pos + 1 + n);
}
export const decodeString = decodeBuffer;
export const decodeProgmemBuffer = decodeBuffer;

export function seqByte(seq) { return MESSAGE_DEST | (seq & MESSAGE_SEQ_MASK); }
export function nextSeq(seq) { return (seq + 1) & MESSAGE_SEQ_MASK; }

// In-place framing: beginBlock returns offset + 2; write the payload there, then finishBlock.
export function beginBlock(out, offset, seq) {
  need(out, offset, MESSAGE_MIN);
  out[offset] = 0;
  out[offset + 1] = seqByte(seq);
  return offset + MESSAGE_HEADER_SIZE;
}
export function finishBlock(out, offset, payloadEnd) {
  const len = payloadEnd - offset + MESSAGE_TRAILER_SIZE;
  if (len < MESSAGE_MIN || len > MESSAGE_MAX) throw new RangeError("Invalid Klipper block length: " + len);
  need(out, offset, len);
  out[offset] = len;
  const crc = crc16Ccitt(out, offset, payloadEnd);
  out[payloadEnd] = (crc >> 8) & 0xff;
  out[payloadEnd + 1] = crc & 0xff;
  out[payloadEnd + 2] = MESSAGE_SYNC;
  return offset + len;
}
export function encodeBlock(out, offset, seq, payload, start = 0, end = payload ? payload.length : 0) {
  const n = end - start;
  if (n < 0 || n > MESSAGE_PAYLOAD_MAX) throw new RangeError("Invalid Klipper payload length: " + n);
  need(out, offset, n + MESSAGE_MIN);
  const p = beginBlock(out, offset, seq);
  if (payload === out && p > start) {
    for (let i = n - 1; i >= 0; i--) out[p + i] = payload[start + i];
  } else if (n > 0) {
    for (let i = 0; i < n; i++) out[p + i] = payload[start + i];
  }
  return finishBlock(out, offset, p + n);
}

// Empty 5-byte block. seq is the next sequence number the MCU expects.
export function encodeAck(out, offset, seq) { return encodeBlock(out, offset, seq, null, 0, 0); }
export const encodeNak = encodeAck;
export function isAckNak(buf, offset = 0) { return buf[offset] === MESSAGE_MIN; }
export function blockSeq(buf, offset = 0) { return buf[offset + 1] & MESSAGE_SEQ_MASK; }

// Same return convention as MessageParser.check_packet: >0 length, 0 need more data, -1 invalid.
// check_packet waits for MESSAGE_MIN bytes before examining the header.
export function checkBlock(buf, start = 0, end = buf.length) {
  const avail = end - start;
  if (avail < MESSAGE_MIN) return 0;
  const len = buf[start];
  if (len < MESSAGE_MIN || len > MESSAGE_MAX) return -1;
  if ((buf[start + 1] & ~MESSAGE_SEQ_MASK) !== MESSAGE_DEST) return -1;
  if (avail < len) return 0;
  if (buf[start + len - 1] !== MESSAGE_SYNC) return -1;
  const crc = crc16Ccitt(buf, start, start + len - 3);
  if (buf[start + len - 3] !== ((crc >> 8) & 0xff) || buf[start + len - 2] !== (crc & 0xff)) return -1;
  return len;
}

// MCU-side sequence check. Returns true and advances if the block is the expected one.
export class McuSequence {
  constructor() { this.seq = 0; }
  accept(buf, offset = 0) {
    if (buf[offset + 1] !== seqByte(this.seq)) return false;
    this.seq = nextSeq(this.seq);
    return true;
  }
  writeAck(out, offset = 0) { return encodeAck(out, offset, this.seq); }
}

// Host-side tracking. Every MCU block carries the next expected host sequence.
// Returns DATA for a payload block, ACK when an empty block newly acknowledges data or
// nothing is pending, NAK when a repeated empty block leaves blocks unacknowledged.
export class HostSequence {
  constructor() { this.sent = 0; this.acked = 0; }
  next() { const s = this.sent & 15; this.sent++; return s; }
  receive(buf, offset = 0) {
    const len = checkBlock(buf, offset);
    if (len <= 0) throw new Error("Invalid Klipper block");
    const delta = (buf[offset + 1] - this.acked) & 15;
    if (this.acked + delta > this.sent) throw new Error("Klipper ack for unsent block");
    this.acked += delta;
    if (len > MESSAGE_MIN) return DATA;
    if (delta === 0 && this.acked < this.sent) return NAK;
    return ACK;
  }
}

// Streaming block parser. push(bytes, start, end, callback, context):
// callback(buf, offset, len, context); the block is only valid during the callback.
// On an invalid block, discards bytes through the next 0x7e sync byte, as Klipper's MCU does.
export class BlockParser {
  constructor() {
    this.buf = new Uint8Array(MESSAGE_MAX);
    this.length = 0;
    this.needSync = false;
    this.errors = 0;
    this.discarded = 0;
    this.onError = null;
    this.errorContext = null;
  }
  reset() { this.length = 0; this.needSync = false; }
  push(bytes, start = 0, end = bytes.length, callback = null, context = null) {
    let count = 0;
    const b = this.buf;
    for (let i = start; i < end; i++) {
      b[this.length++] = bytes[i];
      for (;;) {
        if (this.needSync) {
          let k = 0;
          while (k < this.length && b[k] !== MESSAGE_SYNC) k++;
          if (k < this.length) {
            this.needSync = false;
            this.discarded += k + 1;
            this._consume(k + 1);
            continue;
          }
          this.discarded += this.length;
          this.length = 0;
          break;
        }
        const r = checkBlock(b, 0, this.length);
        if (r === 0) break;
        if (r > 0) {
          count++;
          // Consume after callback; save nothing because callback gets offset 0.
          if (callback) callback(b, 0, r, context);
          this._consume(r);
          continue;
        }
        if (b[0] === MESSAGE_SYNC) {
          this.discarded++;
          this._consume(1);
          continue;
        }
        this.errors++;
        this.needSync = true;
        if (this.onError) this.onError(this.errorContext);
      }
    }
    return count;
  }
  _consume(n) {
    const b = this.buf;
    const remain = this.length - n;
    for (let i = 0; i < remain; i++) b[i] = b[i + n];
    this.length = remain;
  }
}

function paramType(fmt) {
  switch (fmt) {
    case "%u": return PT_UINT32;
    case "%i": return PT_INT32;
    case "%hu": return PT_UINT16;
    case "%hi": return PT_INT16;
    case "%c": return PT_BYTE;
    case "%s": return PT_STRING;
    case "%.*s": return PT_PROGMEM_BUFFER;
    case "%*s": return PT_BUFFER;
    default: return -1;
  }
}
function dict() { return Object.create(null); }
function hasOwn(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

function words(s) {
  const out = [];
  let i = 0;
  while (i < s.length) {
    const st = i;
    while (i < s.length && charCodeAt.call(s, i) > 32) i++;
    if (i > st) out.push(s.slice(st, i));
    else i++;
  }
  return out;
}

class Enumeration {
  constructor(name) { this.name = name; this.values = dict(); this.names = dict(); }
}

export class MessageDef {
  constructor(msgid, format, kind, enumerations) {
    this.msgid = msgid;
    this.format = format;
    this.kind = kind;
    this.params = [];
    if (kind === "output") {
      // Same scanning rules as lookup_output_params().
      this.name = "#output";
      let debug = "";
      let i = 0;
      while (i < format.length) {
        const pos = format.indexOf("%", i);
        if (pos < 0) { debug += format.slice(i); break; }
        debug += format.slice(i, pos);
        if (pos + 1 >= format.length || charCodeAt.call(format, pos + 1) !== 37) {
          let found = -1, width = 0;
          for (let k = 0; k < 4; k++) {
            const t = paramType(format.slice(pos, pos + 1 + k));
            if (t >= 0) { found = t; width = 1 + k; break; }
          }
          if (found < 0) throw new Error("Invalid output format for '" + format + "'");
          this.params.push({ name: String(this.params.length), type: found, enum: null });
          debug += "%s";
          i = pos + width;
        } else {
          // msgproto.py advances only one character for an escaped percent sign.
          debug += "%";
          i = pos + 1;
        }
      }
      this.debugformat = debug;
    } else {
      const parts = words(format);
      if (!parts.length) throw new Error("Empty message format");
      this.name = parts[0];
      for (let i = 1; i < parts.length; i++) {
        const eq = parts[i].indexOf("=");
        if (eq < 0 || parts[i].indexOf("=", eq + 1) >= 0) throw new Error("Invalid message format: " + format);
        const name = parts[i].slice(0, eq);
        const type = paramType(parts[i].slice(eq + 1));
        if (type < 0) throw new Error("Unknown parameter type in '" + format + "'");
        let en = null;
        if (enumerations) {
          for (let j = 0; j < enumerations.length; j++) {
            const e = enumerations[j];
            if (name === e.name || name.endsWith("_" + e.name)) {
              en = e; break;
            }
          }
        }
        this.params.push({ name: name, type: type, enum: en });
      }
      this.debugformat = format;
    }
  }

  // args[first ... ] are the positional values.
  _encode(out, pos, args, first) {
    const params = this.params;
    if (args.length - first !== params.length)
      throw new Error("Wrong number of arguments for " + this.format);
    pos = encodeVLQ(out, pos, this.msgid);
    for (let i = 0; i < params.length; i++) {
      const p = params[i];
      let v = args[first + i];
      if (p.enum) {
        if (typeof v === "string") {
          if (!hasOwn(p.enum.values, v))
            throw new Error("Unknown value '" + v + "' in enumeration " + p.enum.name);
          v = p.enum.values[v];
        }
        pos = encodeVLQ(out, pos, v);
      } else if (p.type <= PT_BYTE) {
        pos = encodeVLQ(out, pos, v);
      } else {
        pos = encodeBuffer(out, pos, v);
      }
    }
    return pos;
  }

  // Precompiled encoder: def.encode(out, pos, ...values) -> end position.
  encode(out, pos) { return this._encode(out, pos, arguments, 2); }

  // Decode one message whose msgid starts at pos. Stores values positionally in outValues.
  // With raw enums, enum parameters remain numbers. Returns end position.
  _decode(buf, pos, end, cursor, outValues, raw) {
    pos = cursor.pos;
    const params = this.params;
    for (let i = 0; i < params.length; i++) {
      const p = params[i];
      if (p.type <= PT_BYTE || p.enum) {
        const signed = p.type === PT_INT32 || p.type === PT_INT16;
        let v = cursor.decode(buf, pos, signed, end);
        pos = cursor.pos;
        if (p.enum && !raw) v = hasOwn(p.enum.names, v) ? p.enum.names[v] : "?" + v;
        outValues[i] = v;
      } else {
        const n = bufferLengthAt(buf, pos, end);
        outValues[i] = buf.subarray(pos + 1, pos + 1 + n);
        pos += 1 + n;
      }
    }
    cursor.pos = pos;
    return pos;
  }
}

export function utf8Encode(s) {
  const b = new Uint8Array(utf8Length(s));
  writeUTF8(b, 0, s);
  return b;
}

export class DataDictionary {
  // data: parsed JSON object, JSON string, or Uint8Array.
  // If inflate is given, data must be zlib-compressed bytes and inflate(Uint8Array) must return
  // the decompressed Uint8Array. Without inflate, bytes are read as uncompressed UTF-8 JSON.
  constructor(data = null, inflate = null) {
    this.byId = dict();
    this.byName = dict();
    this.enumerations = [];
    this.constants = {};
    this.kconfig = null;
    this.version = "";
    this.buildVersions = "";
    this.cursor = new Cursor();
    this.maxParams = 0;
    this._add("identify_response offset=%u data=%.*s", 0, "response");
    this._add("identify offset=%u count=%c", 1, "command");
    if (data !== null && data !== undefined) this.load(data, inflate);
  }

  _add(format, msgid, kind) {
    if (!Number.isInteger(msgid)) throw new Error("Invalid Klipper msgid for " + format);
    const def = new MessageDef(msgid, format, kind, this.enumerations);
    this.byId[msgid] = def;
    if (kind !== "output") this.byName[def.name] = def;
    if (def.params.length > this.maxParams) this.maxParams = def.params.length;
  }

  load(data, inflate = null) {
    if (ArrayBuffer.isView(data)) {
      let bytes = data instanceof Uint8Array ? data : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      if (inflate) {
        bytes = inflate(bytes);
        if (typeof bytes === "string") { data = JSON.parse(bytes); bytes = null; }
      } else if (bytes.length && bytes[0] !== 0x7b && (bytes[0] & 0x0f) === 8) {
        throw new Error("Compressed Klipper dictionary requires an inflate function");
      }
      if (bytes) data = readUTF8(bytes);
    }
    if (typeof data === "string") data = JSON.parse(data);
    if (!data || typeof data !== "object" || !data.commands || !data.responses)
      throw new Error("Invalid Klipper data dictionary");

    const enums = data.enumerations || {};
    const enumNames = Object.keys(enums);
    for (let i = 0; i < enumNames.length; i++) {
      const ename = enumNames[i];
      const src = enums[ename];
      let e = null;
      for (let j = 0; j < this.enumerations.length; j++)
        if (this.enumerations[j].name === ename) e = this.enumerations[j];
      if (!e) { e = new Enumeration(ename); this.enumerations.push(e); }
      const keys = Object.keys(src);
      for (let j = 0; j < keys.length; j++) {
        const key = keys[j], value = src[key];
        if (typeof value === "number") {
          e.values[key] = value;
          e.names[value] = key;
        } else {
          let r = key.length;
          while (r > 0 && charCodeAt.call(key, r - 1) >= 48 && charCodeAt.call(key, r - 1) <= 57) r--;
          const root = key.slice(0, r);
          const start = r === key.length ? 0 : parseInt(key.slice(r), 10);
          for (let k = 0; k < value[1]; k++) {
            e.values[root + (start + k)] = value[0] + k;
            e.names[value[0] + k] = root + (start + k);
          }
        }
      }
    }

    const all = dict();
    const sections = [data.commands, data.responses, data.output || {}];
    for (let s = 0; s < 3; s++) {
      const keys = Object.keys(sections[s]);
      for (let i = 0; i < keys.length; i++) all[keys[i]] = sections[s][keys[i]];
    }
    const commandIds = Object.values(data.commands);
    const output = data.output || {};
    const outputIds = Object.values(output);
    const formats = Object.keys(all);
    for (let i = 0; i < formats.length; i++) {
      const f = formats[i], id = all[f];
      const kind = commandIds.indexOf(id) >= 0 ? "command" : outputIds.indexOf(id) >= 0 ? "output" : "response";
      this._add(f, id, kind);
    }
    const cfg = data.config || {};
    const ck = Object.keys(cfg);
    for (let i = 0; i < ck.length; i++) this.constants[ck[i]] = cfg[ck[i]];
    // N33: identical parameter descriptors are read-only after dictionary loading.
    const sharedParams = new Map();
    const ids = Object.keys(this.byId);
    for (let i = 0; i < ids.length; i++) {
      const ps = this.byId[ids[i]].params;
      for (let j = 0; j < ps.length; j++) {
        const p = ps[j];
        if (p.enum !== null) continue;
        let list = sharedParams.get(p.name);
        if (list === undefined) {
          sharedParams.set(p.name, p);
        } else if (list.type === p.type) {
          ps[j] = list;
        }
      }
    }
    this.kconfig = data.kconfig === undefined ? null : data.kconfig;
    this.version = data.version || "";
    this.buildVersions = data.build_versions || "";
    return this;
  }

  lookup(key) {
    const d = typeof key === "number" ? this.byId[key] : this.byName[key];
    if (!d) throw new Error("Unknown Klipper message: " + key);
    return d;
  }
  command(format) {
    const d = this.byName[words(format)[0]];
    if (!d) throw new Error("Unknown command: " + format);
    if (d.format !== format) throw new Error("Command format mismatch: " + format + " vs " + d.format);
    return d;
  }
  constant(name, fallback) {
    return hasOwn(this.constants, name) ? this.constants[name] : fallback;
  }

  // encode(out, pos, msgidOrName, value0, value1, ...) -> end position
  encode(out, pos, key) { return this.lookup(key)._encode(out, pos, arguments, 3); }

  // Encode a complete framed block containing one message.
  encodeBlock(out, offset, seq, key) {
    const p = this.lookup(key)._encode(out, beginBlock(out, offset, seq), arguments, 4);
    return finishBlock(out, offset, p);
  }

  // Decode one message into positional outValues. Updates this.cursor.
  // rawEnums: return numeric enum values. Returns the MessageDef (or null if unknown).
  decodeInto(buf, pos, outValues, end = buf.length, rawEnums = false) {
    const cur = this.cursor;
    const id = cur.decode(buf, pos, false, end);
    cur.msgid = id;
    const d = this.byId[id];
    if (!d) throw new Error("Unknown Klipper msgid: " + id);
    d._decode(buf, cur.pos, end, cur, outValues, rawEnums);
    return d;
  }

  // Convenience decoder returning a named object.
  decode(buf, pos = 0, end = buf.length) {
    const values = [];
    const d = this.decodeInto(buf, pos, values, end, false);
    if (d.kind === "output") {
      let text = "";
      let k = 0;
      const f = d.debugformat;
      // Re-scan the original format so literal %% is preserved.
      let i = 0;
      const orig = d.format;
      while (i < orig.length) {
        const p = orig.indexOf("%", i);
        if (p < 0) { text += orig.slice(i); break; }
        text += orig.slice(i, p);
        if (charCodeAt.call(orig, p + 1) === 37) { text += "%"; i = p + 1; continue; }
        let width = 1;
        for (let j = 0; j < 4; j++) {
          if (paramType(orig.slice(p, p + 1 + j)) >= 0) { width = 1 + j; break; }
        }
        const v = values[k];
        const t = d.params[k].type;
        text += t > PT_BYTE ? readUTF8(v) : String(v);
        k++;
        i = p + width;
      }
      return { name: "#output", msgid: d.msgid, msg: text, values: values, end: this.cursor.pos };
    }
    const obj = {};
    for (let i = 0; i < d.params.length; i++) obj[d.params[i].name] = values[i];
    return { name: d.name, msgid: d.msgid, params: obj, values: values, end: this.cursor.pos };
  }

  // Decode every message in a framed block (a block may contain several commands).
  decodeBlock(buf, offset = 0) {
    const len = checkBlock(buf, offset);
    if (len <= 0) throw new Error("Invalid Klipper block");
    const out = [];
    let pos = offset + MESSAGE_HEADER_SIZE;
    const end = offset + len - MESSAGE_TRAILER_SIZE;
    while (pos < end) {
      const m = this.decode(buf, pos, end);
      out.push(m);
      pos = m.end;
    }
    return out;
  }
}

export function parseDictionary(data, inflate = null) { return new DataDictionary(data, inflate); }

// Reassembles identify_response chunks. An empty chunk at the current offset ends the transfer.
// Chunks whose offset does not match the expected offset (e.g. duplicates) are ignored, as in serialhdl.py.
export class IdentifyReader {
  constructor(capacity = 1024) {
    this.buf = new Uint8Array(capacity);
    this.length = 0;
    this.done = false;
  }
  get offset() { return this.length; }
  encodeRequest(out, offset, count = 40) {
    let p = encodeVLQ(out, offset, 1);
    p = encodeVLQ(out, p, this.length);
    return encodeVLQ(out, p, count);
  }
  add(offset, data, start = 0, end = data.length) {
    if (this.done || offset !== this.length) return false;
    const n = end - start;
    if (n === 0) { this.done = true; return true; }
    if (this.length + n > this.buf.length) {
      let cap = this.buf.length > 0 ? this.buf.length * 2 : 64;
      while (cap < this.length + n) cap *= 2;
      const b = new Uint8Array(cap);
      b.set(this.buf.subarray(0, this.length));
      this.buf = b;
    }
    for (let i = 0; i < n; i++) this.buf[this.length + i] = data[start + i];
    this.length += n;
    return true;
  }
  bytes() { return this.buf.subarray(0, this.length); }
  dictionary(inflate = null) {
    if (!this.done) throw new Error("Klipper identify transfer is not complete");
    return new DataDictionary(this.bytes(), inflate);
  }
}
