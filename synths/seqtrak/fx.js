// fx.js — effect presets for the SEQTRAK's two insertion effects of a sound.
//
// An effect preset is a plain JSON object, independent of any sound (see
// docs/fx-preset-format.md):
//   { format: 'seqtrak-fx-preset', version: 1, name, category, notes?, credit?,
//     effect: { name, msb, lsb },
//     params: [{ no, name, raw, display }] }
// `raw` is what is written to "Insertion A/B Parameter <no>"; `display` is the
// Data List's text for it, kept for people and for other platforms.

export const FX_FORMAT = 'seqtrak-fx-preset';
export const FX_LIBRARY_FORMAT = 'seqtrak-fx-presets';

/** The insertion slots of a sound. */
export const FX_SLOTS = [
  { id: 'a', label: 'Insertion A', block: 'sound_insertion_a', type: 'insertion_a_type', switchBit: 0 },
  { id: 'b', label: 'Insertion B', block: 'sound_insertion_b', type: 'insertion_b_type', switchBit: null }, // B is always on
];

const slotOf = (id) => {
  const s = FX_SLOTS.find((x) => x.id === id);
  if (!s) throw new Error(`No effect slot "${id}"`);
  return s;
};

/** An effect type's parameters with a formatter, or [] if the type is unknown. */
export function fxParams(spec, [msb, lsb]) {
  const list = spec.effectParamNames([msb, lsb]) || [];
  return list.map((p) => ({
    no: p.no,
    name: p.name,
    range: p.raw_range,
    format: (raw) => (p.values ? spec.format({ values: p.values, range: p.raw_range }, raw) : String(raw)),
  }));
}

export function fxType(spec, nameOrPair) {
  return spec.effectTypes.find((t) => (Array.isArray(nameOrPair)
    ? t.msb === nameOrPair[0] && t.lsb === nameOrPair[1]
    : t.name === nameOrPair)) || null;
}

/** Can this preset go into this slot? The SEQTRAK's insertion slots take "single" types. */
export function fxFits(spec, slotId, preset) {
  slotOf(slotId);
  const t = fxType(spec, [preset.effect.msb, preset.effect.lsb]);
  return Boolean(t && t.assignable && t.assignable.single);
}

/** Block param id that holds Parameter n of a slot (ids are not uniform in the spec). */
function paramId(spec, slot, no) {
  const p = spec.block(slot.block).params.find((x) => x.values && x.values.kind === 'effect_param' && x.values.param_no === no);
  return p ? p.id : null;
}

/** The effect in a slot of a patch, as a preset object (without name). */
export function readFx(spec, patch, slotId) {
  const slot = slotOf(slotId);
  if (!patch.instance(slot.block, {})) return null;
  const pair = patch.get(slot.block, {}, slot.type);
  const t = fxType(spec, pair);
  return {
    format: FX_FORMAT,
    version: 1,
    effect: { name: t ? t.name : `type ${pair.join(' ')}`, msb: pair[0], lsb: pair[1] },
    params: fxParams(spec, pair).map((p) => {
      const id = paramId(spec, slot, p.no);
      const raw = id ? patch.get(slot.block, {}, id) : 0;
      return { no: p.no, name: p.name, raw, display: p.format(raw) };
    }),
  };
}

/**
 * Put a preset into a slot of a patch. Returns the parameter changes that do the
 * same on the synth's track (type first, then each parameter; Insertion A is
 * switched on).
 */
export function applyFx(spec, patch, slotId, preset, device = 0) {
  const slot = slotOf(slotId);
  if (!fxFits(spec, slotId, preset)) throw new Error(`${preset.effect.name} does not fit ${slot.label}.`);
  const msgs = [];
  const set = (block, id, value) => {
    patch.set(block, {}, id, value);
    msgs.push(patch.parameterChangeFor(block, {}, id, patch.part, device));
  };
  set(slot.block, slot.type, [preset.effect.msb, preset.effect.lsb]);
  for (const p of preset.params) {
    const id = paramId(spec, slot, p.no);
    if (id) set(slot.block, id, p.raw);
  }
  if (slot.switchBit !== null && patch.instance('sound_general', {})) {
    const sw = patch.get('sound_general', {}, 'insertion_fx_switch');
    if (!(sw & (1 << slot.switchBit))) set('sound_general', 'insertion_fx_switch', sw | (1 << slot.switchBit));
  }
  return msgs;
}

/** Same effect and parameter values? (names and notes do not count) */
export function sameFx(a, b) {
  if (!a || !b) return false;
  if (a.effect.msb !== b.effect.msb || a.effect.lsb !== b.effect.lsb) return false;
  const raw = (x) => JSON.stringify([...x.params].sort((p, q) => p.no - q.no).map((p) => [p.no, p.raw]));
  return raw(a) === raw(b);
}

/** Checks a preset object read from a file; returns a list of problems (empty = fine). */
export function checkPreset(spec, preset) {
  const problems = [];
  if (!preset || preset.format !== FX_FORMAT) problems.push(`format is not "${FX_FORMAT}"`);
  if (!preset || !preset.name) problems.push('no name');
  if (!preset || !preset.effect || !fxType(spec, [preset.effect.msb, preset.effect.lsb])) problems.push('unknown effect type');
  else {
    const known = fxParams(spec, [preset.effect.msb, preset.effect.lsb]);
    for (const p of preset.params || []) {
      const k = known.find((x) => x.no === p.no);
      if (!k) problems.push(`parameter ${p.no} is not used by ${preset.effect.name}`);
      else if (k.range && (p.raw < k.range[0] || p.raw > k.range[1])) problems.push(`${k.name} = ${p.raw} is outside ${k.range.join('-')}`);
    }
  }
  return problems;
}
