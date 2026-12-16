import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDriver, OTHER_SYNTH_HINTS } from '../synths/seqtrak/driver.js';
import { nameTail } from '../synths/seqtrak/experiments.js';
import { loadAnyJson } from './spec-source.mjs';
import { FakeSeqtrak } from './fake-seqtrak.mjs';

const driver = await createDriver({ loadJson: loadAnyJson });
const ctx = (extra = {}) => ({ target: 7, bank: 16, slot: 120, patch: null, confirm: () => true, ...extra });

/** A fake SEQTRAK whose DX and SYNTH 1 edit buffers hold init sounds. */
function device() {
  const dev = new FakeSeqtrak();
  dev.load(driver.sendMessages(driver.newPatch(9), 9));
  dev.load(driver.sendMessages(driver.newPatch(7), 7));
  return dev;
}

test('new sounds are filed under their track group, first category (bytes 0x66-0x67)', () => {
  assert.deepEqual(nameTail(driver.newPatch(0)), [0, 1, 0, 0, 0, 0]);
  assert.deepEqual(nameTail(driver.newPatch(7)), [0, 2, 1, 0, 0, 0]);
  assert.deepEqual(nameTail(driver.newPatch(9)), [0, 4, 2, 0, 0, 0]);
  const p = driver.newPatch(7);
  const [group, category] = driver.patchFields(p);
  assert.equal(category.options[5].label, '6 Pad');
  category.set('5');
  assert.equal(driver.categoryLabel(1, 5), 'Synth / Pad');
  assert.match(driver.describe(p), /filed as Synth \/ Pad/);
  // The bytes travel in the name block of a store.
  const name = driver.storeMessages(p, 16, 1).find((m) => m[8] === 0x31 && m[9] === 0x00);
  assert.deepEqual(name.slice(11 + 0x64, 11 + 0x6a), [0, 2, 1, 5, 0, 0]);
  group.set('2');
  assert.deepEqual(nameTail(p).slice(1, 4), [4, 2, 0]);
  assert.equal(driver.patchFields(p)[1].options[1].label, '2 Synth Lead');
});

test('every experiment names its hypothesis, source and expected result', () => {
  const ids = driver.experiments.map((x) => x.id);
  assert.deepEqual(ids, ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T9', 'P6', 'P7', 'P2', 'P5']);
  for (const x of driver.experiments) {
    for (const k of ['label', 'hypothesis', 'source', 'expect', 'kind']) assert.ok(x[k], `${x.id}.${k}`);
    assert.ok(x.run || x.variants || x.kind === 'listen', x.id);
  }
});

test('readings from other synths are shown, marked unconfirmed, and can be switched off', () => {
  const p = driver.newPatch(9);
  p.set('dx_common', {}, 'peg_level_1', 76);
  const panel = driver.pages(p).flatMap((pg) => pg.sections).flatMap((s) => s.groups).flatMap((g) => g.controls);
  const peg = panel.find((c) => c.key.startsWith('dx_common|') && c.key.endsWith('|peg_level_1'));
  assert.equal(peg.format(76), '+12 semitones (reface DX, unconfirmed)');
  const wave = panel.find((c) => c.key.startsWith('dx_common|') && c.key.endsWith('|lfo_wave'));
  assert.deepEqual(wave.options.map((o) => o.label).slice(3), ['Saw Down (reface DX, unconfirmed)', 'Square (reface DX, unconfirmed)', 'S&H 8 (reface DX, unconfirmed)', 'S&H (reface DX, unconfirmed)']);
  driver.settings.otherSynthHints.value = false;
  try {
    const plain = driver.pages(p).flatMap((pg) => pg.sections).flatMap((s) => s.groups).flatMap((g) => g.controls)
      .find((c) => c.key === peg.key);
    assert.ok(!plain.format(76).includes('reface'));
  } finally {
    driver.settings.otherSynthHints.value = true;
  }
  // Every hint points at a real parameter.
  for (const key of Object.keys(OTHER_SYNTH_HINTS)) {
    const [blockId, paramId] = key.split('.');
    assert.ok(driver.spec.block(blockId).params.some((x) => x.id === paramId), key);
  }
});

test('a drum kit shows its elements by key', () => {
  const kit = driver.newPatch(0);
  driver.setSoundType(kit, 3);
  for (let e = 0; e < 7; e++) {
    kit.set('awm_element_osc', { e }, 'element_assign', 1);
    kit.set('awm_element_osc', { e }, 'note_limit_low', 60 + e);
    kit.set('awm_element_osc', { e }, 'note_limit_high', 60 + e);
  }
  const titles = driver.pages(kit).map((p) => p.title).filter((t) => t.startsWith('Element'));
  assert.equal(titles[0], 'Element 1 · key C3');
  assert.equal(titles[6], 'Element 7 · key F#3');
  assert.equal(titles[7], 'Element 8 (off)');
});

test('T1 and T6 pass when the device keeps the values, and put the original back', async () => {
  const dev = device();
  const x = Object.fromEntries(driver.experiments.map((e) => [e.id, e]));
  const t1 = await x.T1.run(dev.io(), ctx());
  assert.equal(t1.ok, true, t1.lines.join('\n'));
  const t6 = await x.T6.run(dev.io(), ctx());
  assert.equal(t6.ok, true, t6.lines.join('\n'));
  const after = (await driver.readPatch(dev.io(), 9)).patch;
  assert.equal(after.get('dx_common', {}, 'lfo_wave'), 0);
});

test('T8 tells a kept 0 from a corrected one', async () => {
  const x = driver.experiments.find((e) => e.id === 'T8');
  const keeps = device();
  assert.equal((await x.run(keeps.io(), ctx())).ok, false);
  const clamps = device();
  // Wave Number is 2 bytes at element offset 3: a device that turns 0 into 1.
  clamps.clamp = (ah, am, al, data) => (ah === 0x41 && al === 3 && data.every((d) => d === 0) ? [0, 1] : null);
  assert.equal((await x.run(clamps.io(), ctx())).ok, true);
});

test('listening variants send prepared sounds to the right track', async () => {
  const dev = device();
  const x = Object.fromEntries(driver.experiments.map((e) => [e.id, e]));
  await x.T2.variants[1].run(driver, dev.io(), ctx());
  const fm = (await driver.readPatch(dev.io(), 9)).patch;
  assert.equal(fm.get('dx_common', {}, 'peg_level_4'), 76);
  assert.equal(fm.get('dx_operator', { o: 0 }, 'peg_on_off'), 1);
  assert.equal(fm.get('dx_operator', { o: 3 }, 'level_output_level'), 0);
  await x.T4.variants[3].run(driver, dev.io(), ctx());
  assert.equal((await driver.readPatch(dev.io(), 9)).patch.get('dx_operator', { o: 0 }, 'freq_mode'), 1);
  await x.T7.variants[1].run(driver, dev.io(), ctx({ target: 9 })); // DX target falls back to SYNTH 1
  assert.equal((await driver.readPatch(dev.io(), 7)).patch.get('awm_element_osc', { e: 0 }, 'pitch_key_follow_sensitivity'), 80);
});

test('P6 stores a Synth / Pad sound and P2 lists it', async () => {
  const dev = device();
  const x = Object.fromEntries(driver.experiments.map((e) => [e.id, e]));
  const p6 = await x.P6.run(dev.io(), ctx({ bank: 1, slot: 3 }));
  assert.equal(p6.ok, true, p6.lines.join('\n'));
  const sel = [];
  await x.P6.variants[0].run(driver, { send: (m) => sel.push(m) }, ctx({ bank: 1, slot: 3 }));
  assert.deepEqual(sel, [[0xb7, 0, 63], [0xb7, 0x20, 32], [0xc7, 2]]);
  const p2 = await x.P2.run(dev.io(), ctx({ bank: 1 }));
  assert.equal(p2.lines[3], '3: "P6 SYNTH PAD" (awm2), type 2, filed as Synth / Pad, 00 02 01 05 00 00');
  assert.equal(p2.lines[1], '1: empty');
  const p7 = await x.P7.run(dev.io(), ctx({ bank: 1, slot: 3 }));
  assert.match(p7.lines[0], /slot 3: "P6 SYNTH PAD"/);
  assert.match(p7.lines[1], /slot 50: no blocks/);
});

test('P5 needs a drum kit in the editor', async () => {
  const dev = device();
  const p5 = driver.experiments.find((e) => e.id === 'P5');
  const notKit = await p5.run(dev.io(), ctx({ patch: driver.newPatch(0) }));
  assert.equal(notKit.ok, false);
  const kit = driver.newPatch(0);
  driver.setSoundType(kit, 3);
  const r = await p5.run(dev.io(), ctx({ patch: kit, bank: 2, slot: 5 }));
  assert.equal(r.ok, true, r.lines.join('\n'));
});

test('the browser lists user sounds with the category from their name bytes', async () => {
  const dev = new FakeSeqtrak();
  const p = driver.newPatch(7);
  driver.setName(p, 'My Pad');
  driver.setCategory(p, 1, 5);
  dev.load(driver.storeMessages(p, 2, 1));
  const items = [];
  await driver.listBank(dev.io(), 'user:2', { from: 1, to: 1, onItem: (i) => items.push(i) });
  assert.equal(items[0].category, 'Pad');
  assert.equal(items[0].group, 'Synth');
  assert.equal(driver.browseCategories(9)[1], 'Synth Lead');
  assert.equal(driver.browseCategories(0)[0], 'Kick');
  assert.match(driver.storeHint(p), /Synth \/ Pad/);
});
