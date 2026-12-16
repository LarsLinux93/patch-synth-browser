// Messages captured from a real SEQTRAK (Chris, 2026-12-16, SYNTH 1 edit buffer).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMessage, bulkDump } from '../synths/seqtrak/sysex.js';
import { readParam, writeParam, pack7, unpack7 } from '../synths/seqtrak/codec.js';

const hex = (s) => s.trim().split(/\s+/).map((h) => parseInt(h, 16));
const header = hex('F0 43 00 7F 1C 00 04 0C 11 02 07 5A F7');
const nameBlock = hex(`F0 43 00 7F 1C 00 6E 0C 31 07 00 00 68 61 74 73 30 38 ${'00 '.repeat(94)}02 00 05 00 00 1D F7`);

test('the SEQTRAK checksum covers model + address + data', () => {
  for (const m of [header, nameBlock]) {
    const p = parseMessage(m);
    assert.equal(p.type, 'bulk');
    assert.equal(p.countMatches, true);
    assert.deepEqual(p.checksumOk, { modelAddressData: true, withModel: false, withoutModel: false });
  }
  assert.deepEqual(bulkDump([0x11, 0x02, 0x07], []), header);
});

test('sound names are 8-to-7 packed: "hats08"', () => {
  const p = parseMessage(nameBlock);
  const param = { offset: 0, size: 100, values: { kind: 'string' } };
  assert.equal(readParam(p.data, param), 'hats08');
  const data = p.data.slice();
  writeParam(data, param, 'hats08');
  assert.deepEqual(data, p.data);
  assert.deepEqual(bulkDump([0x31, 0x07, 0x00], p.data), nameBlock);
});

test('pack7 and unpack7 are inverse, also for bytes above 127', () => {
  const raw = Array.from(new TextEncoder().encode('Grüße Pad ♪'));
  const packed = pack7(raw, 100);
  assert.ok(packed.every((b) => b < 0x80));
  assert.deepEqual(unpack7(packed).slice(0, raw.length), raw);
});
