import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDriver } from '../synths/seqtrak/driver.js';
import { parseCart, chooseAlgorithm, guessCategory } from '../synths/seqtrak/dx7.js';
import { loadAnyJson } from './spec-source.mjs';
import { FakeSeqtrak } from './fake-seqtrak.mjs';

const driver = await createDriver({ loadJson: loadAnyJson });

// Build a 32-voice cartridge in the packed 128-byte voice layout (the inverse of dx7.js).
function packVoice(v) {
  const x = new Array(128).fill(0);
  for (let i = 0; i < 6; i++) {
    const o = v.ops[5 - i];
    const b = i * 17;
    o.rate.forEach((r, k) => { x[b + k] = r; });
    o.level.forEach((l, k) => { x[b + 4 + k] = l; });
    x[b + 8] = o.bp; x[b + 9] = o.ld; x[b + 10] = o.rd;
    x[b + 11] = (o.rc << 2) | o.lc; x[b + 12] = (o.det << 3) | o.rs; x[b + 13] = (o.kvs << 2) | o.ams;
    x[b + 14] = o.ol; x[b + 15] = (o.fc << 1) | o.mode; x[b + 16] = o.ff;
  }
  v.pr.forEach((r, k) => { x[102 + k] = r; });
  v.pl.forEach((l, k) => { x[106 + k] = l; });
  x[110] = v.alg - 1; x[111] = (v.oks << 3) | v.fb; x[112] = v.lfs; x[113] = v.lfd; x[114] = v.lpmd; x[115] = v.lamd;
  x[116] = (v.lpms << 4) | (v.lfw << 1) | v.lks; x[117] = v.trnsp;
  [...v.name.padEnd(10)].forEach((c, k) => { x[118 + k] = c.charCodeAt(0); });
  return x;
}
const op = (ol, extra = {}) => ({ rate: [99, 50, 40, 60], level: [99, 90, 80, 0], bp: 39, ld: 0, rd: 20, lc: 0, rc: 3, rs: 2, det: 7, ams: 0, kvs: 3, ol, mode: 0, fc: 1, ff: 0, ...extra });
const voice = (name, alg, ols, extra = {}) => ({
  ops: ols.map((ol) => op(ol)), pr: [99, 99, 99, 99], pl: [50, 50, 50, 50], alg, fb: 7, oks: 1, lfs: 35, lfd: 0, lpmd: 0, lamd: 0,
  lks: 1, lfw: 4, lpms: 3, trnsp: 24, name, ...extra,
});
function cart(voices) {
  const data = voices.flatMap(packVoice);
  const sum = data.reduce((a, b) => a + b, 0);
  return Uint8Array.from([0xf0, 0x43, 0x00, 0x09, 0x20, 0x00, ...data, (-sum) & 0x7f, 0xf7]);
}
const thirtyTwo = (first) => [first, ...Array.from({ length: 31 }, (_, i) => voice(`Voice ${i + 2}`, (i % 32) + 1, [99, 80, 99, 80, 99, 80]))];

test('parses a DX7 cartridge: names, fields, checksum', () => {
  const v = voice('Glass Bass', 5, [99, 70, 99, 60, 0, 0], { trnsp: 12, lfw: 5 });
  v.ops[1].det = 14; v.ops[1].fc = 3; v.ops[1].ff = 50; v.ops[1].mode = 1;
  const { voices, checksumOk } = parseCart(cart(thirtyTwo(v)));
  assert.equal(checksumOk, true);
  assert.equal(voices.length, 32);
  const p = voices[0];
  assert.equal(p.name, 'Glass Bass');
  assert.equal(p.alg, 5);
  assert.equal(p.trnsp, 12);
  assert.equal(p.lfw, 5);
  assert.deepEqual([p.ops[1].det, p.ops[1].fc, p.ops[1].ff, p.ops[1].mode], [14, 3, 50, 1]);
  assert.deepEqual(p.ops.map((o) => o.ol), [99, 70, 99, 60, 0, 0]);
});

test('algorithm choice keeps the operators that sound', () => {
  // DX7 algorithm 5 = three 2-op stacks; with OP5/OP6 silent, 2>1 and 4>3 remain = SEQTRAK algorithm 8.
  const c = chooseAlgorithm(voice('x', 5, [99, 70, 99, 60, 0, 0]));
  assert.equal(c.alg, 8);
  assert.deepEqual([...c.dropped].sort(), [5, 6]);
  // DX7 algorithm 32 = all carriers -> SEQTRAK algorithm 12, the four loudest kept.
  const all = chooseAlgorithm(voice('y', 32, [99, 99, 99, 99, 40, 30]));
  assert.equal(all.alg, 12);
  assert.deepEqual([...all.dropped].sort(), [5, 6]);
  // DX7 algorithm 1 with OP5/OP6 quiet: 2>1 and 4>3 = SEQTRAK algorithm 8.
  assert.equal(chooseAlgorithm(voice('z', 1, [99, 80, 99, 75, 20, 10])).alg, 8);
});

test('category guess from the name', () => {
  assert.equal(guessCategory('LowCarpopa'), 0);
  assert.equal(guessCategory('Space Pad'), 5);
  assert.equal(guessCategory('VillageOrg'), 4);
  assert.equal(guessCategory('Whatever'), 1);
});

test('importBank converts all 32 voices for the DX track with names and DX categories', () => {
  const bank = driver.importBank(cart(thirtyTwo(voice('Tooropulse', 22, [99, 75, 48, 99, 98, 77]))));
  assert.equal(bank.items.length, 32);
  const first = bank.items[0];
  assert.equal(first.name, 'Tooropulse');
  assert.equal(first.patch.part, 9);
  assert.deepEqual(driver.category(first.patch), { group: 2, category: 13 }); // "pulse" -> Rhythmic
  assert.match(first.info, /DX7 algorithm 22 -> SEQTRAK \d+/);
  // operators: 4 on, values scaled 0-99 -> 0-127
  for (let o = 0; o < 4; o++) assert.equal(first.patch.get('dx_operator', { o }, 'on_off'), 1);
  // round trip through .syx keeps the name
  const back = driver.fromSyx(driver.toSyx(first.patch), 9).patch;
  assert.equal(driver.getName(back), 'Tooropulse');
});

test('importBank ignores files that are not a DX7 cartridge', () => {
  assert.equal(driver.importBank(driver.toSyx(driver.newPatch(9))), null);
  assert.equal(driver.importBank(new Uint8Array([0xf0, 0x43, 0x00, 0x09, 0x20, 0x00, 1, 2, 3, 0xf7])), null);
});

test('storeWithReceipt stores and reads the SEQTRAK receipt', async () => {
  const dev = new FakeSeqtrak();
  dev.receipts = true;
  const bank = driver.importBank(cart(thirtyTwo(voice('Litehouze', 32, [86, 90, 97, 99, 83, 72]))));
  const r = await driver.storeWithReceipt(dev.io(), bank.items[0].patch, 5, 3, { idleMs: 50 });
  assert.equal(r.ok, true);
  const item = await driver.readUserSlot(dev.io(), 5, 3);
  assert.equal(item.name, 'Litehouze');
  assert.equal(item.empty, false);
  assert.equal(item.engine, 'fm');
  const silent = new FakeSeqtrak();
  const n = await driver.storeWithReceipt(silent.io(), bank.items[1].patch, 5, 4, { idleMs: 20 });
  assert.equal(n.ok, null);
});
