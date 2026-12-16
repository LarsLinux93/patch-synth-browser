// driver.js — the SEQTRAK as one synth of patch-synth-browser.
//
// Everything SEQTRAK-specific is in this folder. The editor (src/) only talks
// to the object returned by createDriver(); see DRIVERS.md for that interface.
// Addresses, sizes, ranges, defaults and value names come from the SysEx spec
// in the seqtrak-editor repository (built from the official Yamaha Data List).

import { loadSpec, TRACK_NAMES, trackGroup } from './spec.js';
import { Patch, engineForPart } from './patch.js';
import { parameterChange, identityRequest, dumpRequest, splitSysex, parseMessage, hex } from './sysex.js';
import { isStringParam } from './codec.js';
import { experiments, SOUND_TYPES, nameTail, elementKey } from './experiments.js';
import { parseCart, convertVoice } from './dx7.js';
import { FX_SLOTS, FX_FORMAT, FX_LIBRARY_FORMAT, readFx, applyFx, fxFits, checkPreset, sameFx } from './fx.js';

/** The spec version this driver was written against (seqtrak-editor, spec/ folder). */
export const SPEC_BASE = 'https://raw.githubusercontent.com/LarsLinux93/seqtrak-editor/7e5b16f018295487b6067e657fd40c6d08f1cf03/spec/';

// Algorithm paths, read from the chart on Data List p.161 ("a>b" = a modulates b).
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * sound_name bytes after the name, seen on hardware (2026-12-16; reserved in the Data List):
 * 0x66 = group (0 drum, 1 synth, 2 DX), 0x67 = Sound List category - 1. The SEQTRAK files a
 * stored sound by these two and rewrites 0x65 (type: 1 drum, 2 synth, 3 drum kit, 4 DX) itself.
 */
export const CATEGORY_GROUPS = [{ value: 0, key: 'drum', label: 'Drum' }, { value: 1, key: 'synth', label: 'Synth' }, { value: 2, key: 'dx', label: 'DX' }];
const GROUP_FOR_TRACK = { drum: 0, synth: 1, dx: 2 };
const TYPE_FOR_GROUP = [1, 2, 4];

// Readings taken from other Yamaha synths' official documents. Shown next to the
// SEQTRAK value with their source; none is confirmed on a SEQTRAK yet (see the
// experiments). Keyed by "blockId.paramId".
const REFACE = 'reface DX';
const MODX = 'MODX';
const DX_LFO_WAVES = ['Sine', 'Triangle', 'Saw Up', 'Saw Down', 'Square', 'S&H 8', 'S&H'];
const XA_EXTRA = { 5: 'A.SW Off', 6: 'A.SW1 On', 7: 'A.SW2 On' };
const pegLevel = (v) => `${v - 64 > 0 ? '+' : ''}${v - 64} semitones`;
export const OTHER_SYNTH_HINTS = {
  'dx_common.lfo_wave': { format: (v) => (v >= 3 && DX_LFO_WAVES[v] ? DX_LFO_WAVES[v] : null) },
  'dx_common.peg_level_1': { format: pegLevel },
  'dx_common.peg_level_2': { format: pegLevel },
  'dx_common.peg_level_3': { format: pegLevel },
  'dx_common.peg_level_4': { format: pegLevel },
  'awm_element_osc.xa_control': { format: (v) => (XA_EXTRA[v] || null) },
  'awm_element_osc.pitch_key_follow_sensitivity': { format: (v) => `${(((v - 64) * 100) / 32).toFixed(0)} %` },
  'dx_operator.freq_coarse': { title: `Ratio mode spans 0.50-31.99, Fixed mode 1 Hz-9,772 Hz (${REFACE}). The step formula is not documented.` },
  'dx_operator.freq_fine': { title: `Ratio mode spans 0.50-31.99, Fixed mode 1 Hz-9,772 Hz (${REFACE}).` },
  'dx_operator.level_feedback_level': { title: `The reface DX shows level and type together: -127 (square) .. 0 (sine) .. +127 (saw) (${REFACE}).` },
  'dx_operator.keyboard_level_scaling_left_depth': { title: `Break point fixed at C3; 0 = no scaling (${REFACE}).` },
  'dx_operator.keyboard_level_scaling_right_depth': { title: `Break point fixed at C3; 0 = no scaling (${REFACE}).` },
  'dx_operator.eg_rate_1': { title: `Rate 0 = slow, 127 = fast. Rate/Level 1 attack, 2 decay, 3 sustain, 4 release (${REFACE}).` },
  'dx_operator.eg_level_4': { title: `Release level: if not 0, the sound holds at this level after key off (${REFACE}).` },
  'awm_element_filter.filter_cutoff_key_follow_sensitivity': { title: 'Centre key fixed at C3 (Synthesizer Parameter Manual, unconfirmed).' },
  'awm_element_filter.hpf_cutoff_key_follow_sensitivity': { title: 'Centre key fixed at C3 (Synthesizer Parameter Manual, unconfirmed).' },
};

const DX_ALGORITHMS = [
  '4>3>2>1', '3>2, 4>2, 2>1', '3>2>1, 4>1', '4>2>1, 4>3>1', '2>1, 3>1, 4>1', '1 alone; 4>3>2',
  '4>3, 3>1, 3>2', '2>1; 4>3', '4>1, 4>2, 4>3', '1 alone; 4>2, 4>3', '1, 2 alone; 4>3', '1 2 3 4 (all carriers)',
];

/**
 * @param {object} opts
 * @param {string} [opts.specBase]  URL of the spec folder (ends with /)
 * @param {(url: string) => Promise<any>} [opts.loadJson]  defaults to fetch
 * @param {object} [opts.layout]  layout.json; loaded next to this file if omitted
 */
export async function createDriver({ specBase = SPEC_BASE, loadJson, layout } = {}) {
  const getJson = loadJson || (async (url) => {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
    return r.json();
  });
  const spec = await loadSpec((path) => getJson(specBase + path));
  applyHardwareOverrides(spec);
  if (!layout) layout = await getJson(new URL('./layout.json', import.meta.url).href);
  const driver = new SeqtrakDriver(spec, layout);
  try {
    driver.fx.presets = (await getJson(new URL('./fx-presets.json', import.meta.url).href)).presets;
  } catch {
    driver.fx.presets = []; // the editor still works without the starter presets
  }
  return driver;
}

/**
 * Corrections from tests on a real SEQTRAK that the pinned spec does not have yet.
 * Each one is a no-op once the spec contains it.
 */
export function applyHardwareOverrides(spec) {
  // The DX track has an LFO block too: a part 9 dump contains 31 49 00, and a user
  // slot holding an FM sound returns sound_lfo (2026-12-16). The Data List lists it
  // for parts 0-8 and 10 only.
  const lfo = spec.block('sound_lfo');
  if (lfo.index.p && !lfo.index.p.values.includes(9)) lfo.index.p.values = [...lfo.index.p.values, 9].sort((a, b) => a - b);
  const fm = spec.raw.soundPatch.engines.fm.blocks;
  if (!fm.includes('sound_lfo')) fm.splice(fm.indexOf('sound_insertion_b') + 1, 0, 'sound_lfo');
}

class SeqtrakDriver {
  constructor(spec, layout) {
    this.spec = spec;
    this.layout = layout;
    this.id = 'seqtrak';
    this.name = 'Yamaha SEQTRAK';
    this.portHint = /seqtrak/i;
    // Parts 0-9. The SAMPLER (part 10) is out of scope for now.
    this.targets = TRACK_NAMES.slice(0, 10).map((n, i) => ({ value: i, label: `${i + 1} ${n} (${i === 9 ? 'FM' : 'AWM2'})` }));
    this.defaultTarget = 7;
    this.settings = {
      device: { label: 'Device no.', type: 'number', min: 0, max: 15, value: 0, title: 'Low nibble of the SysEx status byte (spec GAPS #1). Try 0 first.' },
      checksum: {
        label: 'Checksum', type: 'select', value: 'modelAddressData',
        options: [
          { value: 'modelAddressData', label: 'model + address + data (what the SEQTRAK uses)' },
          { value: 'withModel', label: 'count + model + address + data' },
          { value: 'withoutModel', label: 'count + address + data' },
        ],
        title: 'Which bytes the bulk checksum covers. A SEQTRAK dump showed model + address + data; the other two are the earlier readings of the Data List, kept for comparison.',
      },
      includeFormatVersion: {
        label: 'Send Format Version block', type: 'checkbox', value: true,
        title: 'A bulk set is documented as header, Format Version, blocks, footer. Its 4 data bytes are undocumented, so the bytes from the last read are reused; nothing is sent until something has been read.',
      },
      userArpeggiator: {
        label: 'Arpeggiator in user store', type: 'select', value: 'include',
        options: [
          { value: 'include', label: 'include if the sound has one' },
          { value: 'omit', label: 'leave out' },
        ],
        title: 'On hardware, a user slot holding a drum sound had no arpeggiator block, and one holding a synth sound had one (at part 0). So it is sent when the sound has it.',
      },
      newSoundFirstBank: {
        label: 'New sounds go to User', type: 'number', min: 1, max: 16, value: 2,
        title: '"Save as new" stores into the first free slot from this user bank on (User 1 holds the factory FM sounds).',
      },
      newSoundLastBank: {
        label: 'to User', type: 'number', min: 1, max: 16, value: 16,
        title: 'Last user bank that "Save as new" may use.',
      },
      otherSynthHints: {
        label: 'Value names from other Yamaha synths', type: 'checkbox', value: true,
        title: 'Value names and units from the reface DX and MODX documents, tested on the SEQTRAK (Experiments T1-T8).',
      },
    };
    // Effect presets (see fx.js and docs/fx-preset-format.md): independent of any sound.
    const d = this;
    this.fx = {
      slots: FX_SLOTS.map(({ id, label }) => ({ id, label })),
      presets: [],
      presetFormat: FX_FORMAT,
      libraryFormat: FX_LIBRARY_FORMAT,
      read: (patch, slot) => readFx(spec, patch, slot),
      apply: (patch, slot, preset) => applyFx(spec, patch, slot, preset, d.device),
      fits: (slot, preset) => fxFits(spec, slot, preset),
      check: (preset) => checkPreset(spec, preset),
      same: sameFx,
    };
    this.store = {
      banks: Array.from({ length: 16 }, (_, i) => ({ value: i + 1, label: `User ${i + 1}` })),
      slots: 128,
    };
  }

  get device() {
    return Number(this.settings.device.value) & 0x0f;
  }

  sendOptions() {
    return { device: this.device, checksumMode: this.settings.checksum.value, includeFormatVersion: this.settings.includeFormatVersion.value };
  }

  // ---------- patches ----------

  newPatch(target) {
    const p = Patch.init(this.spec, engineForPart(target), target);
    // Without group/category bytes, a stored sound is filed as drum/Kick (hardware, 12-16).
    // New sounds get their track's group and its first category (Kick or Bass).
    this.setCategory(p, GROUP_FOR_TRACK[trackGroup(target)] ?? 0, 0);
    return p;
  }

  describe(patch) {
    const tail = nameTail(patch);
    const type = this.soundType(patch);
    const { group, category } = this.category(patch);
    return `${patch.engine === 'fm' ? 'FM (4-op)' : 'AWM2'} sound, track ${TRACK_NAMES[patch.part]}, type ${SOUND_TYPES[type] ?? type}, ` +
      `filed as ${this.categoryLabel(group, category)}` + (tail ? ` · name tail bytes ${hex(tail)}` : '');
  }

  /** sound_name byte 0x65: documented as reserved; the SEQTRAK uses it as the sound type. */
  soundType(patch) {
    const b = patch.blocks.get('sound_name');
    return b ? b.data[0x65] : 0;
  }

  setSoundType(patch, type) {
    const b = patch.blocks.get('sound_name');
    if (b) b.data[0x65] = type & 0x7f;
  }

  /** {group, category}: sound_name bytes 0x66 and 0x67 (category counted from 0). */
  category(patch) {
    const b = patch.blocks.get('sound_name');
    return b ? { group: b.data[0x66], category: b.data[0x67] } : { group: 0, category: 0 };
  }

  setCategory(patch, group, category) {
    const b = patch.blocks.get('sound_name');
    if (!b) return;
    b.data[0x66] = group & 0x7f;
    b.data[0x67] = category & 0x7f;
    // The SEQTRAK rewrites the type from the group; keep ours consistent with it.
    if (TYPE_FOR_GROUP[group] && b.data[0x65] !== 3) b.data[0x65] = TYPE_FOR_GROUP[group];
  }

  categoryNames(group) {
    const g = CATEGORY_GROUPS.find((x) => x.value === group);
    return g ? this.spec.raw.sounds.categories[g.key].map((c) => c.name) : [];
  }

  categoryLabel(group, category) {
    const g = CATEGORY_GROUPS.find((x) => x.value === group);
    const name = this.categoryNames(group)[category];
    return g && name ? `${g.label} / ${name}` : `group ${group}, category ${category + 1}`;
  }

  /** Shown next to the Store button. */
  storeHint(patch) {
    const { group, category } = this.category(patch);
    return `Filed on the SEQTRAK as ${this.categoryLabel(group, category)} (set it with Group and Category above).`;
  }

  /** Extra fields for the Patch panel (see DRIVERS.md). Changing one may change the others' options. */
  patchFields(patch) {
    const note = 'Sent with "Send" and "Store". The SEQTRAK files a stored sound by these bytes (seen on hardware; reserved in the Data List). Without them it was filed as a Kick.';
    return [
      {
        label: 'Group',
        title: `sound_name byte 0x66: 0 drum, 1 synth, 2 DX. ${note}`,
        options: CATEGORY_GROUPS.map((g) => ({ value: g.value, label: g.label })),
        get: () => this.category(patch).group,
        set: (v) => this.setCategory(patch, Number(v), 0),
      },
      {
        label: 'Category',
        title: `sound_name byte 0x67: Sound List category - 1. ${note}`,
        options: this.categoryNames(this.category(patch).group).map((name, i) => ({ value: i, label: `${i + 1} ${name}` })),
        get: () => this.category(patch).category,
        set: (v) => this.setCategory(patch, this.category(patch).group, Number(v)),
      },
    ];
  }

  /** Hardware tests for readings from other Yamaha synths and for patch management. */
  get experiments() {
    return experiments(this);
  }

  getName(patch) {
    return patch.name;
  }

  /** Set the name; returns the live-edit message. */
  setName(patch, name) {
    patch.set('sound_name', {}, 'sound_name', name);
    return [patch.parameterChangeFor('sound_name', {}, 'sound_name', patch.part, this.device)];
  }

  /** Read the sound of a track from its edit buffer. io = {send, collect}. */
  async readPatch(io, target) {
    const isFooter = (b) => b[6] === 0x12 && b[7] === 0x02 && b[8] === target;
    const wait = io.collect(isFooter);
    io.send(dumpRequest([0x11, 0x02, target], this.device));
    const bulks = (await wait).map(parseMessage).filter((m) => m.type === 'bulk');
    if (!bulks.length) throw new Error('No reply. Check the device number, the MIDI ports and the log.');
    const patch = Patch.fromBulks(this.spec, bulks, target);
    if (patch.formatVersion) this.lastFormatVersion = patch.formatVersion;
    return { patch, notes: this.receiveNotes(patch, bulks) };
  }

  receiveNotes(patch, bulks) {
    const notes = [];
    const ck = Object.keys(bulks[0].checksumOk).map((m) => `${m} ${bulks.filter((b) => b.checksumOk[m]).length}/${bulks.length}`);
    notes.push(`Received ${bulks.length} bulk messages. Valid checksums: ${ck.join(', ')}.`);
    const bad = bulks.filter((b) => !b.countMatches).length;
    if (bad) notes.push(`${bad} messages have a byte count that does not match their length.`);
    const missing = patch.missingBlocks();
    if (missing.length) notes.push(`Missing blocks: ${missing.join(', ')}.`);
    if (patch.skipped.length) notes.push(`Not used: ${patch.skipped.map((s) => (Array.isArray(s) ? hex(s) : `${s.addr} (${s.reason})`)).join('; ')}.`);
    notes.push(patch.formatVersion ? `Format Version data: ${hex(patch.formatVersion)}.` : 'No Format Version block was received.');
    return notes;
  }

  /** Remember the Format Version bytes of the last read, to send with patches that have none. */
  noteFormatVersion(patch) {
    if (patch.formatVersion) this.lastFormatVersion = patch.formatVersion;
    else if (this.lastFormatVersion) patch.formatVersion = this.lastFormatVersion;
  }

  /** Messages that load the patch into a track's edit buffer. */
  sendMessages(patch, target = patch.part) {
    this.noteFormatVersion(patch);
    return patch.toBulks({ kind: 'editBuffer', part: target }, this.sendOptions());
  }

  /** Messages that store the patch to User bank (1-16), slot (1-128). Overwrites the slot. */
  storeMessages(patch, bank, slot) {
    this.noteFormatVersion(patch);
    const msgs = patch.toBulks({ kind: 'user', bank, program: slot - 1 }, this.sendOptions());
    if (this.settings.userArpeggiator.value === 'omit') return msgs.filter((m) => !(m[8] === 0x31 && m[9] === 0x50));
    return msgs;
  }

  /**
   * Store and wait for the SEQTRAK's reply: after a bulk set it sends a bulk at 01 20 00
   * whose first data byte is 00 when all went well (seen on hardware, not documented).
   * Resolves with {ok: true | false | null, note}; null = no reply came.
   */
  async storeWithReceipt(io, patch, bank, slot, { idleMs = 1500 } = {}) {
    const isReceipt = (b) => b[0] === 0xf0 && b[2] >> 4 === 0 && b[8] === 0x01 && b[9] === 0x20 && b[10] === 0x00;
    const reply = io.collect(isReceipt, { idleMs, maxMs: idleMs * 4 });
    await io.sendAll(this.storeMessages(patch, bank, slot));
    const got = (await reply).find(isReceipt);
    if (!got) return { ok: null, note: 'no receipt came back' };
    const status = got[11];
    return status === 0 ? { ok: true, note: 'receipt OK' } : { ok: false, note: `receipt status ${hex([status])}` };
  }

  /**
   * A bank file that is not a SEQTRAK sound, converted to SEQTRAK sounds, or null.
   * Today: a DX7 32-voice cartridge, converted for the DX track (target 9).
   * Returns {title, notes, items: [{name, info, category, patch}]}.
   */
  importBank(bytes) {
    let cart;
    try { cart = parseCart(bytes); } catch { return null; }
    const names = this.spec.raw.sounds.categories.dx || [];
    const items = cart.voices.map((v, i) => {
      const { patch, choice, category } = convertVoice(this, v, 9);
      const dropped = choice.dropped.map((o) => `OP${o}`).join(', ');
      return {
        index: i + 1,
        name: this.getName(patch),
        category: names[category]?.name || String(category + 1),
        info: `DX7 algorithm ${v.alg} -> SEQTRAK ${choice.alg}; SEQTRAK OP1-4 = DX7 OP${choice.map.join('/')}; dropped ${dropped}`,
        patch,
      };
    });
    const notes = [
      'DX7 32-voice cartridge, converted for the DX track (6 operators -> 4, 32 algorithms -> 12): an approximation.',
      'The per-operator break point is lost (the SEQTRAK uses C3); detune and feedback amounts are rough.',
      'Categories are guessed from the voice names; change them after opening a voice if you like.',
    ];
    if (!cart.checksumOk) notes.unshift('Warning: the cartridge checksum is wrong; the file may be damaged.');
    return { title: 'DX7 cartridge', notes, items };
  }

  storedNote(patch, bank, slot) {
    return `It should be selectable as Bank MSB 63, LSB ${31 + bank}, program ${slot - 1}.`;
  }

  toSyx(patch) {
    return new Uint8Array(this.sendMessages(patch).flat());
  }

  fromSyx(bytes, fallbackTarget) {
    const bulks = splitSysex(bytes).map(parseMessage).filter((m) => m.type === 'bulk');
    const header = bulks.find((m) => m.addr[0] === 0x11);
    if (!header) throw new Error('No SEQTRAK sound header (11 mm nn) in this file.');
    const part = header.addr[1] === 0x02 ? header.addr[2] : fallbackTarget;
    const patch = Patch.fromBulks(this.spec, bulks, part);
    return { patch, notes: this.receiveNotes(patch, bulks) };
  }

  /** An independent copy of a patch (via its own bulk messages). */
  clone(patch) {
    const copy = Patch.fromBulks(this.spec, patch.toBulks({ kind: 'editBuffer', part: patch.part }, { includeFormatVersion: true }).map(parseMessage), patch.part);
    copy.formatVersion = patch.formatVersion;
    return copy;
  }

  // ---------- browser ----------

  /** Banks the browser can list for a target track. */
  browseBanks(target) {
    const group = trackGroup(target);
    const preset = { drum: 'drum', synth: 'synth', dx: 'dx' }[group];
    return [
      { value: `preset:${preset}`, label: `Preset ${preset} sounds (from the Sound List)` },
      ...this.store.banks.map((b) => ({ value: `user:${b.value}`, label: `${b.label} (read from the SEQTRAK)` })),
    ];
  }

  /**
   * List a bank. Presets come from the spec's Sound List at once. User banks are read
   * slot by slot with a dump request (11 mm nn); onItem(item) is called as each one arrives.
   * item = {slot, name, empty?, notes?, bulks?}. Stop early with signal.aborted.
   */
  async listBank(io, bankValue, { onItem = () => {}, signal = {}, from = 1, to = 128 } = {}) {
    const [kind, arg] = bankValue.split(':');
    if (kind === 'preset') {
      for (const s of this.spec.raw.sounds.sounds[arg]) {
        onItem({ slot: s.no, name: s.name, category: s.category, engine: arg === 'dx' ? 'fm' : 'awm2' });
      }
      return;
    }
    const bank = Number(arg);
    const seen = []; // slots of this listing that hold a real sound, newest last
    for (let slot = from; slot <= to && !signal.aborted; slot++) {
      const item = await this.checkedUserSlot(io, bank, slot, seen);
      if (!item.empty) seen.push(item);
      onItem(item);
    }
  }

  /**
   * Find the first free user slot for a new sound, in banks newSoundFirstBank..newSoundLastBank.
   * `known(bank, slot)` returns what the page remembers ('used', 'empty' or undefined); slots
   * remembered as used are skipped, every other slot is read and checked. Empty-slot detection
   * needs two different stored sounds to compare with, read first from `refs` (default: the
   * first two slots of User 1, which hold factory sounds). Calls onRead(item, bank) for each read.
   * Resolves with {bank, slot} or null.
   */
  async findFreeSlot(io, { known = () => undefined, onRead = () => {}, refs = [[1, 1], [1, 2]], signal = {}, idleMs = 400 } = {}) {
    const ref = [];
    for (const [b, sl] of refs) {
      const item = await this.readUserSlot(io, b, sl, idleMs);
      if (!item.empty && !ref.some((r) => r.signature === item.signature)) ref.push({ ...item, bank: b });
    }
    const first = Math.max(1, Number(this.settings.newSoundFirstBank.value) || 1);
    const last = Math.min(this.store.banks.length, Number(this.settings.newSoundLastBank.value) || this.store.banks.length);
    for (let bank = first; bank <= last; bank++) {
      const seen = [];
      for (let slot = 1; slot <= this.store.slots && !signal.aborted; slot++) {
        if (known(bank, slot) === 'used') continue;
        // Compare with sounds of this bank first, then with the reference slots (other bank).
        const item = await this.checkedUserSlot(io, bank, slot, [...ref.map((r) => ({ ...r, slot: -1 })), ...seen], idleMs, ref);
        onRead(item, bank);
        if (item.empty) return { bank, slot };
        if (!item.uncertain) seen.push(item);
      }
    }
    return null;
  }

  /**
   * Read a user slot and decide whether it is empty. The SEQTRAK answers a dump request for
   * an empty slot with the blocks of the user slot it read last, under the requested slot's
   * header (hardware, 2026-12-16). So a reply that repeats the previous read is suspect: read
   * a different known sound, then the slot again. If it now repeats that sound, it is empty.
   * @param {object[]} known  earlier items of real sounds in this bank (for the re-check)
   */
  async checkedUserSlot(io, bank, slot, known = [], idleMs = 400, refs = []) {
    const before = this.lastSlotRead;
    const item = await this.readUserSlot(io, bank, slot, idleMs);
    // Reading the same slot twice in a row gives the same blocks for a good reason.
    if (item.empty || !before || before.key === `${bank}:${slot}` || item.signature !== before.signature) return item;
    const ref = [...known].reverse().find((k) => k.signature !== item.signature && k.slot !== slot);
    if (!ref) {
      item.uncertain = true;
      item.notes = [...item.notes, 'Same blocks as the previous read, and no different sound to re-check with: this slot may be empty.'];
      return item;
    }
    // A reference from another bank (findFreeSlot) carries slot -1 and its own bank.
    const refBank = ref.slot === -1 ? ref.bank : bank;
    const refSlot = ref.slot === -1 ? refs.find((r) => r.signature === ref.signature).slot : ref.slot;
    const where = refBank === bank ? `slot ${refSlot}` : `User ${refBank} slot ${refSlot}`;
    await this.readUserSlot(io, refBank, refSlot, idleMs);
    const again = await this.readUserSlot(io, bank, slot, idleMs);
    if (again.signature === ref.signature) {
      return { slot, name: '', empty: true, echo: true, bulks: again.bulks, notes: [`Empty: the reply repeated the slot read before it (re-checked with ${where}).`] };
    }
    again.notes = [...again.notes, `Same sound as the slot before it, confirmed by a re-check with ${where}.`];
    return again;
  }

  /** Dump one user slot. Resolves with {slot, name, empty, bulks, notes}. */
  async readUserSlot(io, bank, slot, idleMs = 400) {
    const mm = 0x02 + bank;
    const nn = slot - 1;
    const isFooter = (b) => b[6] === 0x12 && b[7] === mm && b[8] === nn;
    const wait = io.collect(isFooter, { idleMs, maxMs: 5000 });
    io.send(dumpRequest([0x11, mm, nn], this.device));
    const bulks = (await wait).map(parseMessage).filter((m) => m.type === 'bulk');
    const blocks = bulks.filter((m) => m.addr[0] !== 0x11 && m.addr[0] !== 0x12);
    if (!blocks.length) return { slot, name: '', empty: true, bulks, notes: ['No blocks came back.'] };
    const patch = Patch.fromBulks(this.spec, bulks, 0);
    if (patch.formatVersion) this.lastFormatVersion = patch.formatVersion;
    const { group, category } = this.category(patch);
    // The blocks without header and footer: equal signatures = the same stored data.
    const signature = blocks.map((m) => hex([...m.addr, ...m.data])).join('|');
    this.lastSlotRead = { key: `${bank}:${slot}`, signature };
    return {
      slot, name: patch.name.trim(), engine: patch.engine, empty: false, bulks, signature, notes: this.receiveNotes(patch, bulks),
      category: this.categoryNames(group)[category] || `category ${category + 1}`,
      group: (CATEGORY_GROUPS.find((g) => g.value === group) || {}).label,
    };
  }

  /**
   * The SEQTRAK's sound categories for a track (Data List p.2), for the browser's category filter.
   * User sounds carry theirs in sound_name bytes 0x66-0x67 (seen on hardware).
   */
  browseCategories(target) {
    const group = trackGroup(target);
    return group === 'sampler' ? [] : this.spec.raw.sounds.categories[group].map((c) => c.name);
  }

  /** Open a listed user sound in the editor, for a target track (FM sounds go to the DX track). */
  patchFromItem(item, target) {
    const isFm = item.engine === 'fm';
    const part = isFm ? 9 : target === 9 ? 7 : target;
    return Patch.fromBulks(this.spec, item.bulks, part);
  }

  /**
   * MIDI messages that select a listed sound on the target track: Bank Select MSB 63,
   * LSB (preset 0-31 / user 32-47), Program Change, on the track's channel (flows.md 7).
   * Presets use the spec's inferred Sound List mapping (midi.json sound_number_to_bank).
   */
  selectMessages(target, bankValue, item) {
    const [kind, arg] = bankValue.split(':');
    const track = this.spec.raw.midi.tracks.find((t) => t.part === target);
    const ch = track.channel - 1;
    let lsb;
    let program;
    if (kind === 'preset') {
      lsb = Math.floor((item.slot - 1) / 128);
      program = (item.slot - 1) % 128;
    } else {
      lsb = 31 + Number(arg);
      program = item.slot - 1;
    }
    return [[0xb0 | ch, 0x00, 63], [0xb0 | ch, 0x20, lsb], [0xc0 | ch, program]];
  }

  // ---------- load/save checks ----------

  /**
   * One-click checks for the load and save routines. Each run(io, ctx) resolves with
   * {ok, lines}. ctx = {target, bank, slot, patch, confirm(text)}.
   */
  get checks() {
    return [
      {
        id: 'roundtrip',
        label: '1. Round trip',
        title: 'Read the track, change its volume by one step, send it, read it again, then put the original back. Proves that the SEQTRAK accepts a whole-sound bulk set.',
        run: async (io, ctx) => {
          const a = await this.readPatch(io, ctx.target);
          const changed = this.clone(a.patch);
          const vol = changed.get('sound_general', {}, 'volume');
          changed.set('sound_general', {}, 'volume', vol >= 127 ? vol - 1 : vol + 1);
          await io.sendAll(this.sendMessages(changed, ctx.target));
          await wait(300);
          const b = await this.readPatch(io, ctx.target);
          await io.sendAll(this.sendMessages(a.patch, ctx.target)); // restore
          const r = this.compareReport(`Track ${TRACK_NAMES[ctx.target]}: read, volume ${vol} -> ${changed.get('sound_general', {}, 'volume')}, sent, read again (original sent back afterwards).`, changed, b.patch, [...a.notes, ...b.notes]);
          if (b.patch.get('sound_general', {}, 'volume') === vol) r.lines.splice(1, 0, 'The volume did not change: the SEQTRAK ignored the bulk set.');
          return r;
        },
      },
      {
        id: 'init',
        label: '2. Init to track',
        title: 'Send a new init patch to the track and read it back.',
        run: async (io, ctx) => {
          const sent = this.newPatch(ctx.target);
          await io.sendAll(this.sendMessages(sent, ctx.target));
          await wait(300);
          const got = await this.readPatch(io, ctx.target);
          return this.compareReport(`Init ${sent.engine === 'fm' ? 'FM' : 'AWM2'} patch sent to ${TRACK_NAMES[ctx.target]}, then read back.`, sent, got.patch, got.notes);
        },
      },
      {
        id: 'readslot',
        label: '3. Read user slot',
        title: 'Dump the user bank and slot chosen under "Store to".',
        run: async (io, ctx) => {
          const item = await this.readUserSlot(io, ctx.bank, ctx.slot, 1500);
          const lines = [`User ${ctx.bank} slot ${ctx.slot}: ${item.empty ? 'no blocks returned' : `"${item.name}", ${item.engine}`}.`, ...item.notes];
          lines.push(`Messages received: ${item.bulks.length}. Addresses: ${item.bulks.map((m) => hex(m.addr)).join(', ') || 'none'}.`);
          return { ok: null, lines }; // information only: an empty slot is a valid answer
        },
      },
      {
        id: 'store',
        label: '4. Store and verify',
        title: 'Store the patch in the editor to the chosen user slot (overwrites it), then dump the slot and compare.',
        needsPatch: true,
        run: async (io, ctx) => {
          if (!ctx.confirm(`Overwrite User ${ctx.bank} slot ${ctx.slot} with "${ctx.patch.name.trim()}" for this check?`)) {
            return { ok: false, lines: ['Cancelled.'] };
          }
          // Store a copy with a marker name, so the dump proves the store happened.
          const marked = this.clone(ctx.patch);
          const stamp = `CHK ${new Date().toTimeString().slice(0, 8)}`;
          marked.set('sound_name', {}, 'sound_name', stamp);
          await io.sendAll(this.storeMessages(marked, ctx.bank, ctx.slot));
          await wait(500);
          const item = await this.readUserSlot(io, ctx.bank, ctx.slot, 1500);
          if (item.empty) return { ok: false, lines: [`Stored "${stamp}" to User ${ctx.bank} slot ${ctx.slot}, but the slot dump returned no blocks.`, ...item.notes] };
          const got = Patch.fromBulks(this.spec, item.bulks, ctx.patch.part);
          if (this.settings.userArpeggiator.value === 'omit') marked.blocks.delete('sound_arpeggiator');
          const r = this.compareReport(`Stored "${ctx.patch.name.trim()}" (${ctx.patch.engine}) as "${stamp}" to User ${ctx.bank} slot ${ctx.slot}, then dumped the slot.`, marked, got, item.notes);
          if (got.name !== stamp) r.lines.splice(1, 0, `The slot's name is "${got.name}", not "${stamp}": the store did not arrive.`);
          return r;
        },
      },
    ];
  }

  /** Compare two patches block by block; differences are listed by parameter name. */
  compareReport(title, sent, got, notes = []) {
    const lines = [title, ...notes];
    const diffs = [];
    const reserved = [];
    for (const [key, a] of sent.blocks) {
      const b = got.blocks.get(key);
      if (!b) { diffs.push(`${key}: missing in the second read`); continue; }
      const block = this.spec.block(a.blockId);
      const covered = new Set();
      for (const param of block.params) {
        for (let i = 0; i < param.size; i++) covered.add(param.offset + i);
        const va = JSON.stringify(sent.get(a.blockId, a.vars, param.id));
        const vb = JSON.stringify(got.get(b.blockId, b.vars, param.id));
        if (va !== vb) diffs.push(`${key} ${param.id}: sent ${va}, got ${vb}`);
      }
      for (let i = 0; i < a.data.length; i++) {
        if (!covered.has(i) && a.data[i] !== b.data[i]) reserved.push(`${key} reserved byte 0x${i.toString(16)}: sent ${a.data[i]}, got ${b.data[i]}`);
      }
    }
    for (const key of got.blocks.keys()) {
      if (sent.blocks.has(key)) continue;
      // The SEQTRAK adds an arpeggiator block to a synth-type user slot on its own.
      if (key === 'sound_arpeggiator') reserved.push(`${key}: only in the second read (added by the SEQTRAK)`);
      else diffs.push(`${key}: only in the second read`);
    }
    if (!diffs.length) lines.push(reserved.length ? 'All documented parameters match.' : 'All blocks match byte for byte.');
    else {
      lines.push(`${diffs.length} parameter differences:`);
      lines.push(...diffs.slice(0, 200));
      if (diffs.length > 200) lines.push(`… and ${diffs.length - 200} more.`);
    }
    // Reserved (undocumented) bytes: the SEQTRAK keeps its own values there, so they do not fail a check.
    if (reserved.length) lines.push(`Information only, ${reserved.length} differences in reserved bytes or blocks the SEQTRAK manages itself:`, ...reserved.slice(0, 100));
    return { ok: diffs.length === 0, lines };
  }

  // ---------- extra buttons ----------

  get utilities() {
    return [
      { label: 'Identity request', title: 'Universal identity request; the reply shows in the log.', run: (io) => io.send(identityRequest()) },
      {
        label: 'Turn on SysEx transmit (USB)',
        title: 'Writes System 00 00 10 = On. Off by default; needed for the SEQTRAK to send its knob moves as SysEx.',
        run: (io) => io.send(parameterChange([0x00, 0x00, 0x10], [0x01], this.device)),
      },
    ];
  }

  /** Text for the log about a message nobody asked for (e.g. a knob turned on the device). */
  describeIncoming(bytes) {
    const msg = parseMessage(bytes);
    if (msg.type === 'identity') return msg.isSeqtrak ? `Identity: SEQTRAK, version ${msg.version.toFixed(1)}` : 'Identity reply from another device';
    if (msg.type === 'parameter') {
      const hit = this.spec.identifyAddress([msg.addr[0], msg.addr[1], 0]);
      if (hit) {
        const param = hit.block.params.find((x) => x.offset === msg.addr[2]);
        return `SEQTRAK changed ${hit.block.title}${Object.keys(hit.vars).length ? ' ' + JSON.stringify(hit.vars) : ''}: ${param ? param.name : 'offset ' + msg.addr[2]} = ${hex(msg.data)}`;
      }
    }
    return null;
  }

  // ---------- front panel ----------

  /**
   * Pages for this patch: [{id, title, note?, sections:[{title, groups:[{title, controls}]}]}].
   * Every parameter of every block in the patch is on exactly one control.
   */
  pages(patch) {
    const out = [];
    for (const page of this.layout.pages) {
      if (!page.engines.includes(patch.engine)) continue;
      const count = page.repeat ? page.repeat.count : 1;
      for (let i = 0; i < count; i++) {
        const vars = page.repeat ? { [page.repeat.var]: i } : {};
        const sections = page.sections
          .filter((s) => patch.instance(s.block, vars))
          .map((s) => this.section(patch, s, vars));
        if (!sections.length) continue;
        let title = page.title.replace('{n}', i + 1);
        if (page.id === 'element' && !patch.get('awm_element_osc', vars, 'element_assign')) title += ' (off)';
        else if (page.id === 'element' && patch.instance('awm_element_osc', vars)) {
          // A drum kit puts one element on each Synth key (C3-F#3).
          const key = elementKey(patch, vars.e);
          if (key) title += ` · ${key}`;
        }
        if (page.id === 'operator' && !patch.get('dx_operator', vars, 'on_off')) title += ' (off)';
        // Repeated pages (elements, operators) can be shown side by side as columns.
        const column = page.repeat ? { group: page.id, index: i, label: `${page.id === 'element' ? 'El' : 'Op'} ${i + 1}`, on: page.id === 'element' ? Boolean(patch.get('awm_element_osc', vars, 'element_assign')) : Boolean(patch.get('dx_operator', vars, 'on_off')) } : null;
        out.push({ id: `${page.id}${page.repeat ? i : ''}`, title, sections, column });
      }
    }
    return out;
  }

  /**
   * The amplitude envelope of an element or operator page, for a small drawing:
   * points [[x, y], ...] with x (time) and y (level) in 0..1, and the index of the
   * sustain point. Times and rates are drawn on a plain scale (the real curves are
   * not documented).
   */
  envelope(patch, pageId) {
    const m = /^(element|operator)(\d+)$/.exec(pageId);
    if (!m) return null;
    const i = Number(m[2]);
    const seg = (t) => 0.05 + (t / 127) * 0.95;
    if (m[1] === 'operator') {
      const g = (k) => patch.get('dx_operator', { o: i }, k);
      const r = [1, 2, 3, 4].map((n) => g(`eg_rate_${n}`));
      const l = [1, 2, 3, 4].map((n) => g(`eg_level_${n}`) / 127);
      const speed = (rate) => seg(127 - rate);
      const pts = [[0, l[3]]];
      let x = 0;
      for (let n = 0; n < 3; n++) { x += speed(r[n]); pts.push([x, l[n]]); }
      x += 0.6; pts.push([x, l[2]]);
      x += speed(r[3]); pts.push([x, l[3]]);
      return { points: pts.map(([px, py]) => [px / x, py]), sustain: 3 };
    }
    if (!patch.instance('awm_element_osc', { e: i })) return null;
    const g = (k) => patch.get('awm_element_osc', { e: i }, k);
    const pts = [[0, g('aeg_init_level') / 127]];
    let x = 0;
    x += seg(g('aeg_attack_time')); pts.push([x, g('aeg_attack_level') / 127]);
    x += seg(g('aeg_decay_1_time')); pts.push([x, g('aeg_decay_1_level') / 127]);
    x += seg(g('aeg_decay_2_time')); pts.push([x, g('aeg_decay_2_level') / 127]);
    x += 0.6; pts.push([x, g('aeg_decay_2_level') / 127]);
    x += seg(g('aeg_release_time')); pts.push([x, 0]);
    return { points: pts.map(([px, py]) => [px / x, py]), sustain: 4 };
  }

  section(patch, s, vars) {
    const block = this.spec.block(s.block);
    const typeParam = block.params.find((x) => x.values.kind === 'effect_type');
    const fx = typeParam ? this.spec.effectParamNames(patch.get(s.block, vars, typeParam.id)) : null;
    const placed = new Set(s.groups.flatMap((g) => g.params));
    const groups = s.groups.map((g) => ({ title: g.title, params: g.params }));
    const rest = block.params.filter((x) => !placed.has(x.id) && !isStringParam(x)).map((x) => x.id);
    if (rest.length) groups.push({ title: 'Other', params: rest });
    const addr = this.spec.blockAddress(s.block, block.address.mid.vars.some((v) => v.name === 'p') ? { ...vars, p: patch.part } : vars);
    return {
      title: block.title,
      info: `${hex(addr)} · ${block.size} bytes · Data List p.${block.pages.join(', ')}`,
      groups: groups.map((g) => ({
        title: g.title,
        controls: g.params
          .map((id) => block.params.find((x) => x.id === id))
          // Effect parameters the current effect type does not use are left out.
          .filter((param) => !fx || param.values.kind !== 'effect_param' || fx.some((x) => x.no === param.values.param_no))
          .map((param) => this.control(patch, s.block, vars, param, fx)),
      })).filter((g) => g.controls.length),
    };
  }

  control(patch, blockId, vars, param, fx) {
    const v = param.values || {};
    const group = trackGroup(patch.part);
    const fxEntry = v.kind === 'effect_param' && fx ? fx.find((x) => x.no === v.param_no) : null;
    let label = param.name;
    const hint = this.settings.otherSynthHints.value ? OTHER_SYNTH_HINTS[`${blockId}.${param.id}`] : null;
    if (fxEntry) label = fxEntry.name && fxEntry.name !== '---' ? fxEntry.name : `P${v.param_no} (unused)`;
    const c = {
      key: `${blockId}|${JSON.stringify(vars)}|${param.id}`,
      label,
      available: this.spec.isAvailable(param, group),
      title: [
        `${param.name} · ${param.id} · offset 0x${param.offset.toString(16).toUpperCase()} · ${param.encoding}`,
        `default ${Array.isArray(param.default) ? param.default.join(' ') : param.default}${param.range ? ` · range ${param.range.join('-')}` : ''}`,
        param.notes, v.note, hint && hint.title, this.spec.isAvailable(param, group) ? null : 'Not used on this track type (Data List).',
      ].filter(Boolean).join('\n'),
      get: () => patch.get(blockId, vars, param.id),
      // Returns the live-edit messages, and whether the panel must be rebuilt.
      set: (value) => {
        patch.set(blockId, vars, param.id, value);
        return {
          messages: [patch.parameterChangeFor(blockId, vars, param.id, patch.part, this.device)],
          relayout: v.kind === 'effect_type' || ['element_assign', 'on_off', 'note_limit_low', 'note_limit_high'].includes(param.id),
        };
      },
      format: (value) => this.formatValue(param, value, fxEntry, hint),
    };
    if (param.encoding === 'pair_msb_lsb' && v.kind === 'effect_type') {
      // Insertion A only offers types assignable to a single (insertion) slot.
      const types = this.spec.effectTypes.filter((t) => blockId !== 'sound_insertion_a' || t.assignable.single);
      c.kind = 'select';
      c.options = types.map((t) => ({ value: [t.msb, t.lsb], label: `${t.category === '--' ? '' : t.category + ': '}${t.name}` }));
    } else if (v.kind === 'enum' || (v.kind === 'table' && v.table === 'arp_presets') || param.id === 'algorithm') {
      const [lo, hi] = param.range || [0, 127];
      c.kind = 'select';
      c.options = [];
      for (let i = lo; i <= hi; i++) c.options.push({ value: i, label: this.formatValue(param, i, null, hint) });
    } else if (fxEntry && fxEntry.raw_range && fxEntry.raw_range[1] - fxEntry.raw_range[0] <= 12 && fxEntry.values) {
      // A short list (type, on/off, note values): a menu reads better than a slider.
      const [lo, hi] = fxEntry.raw_range;
      c.kind = 'select';
      c.options = [];
      for (let i = lo; i <= hi; i++) c.options.push({ value: i, label: this.formatValue(param, i, fxEntry, hint) });
    } else {
      c.kind = 'range';
      // An effect parameter's slider spans the range its effect type documents.
      [c.min, c.max] = (fxEntry && fxEntry.raw_range) || param.range || [0, 127];
    }
    return c;
  }

  formatValue(param, value, fxEntry, hint) {
    const other = hint && hint.format ? hint.format(value) : null;
    if (other) return other;
    if (param.id === 'algorithm' && DX_ALGORITHMS[value]) return `${value + 1}: ${DX_ALGORITHMS[value]}`;
    // Effect parameters: meaning comes from the effect type's parameter list (effect_params.json).
    if (fxEntry) return fxEntry.values ? this.spec.format({ values: fxEntry.values, range: fxEntry.raw_range }, value) : String(value);
    return this.spec.format(param, value);
  }
}
