import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createDriver } from '../synths/seqtrak/driver.js';
import { loadAnyJson } from './spec-source.mjs';
import { FakeSeqtrak } from './fake-seqtrak.mjs';

const driver = await createDriver({ loadJson: loadAnyJson });

test('starter presets load, are valid, and fit the insertion slots', async () => {
  const lib = JSON.parse(await readFile(new URL('../synths/seqtrak/fx-presets.json', import.meta.url), 'utf8'));
  assert.equal(lib.format, 'seqtrak-fx-presets');
  assert.ok(driver.fx.presets.length >= 10);
  for (const p of driver.fx.presets) {
    assert.deepEqual(driver.fx.check(p), [], p.name);
    assert.ok(driver.fx.fits('a', p) && driver.fx.fits('b', p), p.name);
    assert.ok(p.credit && p.credit.url, `${p.name} has a credit`);
  }
});

test('applying a preset sets type and parameters, switches Insertion A on, and reads back the same', () => {
  const patch = driver.newPatch(7);
  patch.set('sound_general', {}, 'insertion_fx_switch', 2); // A off
  const dub = driver.fx.presets.find((p) => p.name === 'Dub Delay');
  const msgs = driver.fx.apply(patch, 'a', dub);
  assert.ok(msgs.length >= dub.params.length + 1);
  assert.ok(msgs.every((m) => m[0] === 0xf0 && m[2] >> 4 === 1)); // parameter changes
  const back = driver.fx.read(patch, 'a');
  assert.equal(back.effect.name, 'ANALOG DELAY RETRO');
  assert.ok(driver.fx.same(back, dub));
  assert.equal(patch.get('sound_general', {}, 'insertion_fx_switch') & 1, 1);
  // B keeps its own effect
  assert.ok(!driver.fx.same(driver.fx.read(patch, 'b'), dub));
});

test('a preset survives a .syx round trip of the sound (stored with the patch)', () => {
  const patch = driver.newPatch(9);
  const gate = driver.fx.presets.find((p) => p.name === 'Trance Gate');
  driver.fx.apply(patch, 'b', gate);
  const back = driver.fromSyx(driver.toSyx(patch), 9).patch;
  assert.ok(driver.fx.same(driver.fx.read(back, 'b'), gate));
});

test('check() reports broken presets', () => {
  const bad = { format: 'seqtrak-fx-preset', name: 'x', effect: { name: 'ANALOG DELAY RETRO', msb: 2, lsb: 96 }, params: [{ no: 4, raw: 9 }, { no: 23, raw: 0 }] };
  const problems = driver.fx.check(bad);
  assert.equal(problems.length, 2);
  assert.ok(driver.fx.check({ format: 'nope' }).length >= 2);
});

test('findFreeSlot skips used slots and detects the empty-slot echo', async () => {
  const dev = new FakeSeqtrak();
  dev.echoEmpty = true;
  const mk = (name) => { const p = driver.newPatch(7); driver.setName(p, name); return p; };
  dev.load(driver.storeMessages(mk('Factory A'), 1, 1));
  dev.load(driver.storeMessages(mk('Factory B'), 1, 2));
  dev.load(driver.storeMessages(mk('Mine 1'), 2, 1));
  dev.load(driver.storeMessages(mk('Mine 2'), 2, 2));
  const reads = [];
  const free = await driver.findFreeSlot(dev.io(), { idleMs: 20, onRead: (item, bank) => reads.push(`${bank}:${item.slot}:${item.empty ? 'empty' : item.name}`) });
  assert.deepEqual(free, { bank: 2, slot: 3 });
  assert.deepEqual(reads, ['2:1:Mine 1', '2:2:Mine 2', '2:3:empty']);
  // remembered slots are skipped without reading
  const reads2 = [];
  const free2 = await driver.findFreeSlot(dev.io(), { idleMs: 20, known: (b, s) => (b === 2 && s <= 2 ? 'used' : undefined), onRead: (i, b) => reads2.push(`${b}:${i.slot}`) });
  assert.deepEqual(free2, { bank: 2, slot: 3 });
  assert.deepEqual(reads2, ['2:3']);
});

test('findFreeSlot finds the first slot of an empty bank', async () => {
  const dev = new FakeSeqtrak();
  dev.echoEmpty = true;
  const mk = (name) => { const p = driver.newPatch(7); driver.setName(p, name); return p; };
  dev.load(driver.storeMessages(mk('Factory A'), 1, 1));
  dev.load(driver.storeMessages(mk('Factory B'), 1, 2));
  const free = await driver.findFreeSlot(dev.io(), { idleMs: 20 });
  assert.deepEqual(free, { bank: 2, slot: 1 });
});
