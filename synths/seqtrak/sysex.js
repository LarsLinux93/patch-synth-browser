// sysex.js — SEQTRAK System Exclusive framing (Data List p.111-116, spec/protocol.json).
// Pure functions: byte arrays in, byte arrays out.

export const YAMAHA_ID = 0x43;
export const GROUP_HIGH = 0x7f;
export const GROUP_LOW = 0x1c;
export const MODEL_ID = 0x0c;

/** Bulk header/footer "mm" values (spec/protocol.json, bulk.targets). */
export const BULK_TARGET = {
  soundEditBuffer: 0x02, // nn = part 0..10
  soundUser: (bank) => 0x02 + bank, // bank 1..16 -> 0x03..0x12, nn = program 0..127
};

/**
 * Checksum of a bulk dump.
 * The Data List: the low 7 bits of (byte count + address + data + checksum) are 0.
 * spec/protocol.json reads "byte count" as including the Model ID byte as well,
 * because the count itself covers it. Both readings are supported so the test
 * page can find out which one the hardware uses.
 * @param {number[]} bytes  bh, bl, model, ah, am, al, data...
 */
export function checksum(bytes) {
  let sum = 0;
  for (const b of bytes) sum += b;
  return (128 - (sum & 0x7f)) & 0x7f;
}

export const CHECKSUM_MODES = {
  // 0C ah am al data: what a SEQTRAK sends (checked on hardware, 2026-12-16)
  modelAddressData: (bh, bl, addr, data) => checksum([MODEL_ID, ...addr, ...data]),
  // bh bl 0C ah am al data  (spec/protocol.json)
  withModel: (bh, bl, addr, data) => checksum([bh, bl, MODEL_ID, ...addr, ...data]),
  // bh bl ah am al data  (literal reading of the Data List sentence)
  withoutModel: (bh, bl, addr, data) => checksum([bh, bl, ...addr, ...data]),
};

/** F0 43 1n 7F 1C 0C ah am al dd.. F7 */
export function parameterChange(addr, data, device = 0) {
  return [0xf0, YAMAHA_ID, 0x10 | device, GROUP_HIGH, GROUP_LOW, MODEL_ID, ...addr, ...data, 0xf7];
}

/** F0 43 3n 7F 1C 0C ah am al F7 */
export function parameterRequest(addr, device = 0) {
  return [0xf0, YAMAHA_ID, 0x30 | device, GROUP_HIGH, GROUP_LOW, MODEL_ID, ...addr, 0xf7];
}

/** F0 43 2n 7F 1C 0C ah am al F7 */
export function dumpRequest(addr, device = 0) {
  return [0xf0, YAMAHA_ID, 0x20 | device, GROUP_HIGH, GROUP_LOW, MODEL_ID, ...addr, 0xf7];
}

/** F0 43 0n 7F 1C bh bl 0C ah am al dd.. cc F7 */
export function bulkDump(addr, data, device = 0, checksumMode = 'modelAddressData') {
  const count = data.length + 4; // Model ID + 3 address bytes + data
  const bh = (count >> 7) & 0x7f;
  const bl = count & 0x7f;
  const cc = CHECKSUM_MODES[checksumMode](bh, bl, addr, data);
  return [0xf0, YAMAHA_ID, 0x00 | device, GROUP_HIGH, GROUP_LOW, bh, bl, MODEL_ID, ...addr, ...data, cc, 0xf7];
}

/** Universal identity request F0 7E 7F 06 01 F7. */
export function identityRequest() {
  return [0xf0, 0x7e, 0x7f, 0x06, 0x01, 0xf7];
}

/**
 * Parse one complete SysEx message (F0 ... F7).
 * Returns an object with a `type` field, or {type:'unknown'}.
 */
export function parseMessage(msg) {
  const m = Array.from(msg);
  if (m[0] !== 0xf0 || m[m.length - 1] !== 0xf7) return { type: 'invalid' };

  // Identity reply: F0 7E 7F 06 02 43 00 41 64 06 mm 00 00 7F F7
  if (m[1] === 0x7e && m[3] === 0x06 && m[4] === 0x02) {
    const isSeqtrak = m[5] === YAMAHA_ID && m[8] === 0x64 && m[9] === 0x06;
    return { type: 'identity', isSeqtrak, versionByte: m[10], version: 1 + m[10] / 10, raw: m };
  }

  if (m[1] !== YAMAHA_ID || m[3] !== GROUP_HIGH || m[4] !== GROUP_LOW) return { type: 'unknown', raw: m };
  const kind = m[2] & 0xf0;
  const device = m[2] & 0x0f;

  if (kind === 0x00) {
    const bh = m[5];
    const bl = m[6];
    const count = (bh << 7) | bl;
    if (m[7] !== MODEL_ID) return { type: 'unknown', raw: m };
    const addr = m.slice(8, 11);
    const data = m.slice(11, m.length - 2);
    const cc = m[m.length - 2];
    const checks = {};
    for (const [mode, fn] of Object.entries(CHECKSUM_MODES)) checks[mode] = fn(bh, bl, addr, data) === cc;
    return {
      type: 'bulk',
      device,
      addr,
      data,
      byteCount: count,
      countMatches: count === data.length + 4,
      checksum: cc,
      checksumOk: checks,
      raw: m,
    };
  }

  if (m[5] !== MODEL_ID) return { type: 'unknown', raw: m };
  const addr = m.slice(6, 9);
  if (kind === 0x10) return { type: 'parameter', device, addr, data: m.slice(9, m.length - 1), raw: m };
  if (kind === 0x20) return { type: 'dumpRequest', device, addr, raw: m };
  if (kind === 0x30) return { type: 'parameterRequest', device, addr, raw: m };
  return { type: 'unknown', raw: m };
}

/** Split a byte stream (e.g. a .syx file) into SysEx messages. */
export function splitSysex(bytes) {
  const out = [];
  let cur = null;
  for (const b of bytes) {
    if (b === 0xf0) cur = [b];
    else if (cur) {
      cur.push(b);
      if (b === 0xf7) {
        out.push(cur);
        cur = null;
      }
    }
  }
  return out;
}

/** "F0 43 ..." for logs. */
export function hex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
}
