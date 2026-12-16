import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDriver } from '../synths/seqtrak/driver.js';
import { isStringParam } from '../synths/seqtrak/codec.js';
import { loadAnyJson } from './spec-source.mjs';

const driver = await createDriver({ loadJson: loadAnyJson });

for (const [target, engine] of [[7, 'awm2'], [0, 'awm2'], [9, 'fm']]) {
  test(`every parameter is on exactly one control, unused effect parameters left out (track ${target})`, () => {
    const patch = driver.newPatch(target);
    assert.equal(patch.engine, engine);
    const seen = new Map();
    for (const page of driver.pages(patch)) {
      for (const s of page.sections) for (const g of s.groups) for (const c of g.controls) {
        seen.set(c.key, (seen.get(c.key) || 0) + 1);
        assert.ok(typeof c.format(c.get()) === 'string', c.key);
      }
    }
    for (const b of patch.blocks.values()) {
      for (const p of driver.spec.block(b.blockId).params) {
        if (isStringParam(p)) continue;
        const { p: _part, ...vars } = b.vars; // the part is not part of a block's identity
        if (p.values.kind === 'effect_param') {
          // Only the parameters the block's current effect type uses are shown.
          const typeId = driver.spec.block(b.blockId).params.find((x) => x.values.kind === 'effect_type').id;
          const used = driver.spec.effectParamNames(patch.get(b.blockId, vars, typeId)) || [];
          if (!used.some((x) => x.no === p.values.param_no)) continue;
        }
        const key = `${b.blockId}|${JSON.stringify(vars)}|${p.id}`;
        assert.equal(seen.get(key), 1, key);
      }
    }
  });
}

test('pages: AWM2 has 8 elements, FM has 4 operators', () => {
  const awm = driver.pages(driver.newPatch(7)).map((p) => p.title);
  assert.deepEqual(awm, ['Common', 'Effects', 'LFO', 'Arpeggio', 'Element 1', ...[2, 3, 4, 5, 6, 7, 8].map((n) => `Element ${n} (off)`)]);
  const fm = driver.pages(driver.newPatch(9)).map((p) => p.title);
  assert.deepEqual(fm, ['Common', 'Effects', 'LFO', 'Arpeggio', 'FM', 'Operator 1', 'Operator 2', 'Operator 3', 'Operator 4']);
});

test('drum tracks have no arpeggio page', () => {
  assert.ok(!driver.pages(driver.newPatch(0)).some((p) => p.id === 'arp'));
});

test('control set returns a parameter change and updates the patch', () => {
  const patch = driver.newPatch(7);
  const c = driver.pages(patch)[0].sections[0].groups[0].controls.find((x) => x.key.endsWith('|volume'));
  const { messages } = c.set(90);
  assert.equal(c.get(), 90);
  assert.deepEqual(messages[0].slice(0, 6), [0xf0, 0x43, 0x10, 0x7f, 0x1c, 0x0c]);
  assert.equal(messages[0].at(-2), 90);
});

test('.syx export and import round-trip', () => {
  const patch = driver.newPatch(9);
  driver.setName(patch, 'Bell');
  const { patch: back } = driver.fromSyx(driver.toSyx(patch), 7);
  assert.equal(back.engine, 'fm');
  assert.equal(back.part, 9);
  assert.equal(back.name.trim(), 'Bell');
  assert.deepEqual([...driver.toSyx(back)], [...driver.toSyx(patch)]);
});

test('readPatch sends a dump request and builds the patch from the reply', async () => {
  const source = driver.newPatch(8);
  driver.setName(source, 'FromDevice');
  const sent = [];
  const io = {
    send: (m) => sent.push(m),
    collect: async () => driver.sendMessages(source, 8),
  };
  const { patch, notes } = await driver.readPatch(io, 8);
  assert.deepEqual(sent[0], [0xf0, 0x43, 0x20, 0x7f, 0x1c, 0x0c, 0x11, 0x02, 0x08, 0xf7]);
  assert.equal(patch.name.trim(), 'FromDevice');
  assert.match(notes[0], /modelAddressData 2\d\/2\d/);
});

test('store addresses blocks as part 0 under a user bank header', () => {
  const msgs = driver.storeMessages(driver.newPatch(7), 3, 5);
  assert.deepEqual(msgs[0].slice(8, 11), [0x11, 0x05, 0x04]);
});

test('FM sounds carry an LFO block (hardware finding), read from part 9', () => {
  const fm = driver.newPatch(9);
  assert.ok(fm.instance('sound_lfo'));
  const msgs = driver.sendMessages(fm, 9);
  assert.ok(msgs.some((m) => m[8] === 0x31 && m[9] === 0x49));
  const { patch } = driver.fromSyx(driver.toSyx(fm), 9);
  assert.ok(patch.instance('sound_lfo'));
  assert.equal(patch.skipped.length, 0);
});

test('element and operator pages carry a column, and envelopes span 0..1', () => {
  const awm = driver.pages(driver.newPatch(7)).filter((p) => p.column);
  assert.equal(awm.length, 8);
  assert.deepEqual(awm.map((p) => p.column.on), [true, false, false, false, false, false, false, false]);
  const fm = driver.pages(driver.newPatch(9)).filter((p) => p.column);
  assert.deepEqual(fm.map((p) => p.column.label), ['Op 1', 'Op 2', 'Op 3', 'Op 4']);
  for (const id of ['element0', 'operator0']) {
    const env = driver.envelope(driver.newPatch(id === 'element0' ? 7 : 9), id);
    assert.ok(env.points.length >= 5);
    assert.ok(env.points.every(([x, y]) => x >= 0 && x <= 1 && y >= 0 && y <= 1));
    assert.equal(env.points.at(-1)[0], 1);
  }
  assert.equal(driver.envelope(driver.newPatch(7), 'common'), null);
});
