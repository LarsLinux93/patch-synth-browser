// codec.js — turn parameter values into SysEx data bytes and back.
//
// Every function here is pure (no DOM, no MIDI), so the same logic can be
// ported line by line to C/C++ for the microcontroller library.
// Encoding names match spec/encodings.json.

/** Number of data bytes one value of this encoding occupies. */
export const ENCODING_BYTES = {
  u7: 1,
  bitfield7: 1,
  ascii7_char: 1,
  u14_7bit: 2,
  pair_msb_lsb: 2,
  u8_nibbles: 2,
  u16_nibbles: 4,
  u24_7bit: 4,
};

/**
 * Encode one value into data bytes.
 * @param {string} encoding  name from spec/encodings.json
 * @param {number|number[]} value  raw (decoded) value; pair_msb_lsb takes [msb, lsb]
 * @returns {number[]} data bytes, each 0..127
 */
export function encodeValue(encoding, value) {
  switch (encoding) {
    case 'u7':
    case 'bitfield7':
    case 'ascii7_char':
      return [value & 0x7f];
    case 'u14_7bit':
      return [(value >> 7) & 0x7f, value & 0x7f];
    case 'pair_msb_lsb':
      return [value[0] & 0x7f, value[1] & 0x7f];
    case 'u8_nibbles':
      return [(value >> 4) & 0x0f, value & 0x0f];
    case 'u16_nibbles':
      return [(value >> 12) & 0x0f, (value >> 8) & 0x0f, (value >> 4) & 0x0f, value & 0x0f];
    case 'u24_7bit':
      return [(value >> 21) & 0x07, (value >> 14) & 0x7f, (value >> 7) & 0x7f, value & 0x7f];
    default:
      throw new Error(`Unknown encoding: ${encoding}`);
  }
}

/**
 * Decode data bytes into one value (inverse of encodeValue).
 * @param {string} encoding
 * @param {number[]} bytes
 */
export function decodeValue(encoding, bytes) {
  const b = bytes;
  switch (encoding) {
    case 'u7':
    case 'bitfield7':
    case 'ascii7_char':
      return b[0] & 0x7f;
    case 'u14_7bit':
      return ((b[0] & 0x7f) << 7) | (b[1] & 0x7f);
    case 'pair_msb_lsb':
      return [b[0] & 0x7f, b[1] & 0x7f];
    case 'u8_nibbles':
      return ((b[0] & 0x0f) << 4) | (b[1] & 0x0f);
    case 'u16_nibbles':
      return ((b[0] & 0x0f) << 12) | ((b[1] & 0x0f) << 8) | ((b[2] & 0x0f) << 4) | (b[3] & 0x0f);
    case 'u24_7bit':
      return ((b[0] & 0x07) << 21) | ((b[1] & 0x7f) << 14) | ((b[2] & 0x7f) << 7) | (b[3] & 0x7f);
    default:
      throw new Error(`Unknown encoding: ${encoding}`);
  }
}

/** True when a parameter is a text field (one byte per character). */
export function isStringParam(param) {
  return param.values && param.values.kind === 'string';
}

/**
 * Names are "UTF8 (7-bit encoded)" (Data List p.124, 140, 153). A SEQTRAK dump
 * shows the usual Yamaha 8-to-7 packing: groups of 8 bytes, a first byte that
 * holds the top bit of the next 7 bytes, then those 7 bytes' low 7 bits.
 * Seen on hardware: "hats08" arrives as 00 68 61 74 73 30 38 00.
 * Which bit of the first byte belongs to which byte is not documented; here
 * bit i belongs to byte i. Plain ASCII never sets those bits, so it is safe.
 */
export function unpack7(bytes) {
  const out = [];
  for (let g = 0; g < bytes.length; g += 8) {
    const msbs = bytes[g];
    for (let i = 0; i < 7 && g + 1 + i < bytes.length; i++) {
      out.push((bytes[g + 1 + i] & 0x7f) | (((msbs >> i) & 1) << 7));
    }
  }
  return out;
}

/** Inverse of unpack7; the result is cut or padded with 0 to `size` bytes. */
export function pack7(raw, size) {
  const out = [];
  for (let g = 0; g < raw.length; g += 7) {
    const chunk = raw.slice(g, g + 7);
    let msbs = 0;
    chunk.forEach((b, i) => { msbs |= ((b >> 7) & 1) << i; });
    out.push(msbs, ...chunk.map((b) => b & 0x7f));
  }
  while (out.length < size) out.push(0);
  return out.slice(0, size);
}

/** Longest name, in UTF-8 bytes, that fits a packed field of `size` bytes. */
export function packedCapacity(size) {
  return Math.floor(size / 8) * 7 + Math.max(0, (size % 8) - 1);
}

/**
 * Write a parameter's value into a block's data array (in place).
 * Strings are UTF-8, packed 8-to-7 (see unpack7), padded with 0.
 */
export function writeParam(data, param, value) {
  if (isStringParam(param)) {
    let raw = Array.from(new TextEncoder().encode(String(value ?? '')));
    const cap = packedCapacity(param.size);
    while (raw.length > cap) raw = Array.from(new TextEncoder().encode(new TextDecoder().decode(new Uint8Array(raw)).slice(0, -1)));
    const bytes = pack7(raw, param.size);
    for (let i = 0; i < param.size; i++) data[param.offset + i] = bytes[i];
    return;
  }
  const bytes = encodeValue(param.encoding, value);
  for (let i = 0; i < bytes.length; i++) data[param.offset + i] = bytes[i];
}

/** Read a parameter's value from a block's data array. */
export function readParam(data, param) {
  if (isStringParam(param)) {
    const raw = unpack7(data.slice(param.offset, param.offset + param.size));
    const end = raw.indexOf(0);
    return new TextDecoder().decode(new Uint8Array(end < 0 ? raw : raw.slice(0, end))).replace(/\s+$/, '');
  }
  return decodeValue(param.encoding, data.slice(param.offset, param.offset + param.size));
}

/** The default value of a parameter as a value readParam would return. */
export function defaultValue(param) {
  if (isStringParam(param)) return '';
  return param.default;
}

/** Clamp a raw value to the parameter's documented range (if it has one). */
export function clampToRange(param, value) {
  if (!param.range || Array.isArray(value)) return value;
  const [lo, hi] = param.range;
  return Math.min(hi, Math.max(lo, value));
}
