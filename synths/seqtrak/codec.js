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
 * Write a parameter's value into a block's data array (in place).
 * Strings are stored one 7-bit character per byte, padded with 0.
 */
export function writeParam(data, param, value) {
  if (isStringParam(param)) {
    const s = String(value ?? '');
    for (let i = 0; i < param.size; i++) {
      const code = i < s.length ? s.charCodeAt(i) : 0;
      data[param.offset + i] = code < 0x80 ? code : 0x3f; // '?' for non-ASCII (7-bit packing of UTF-8 is undocumented)
    }
    return;
  }
  const bytes = encodeValue(param.encoding, value);
  for (let i = 0; i < bytes.length; i++) data[param.offset + i] = bytes[i];
}

/** Read a parameter's value from a block's data array. */
export function readParam(data, param) {
  if (isStringParam(param)) {
    let s = '';
    for (let i = 0; i < param.size; i++) {
      const c = data[param.offset + i] & 0x7f;
      if (c === 0) break;
      s += String.fromCharCode(c);
    }
    return s.replace(/\s+$/, '');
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
