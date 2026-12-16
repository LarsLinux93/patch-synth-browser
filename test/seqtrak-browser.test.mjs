import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDriver } from '../synths/seqtrak/driver.js';
import { loadAnyJson } from './spec-source.mjs';
import { FakeSeqtrak } from './fake-seqtrak.mjs';

const driver = await createDriver({ loadJson: loadAnyJson });

test('preset banks follow the track type', async () => {
  assert.equal(driver.browseBanks(0)[0].value, 'preset:drum');
  assert.equal(driver.browseBanks(7)[0].value, 'preset:synth');
  assert.equal(driver.browseBanks(9)[0].value, 'preset:dx');
  const items = [];
  await driver.listBank(null, 'preset:dx', { onItem: (i) => items.push(i) });
  assert.equal(items.length, 100);
  assert.equal(items[0].slot, 1933);
});

test('select messages: Bank MSB 63, LSB, Program Change on the track channel', () => {
  // DX = channel 10; Sound List no. 1933 -> LSB 15, program 12 (inferred mapping)
  assert.deepEqual(driver.selectMessages(9, 'preset:dx', { slot: 1933 }), [[0xb9, 0, 63], [0xb9, 0x20, 15], [0xc9, 12]]);
  // SYNTH 1 = channel 8; User 16 slot 1 -> LSB 47, program 0
  assert.deepEqual(driver.selectMessages(7, 'user:16', { slot: 1 }), [[0xb7, 0, 63], [0xb7, 0x20, 47], [0xc7, 0]]);
});

test('user bank scan reads names and reports empty slots', async () => {
  const dev = new FakeSeqtrak();
  const p = driver.newPatch(7);
  driver.setName(p, 'Stored Pad');
  dev.load(driver.storeMessages(p, 3, 2));
  const items = [];
  await driver.listBank(dev.io(), 'user:3', { from: 1, to: 3, onItem: (i) => items.push(i) });
  assert.deepEqual(items.map((i) => [i.slot, i.empty, i.name]), [[1, true, ''], [2, false, 'Stored Pad'], [3, true, '']]);
  assert.deepEqual(dev.sent.map((m) => m.slice(6, 9)), [[0x11, 0x05, 0], [0x11, 0x05, 1], [0x11, 0x05, 2]]);
  const opened = driver.patchFromItem(items[1], 7);
  assert.equal(opened.part, 7);
  assert.equal(opened.name.trim(), 'Stored Pad');
});

test('checks pass against a device that behaves as documented', async () => {
  const dev = new FakeSeqtrak();
  const start = driver.newPatch(7);
  driver.setName(start, 'On Track');
  dev.load(driver.sendMessages(start, 7));
  const io = dev.io();
  const ctx = { target: 7, bank: 16, slot: 128, patch: start, confirm: () => true };
  for (const c of driver.checks) {
    const r = await c.run(io, ctx);
    if (c.id === 'readslot') continue; // nothing stored yet when it runs
    assert.ok(r.ok, `${c.id}: ${r.lines.join(' | ')}`);
  }
  const again = await driver.checks.find((c) => c.id === 'readslot').run(io, ctx);
  assert.equal(again.ok, null);
  assert.match(again.lines[0], /User 16 slot 128: "CHK \d\d:\d\d:\d\d"/);
});

test('compare report names the parameters that differ', () => {
  const a = driver.newPatch(9);
  const b = driver.newPatch(9);
  b.set('dx_common', {}, 'algorithm', 4);
  const r = driver.compareReport('t', a, b);
  assert.equal(r.ok, false);
  assert.match(r.lines.join('\n'), /dx_common algorithm: sent 0, got 4/);
});

test('Format Version from a read is reused for patches without one; arpeggiator can be left out of a user store', async () => {
  const d = await createDriver({ loadJson: loadAnyJson });
  const dev = new FakeSeqtrak();
  const src = d.newPatch(7);
  src.formatVersion = [1, 2, 3, 4];
  dev.load(d.sendMessages(src, 7));
  const { notes } = await d.readPatch(dev.io(), 7);
  assert.match(notes.join(' '), /Format Version data: 01 02 03 04/);
  const init = d.newPatch(8);
  const msgs = d.sendMessages(init, 8);
  assert.deepEqual(msgs[1].slice(8, 15), [0x00, 0x7f, 0x00, 1, 2, 3, 4]);
  d.settings.userArpeggiator.value = 'omit';
  assert.ok(!d.storeMessages(init, 1, 1).some((m) => m[8] === 0x31 && m[9] === 0x50));
  d.settings.userArpeggiator.value = 'include';
  assert.ok(d.storeMessages(init, 1, 1).some((m) => m[8] === 0x31 && m[9] === 0x50));
});

test('check 1 reports when the device ignores a bulk set (wrong checksum)', async () => {
  const d = await createDriver({ loadJson: loadAnyJson });
  const dev = new FakeSeqtrak();
  dev.load(d.sendMessages(d.newPatch(7), 7));
  d.settings.checksum.value = 'withModel';
  const r = await d.checks[0].run(dev.io(), { target: 7 });
  assert.equal(r.ok, false);
  assert.match(r.lines.join('\n'), /ignored the bulk set/);
});

test('reserved-byte differences are information, not failures', () => {
  const a = driver.newPatch(7);
  const b = driver.newPatch(7);
  b.instance('sound_lfo').data[0x0d] = 0;
  const r = driver.compareReport('t', a, b);
  assert.equal(r.ok, true);
  assert.match(r.lines.join('\n'), /Information only, 1 differences in reserved bytes/);
});

test('empty user slots that repeat the previous slot are detected', async () => {
  const dev = new FakeSeqtrak();
  dev.echoEmpty = true;
  const a = driver.newPatch(7);
  driver.setName(a, 'Sound A');
  const b = driver.newPatch(7);
  driver.setName(b, 'Sound B');
  dev.load(driver.storeMessages(a, 4, 1));
  dev.load(driver.storeMessages(b, 4, 2));
  dev.load(driver.storeMessages(b, 4, 4)); // a real duplicate of slot 2, after an empty slot 3
  dev.load(driver.storeMessages(b, 4, 5)); // and right after slot 4
  const items = [];
  await driver.listBank(dev.io(), 'user:4', { from: 1, to: 6, onItem: (i) => items.push(i) });
  assert.deepEqual(items.map((i) => [i.slot, i.empty, i.name]), [
    [1, false, 'Sound A'], [2, false, 'Sound B'], [3, true, ''], [4, false, 'Sound B'], [5, false, 'Sound B'], [6, true, ''],
  ]);
  assert.ok(items[2].echo);
  assert.match(items[4].notes.at(-1), /confirmed by a re-check/);
});
