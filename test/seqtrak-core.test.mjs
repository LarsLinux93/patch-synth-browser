// Offline tests for the sound test page core (no MIDI device needed).
// Run from the repo root:  node --test web/sound-test/test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { encodeValue, decodeValue, writeParam, defaultValue } from '../synths/seqtrak/codec.js';
import { bulkDump, parseMessage, dumpRequest, splitSysex, checksum } from '../synths/seqtrak/sysex.js';
import { loadSpec, noteName, RESERVED_DEFAULTS } from '../synths/seqtrak/spec.js';
import { Patch } from '../synths/seqtrak/patch.js';

import { loadSpecJson } from './spec-source.mjs';

const spec = await loadSpec(loadSpecJson);

test('encodings round-trip', () => {
  const cases = [
    ['u7', 100],
    ['u14_7bit', 4095],
    ['u14_7bit', 288],
    ['u8_nibbles', 0x80],
    ['u16_nibbles', 0x4000],
    ['u24_7bit', 0x00ffffff],
  ];
  for (const [enc, v] of cases) assert.equal(decodeValue(enc, encodeValue(enc, v)), v, enc);
  assert.deepEqual(encodeValue('u14_7bit', 0x120), [0x02, 0x20]);
  assert.deepEqual(encodeValue('u8_nibbles', 0x80), [0x08, 0x00]); // Detune default "08 00"
  assert.deepEqual(decodeValue('pair_msb_lsb', [0x0d, 0x2f]), [0x0d, 0x2f]);
});

test('checksum makes the 7-bit sum zero', () => {
  const bytes = [0x00, 0x54, 0x0c, 0x31, 0x17, 0x00, 1, 2, 3];
  const cc = checksum(bytes);
  assert.equal((bytes.reduce((a, b) => a + b, 0) + cc) & 0x7f, 0);
});

test('bulk dump frames and parses back', () => {
  const data = Array.from({ length: 80 }, (_, i) => i);
  const msg = bulkDump([0x31, 0x17, 0x00], data);
  assert.equal(msg[5], 0); // bh
  assert.equal(msg[6], 84); // bl: 80 + 4
  const parsed = parseMessage(msg);
  assert.equal(parsed.type, 'bulk');
  assert.deepEqual(parsed.addr, [0x31, 0x17, 0x00]);
  assert.deepEqual(parsed.data, data);
  assert.equal(parsed.countMatches, true);
  assert.equal(parsed.checksumOk.modelAddressData, true);
});

test('dump request for the sound edit buffer of SYNTH 1', () => {
  assert.deepEqual(dumpRequest([0x11, 0x02, 0x07]), [0xf0, 0x43, 0x20, 0x7f, 0x1c, 0x0c, 0x11, 0x02, 0x07, 0xf7]);
});

test('block addresses follow the Data List', () => {
  assert.deepEqual(spec.blockAddress('sound_general', { p: 7 }), [0x31, 0x17, 0x00]);
  assert.deepEqual(spec.blockAddress('awm_element_osc', { e: 2, p: 8 }), [0x41, 0x28, 0x00]);
  assert.deepEqual(spec.blockAddress('dx_operator', { o: 3 }), [0x49, 0x39, 0x00]);
  assert.equal(spec.identifyAddress([0x41, 0x28, 0x00]).block.id, 'awm_element_osc');
  assert.deepEqual(spec.identifyAddress([0x41, 0x28, 0x00]).vars, { e: 2, p: 8 });
  assert.equal(spec.identifyAddress([0x31, 0x27, 0x00]).block.id, 'sound_insertion_a');
  assert.equal(spec.identifyAddress([0x49, 0x19, 0x00]).vars.o, 1);
});

test('AWM2 init patch has every block with documented defaults', () => {
  const p = Patch.init(spec, 'awm2', 7);
  assert.deepEqual(p.missingBlocks(), []);
  // 6 common blocks (name, general, ins A, ins B, LFO, arp) + 8 x 2 element blocks
  assert.equal(p.blocks.size, 6 + 16);
  assert.equal(p.name, 'Init AWM2');
  assert.equal(p.get('sound_general', {}, 'volume'), 100);
  assert.deepEqual(p.get('sound_insertion_b', {}, 'insertion_b_type'), [0x0d, 0x2f]); // LP-HP FILTER
  assert.equal(p.get('awm_element_osc', { e: 0 }, 'element_assign'), 1);
  assert.equal(p.get('awm_element_osc', { e: 1 }, 'element_assign'), 0);
  assert.equal(p.get('awm_element_osc', { e: 0 }, 'trigger_gate_mode'), 1); // Synth track
  assert.equal(p.instance('sound_lfo').data[0x0d], 0x0f); // reserved default
  for (const b of p.blocks.values()) assert.equal(b.data.length, spec.block(b.blockId).size, b.blockId);
});

test('AWM2 init on a drum track has no arpeggiator block', () => {
  const p = Patch.init(spec, 'awm2', 0);
  assert.equal(p.instance('sound_arpeggiator'), undefined);
  assert.equal(p.get('awm_element_osc', { e: 0 }, 'trigger_gate_mode'), 0);
});

test('FM init patch: algorithm 1, operators 2 and 3 silent', () => {
  const p = Patch.init(spec, 'fm', 9);
  assert.deepEqual(p.missingBlocks(), []);
  assert.equal(p.instance('sound_lfo'), undefined);
  assert.equal(p.get('dx_common', {}, 'algorithm'), 0);
  const levels = [0, 1, 2, 3].map((o) => p.get('dx_operator', { o }, 'level_output_level'));
  assert.deepEqual(levels, [100, 0, 0, 100]);
});

test('patch survives a bulk round trip byte for byte', () => {
  const a = Patch.init(spec, 'fm', 9);
  a.set('dx_common', {}, 'algorithm', 4);
  a.set('sound_name', {}, 'sound_name', 'Round Trip');
  const msgs = a.toBulks({ kind: 'editBuffer', part: 9 });
  const stream = msgs.flat();
  const parsed = splitSysex(stream).map(parseMessage);
  assert.ok(parsed.every((m) => m.type === 'bulk' && m.checksumOk.modelAddressData));
  assert.deepEqual(parsed[0].addr, [0x11, 0x02, 0x09]);
  assert.deepEqual(parsed.at(-1).addr, [0x12, 0x02, 0x09]);
  const b = Patch.fromBulks(spec, parsed, 9);
  assert.equal(b.engine, 'fm');
  assert.equal(b.name, 'Round Trip');
  assert.equal(b.get('dx_common', {}, 'algorithm'), 4);
  for (const [k, blk] of a.blocks) assert.deepEqual(b.blocks.get(k).data, blk.data, k);
});

test('storing to a user slot readdresses blocks to part 0', () => {
  const p = Patch.init(spec, 'awm2', 8);
  const msgs = p.toBulks({ kind: 'user', bank: 1, program: 5 }).map(parseMessage);
  assert.deepEqual(msgs[0].addr, [0x11, 0x03, 0x05]);
  const general = msgs.find((m) => m.addr[0] === 0x31 && (m.addr[1] & 0xf0) === 0x10);
  assert.deepEqual(general.addr, [0x31, 0x10, 0x00]);
});

test('parameter change message for one element parameter', () => {
  const p = Patch.init(spec, 'awm2', 7);
  p.set('awm_element_filter', { e: 0 }, 'filter_cutoff_frequency', 200);
  const param = p.param('awm_element_filter', 'filter_cutoff_frequency');
  const msg = p.parameterChangeFor('awm_element_filter', { e: 0 }, 'filter_cutoff_frequency');
  assert.deepEqual(msg, [0xf0, 0x43, 0x10, 0x7f, 0x1c, 0x0c, 0x42, 0x07, param.offset, 0x01, 0x48, 0xf7]);
});

test('display formatting', () => {
  assert.equal(noteName(60), 'C3');
  assert.equal(noteName(0), 'C-2');
  const pan = spec.block('sound_general').params.find((x) => x.id === 'pan');
  assert.equal(spec.format(pan, 64), 'C');
  assert.equal(spec.format(pan, 54), 'L10');
  const wave = spec.block('awm_element_osc').params.find((x) => x.id === 'wave_number');
  assert.match(spec.format(wave, 1), /CF3 Stretch Sw St/);
});

test('init image equals per-param defaults plus reserved bytes', async () => {
  const ids = new Set([...spec.soundLayout('awm2', 7), ...spec.soundLayout('fm', 9)].map((x) => x.blockId));
  for (const b of spec.raw.addressMap.blocks.filter((x) => ids.has(x.id))) {
    const data = new Array(b.size).fill(0);
    for (const [off, val] of Object.entries(RESERVED_DEFAULTS[b.id] || {})) data[Number(off)] = val;
    for (const param of b.params) writeParam(data, param, defaultValue(param));
    const img = b.default_image.trim().split(/\s+/).map((h) => parseInt(h, 16));
    assert.deepEqual(img, data, b.id);
  }
});
