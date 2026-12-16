// experiments.js — hardware tests for readings that come from other Yamaha synths
// (reface DX, MODX/MODX+, Synthesizer Parameter Manual) or from earlier SEQTRAK dumps.
//
// None of these readings is in the SEQTRAK documents. Each experiment names its
// hypothesis and source, so a report says what was tested and against what.
// Kinds:
//   auto   - the editor sends values, reads them back and decides PASS/FAIL itself
//   listen - the editor sends prepared sounds (one per variant); the player listens
//            and marks the result
//   info   - the editor reads and prints data for comparison (no verdict)
// Experiments write only to a track's edit buffer, except P5 and P6, which store to
// the user slot chosen in the page (after a confirmation).

import { Patch } from './patch.js';
import { TRACK_NAMES, noteName } from './spec.js';
import { hex } from './sysex.js';

const DX = 9;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Byte offsets after the sound name that the SEQTRAK fills itself. */
export const NAME_TAIL = [0x64, 0x65, 0x66, 0x67, 0x68, 0x69];

/** sound_name byte 0x65, seen on hardware: 1 drum, 2 synth, 3 drum kit, 4 DX. */
export const SOUND_TYPES = { 0: 'not set', 1: 'Drum', 2: 'Synth', 3: 'Drum kit', 4: 'DX' };

export function nameTail(patch) {
  const b = patch.blocks.get('sound_name');
  return b ? NAME_TAIL.map((i) => b.data[i]) : null;
}

function awmTrack(target) {
  return target === DX ? 7 : target;
}

/** An FM sound that is a plain sine: operator 1 alone (algorithm 1, operators 2-4 silent). */
function sineFm(driver, name) {
  const p = driver.newPatch(DX);
  p.set('sound_name', {}, 'sound_name', name);
  p.set('dx_common', {}, 'algorithm', 0);
  for (let o = 0; o < 4; o++) p.set('dx_operator', { o }, 'level_output_level', o === 0 ? 127 : 0);
  p.set('dx_operator', { o: 0 }, 'level_feedback_level', 0);
  return p;
}

/**
 * Send one value as a Parameter Change, read the track back, and return what came back.
 * The original value is put back afterwards.
 */
async function sendAndReadBack(driver, io, part, blockId, vars, paramId, values) {
  const before = (await driver.readPatch(io, part)).patch;
  const original = before.get(blockId, vars, paramId);
  const got = [];
  for (const v of values) {
    before.set(blockId, vars, paramId, v);
    io.send(before.parameterChangeFor(blockId, vars, paramId, part, driver.device));
    await wait(150);
    got.push((await driver.readPatch(io, part)).patch.get(blockId, vars, paramId));
  }
  before.set(blockId, vars, paramId, original);
  io.send(before.parameterChangeFor(blockId, vars, paramId, part, driver.device));
  return { original, got };
}

function variant(label, build, part = DX) {
  return {
    label,
    run: async (driver, io, ctx) => {
      const p = build(ctx);
      await io.sendAll(driver.sendMessages(p, typeof part === 'function' ? part(ctx) : part));
      return `sent "${label}" to ${TRACK_NAMES[typeof part === 'function' ? part(ctx) : part]}`;
    },
  };
}

/** @param {object} driver  the SEQTRAK driver */
export function experiments(driver) {
  const fmVariants = (labels, apply) => labels.map((label, i) => variant(label, () => {
    const p = sineFm(driver, `T ${label}`.slice(0, 20));
    apply(p, i);
    return p;
  }));

  return [
    {
      id: 'T1', kind: 'auto', track: 'DX',
      label: 'T1 DX LFO waves 3-6',
      hypothesis: 'DX LFO Wave 0-6 = Sine, Triangle, Saw Up, Saw Down, Square, S&H 8, S&H (the SEQTRAK Data List names only 0-2).',
      source: 'reface DX Data List p.9',
      expect: 'Values 3, 4, 5 and 6 are kept when read back.',
      run: async (io) => {
        const r = await sendAndReadBack(driver, io, DX, 'dx_common', {}, 'lfo_wave', [3, 4, 5, 6]);
        return { ok: r.got.join() === '3,4,5,6', lines: [`DX track LFO Wave: sent 3, 4, 5, 6; read back ${r.got.join(', ')} (original ${r.original} put back).`] };
      },
    },
    {
      id: 'T2', kind: 'listen', track: 'DX',
      label: 'T2 DX pitch EG step',
      hypothesis: 'DX PEG Level moves 1 semitone per step: raw 64 = 0, 76 = +12, 88 = +24 (the spec guessed 2 per step).',
      source: 'reface DX Data List p.9, Reference Manual p.9',
      expect: 'Play C3 on the DX track with each variant: 64 sounds as C3, 76 as C4 (one octave up), 88 as C5. At 2 semitones per step, 76 would already be two octaves up.',
      variants: fmVariants(['PEG 64', 'PEG 76', 'PEG 88'], (p, i) => {
        p.set('dx_operator', { o: 0 }, 'peg_on_off', 1);
        for (let n = 1; n <= 4; n++) {
          p.set('dx_common', {}, `peg_rate_${n}`, 127);
          p.set('dx_common', {}, `peg_level_${n}`, 64 + 12 * i);
        }
      }),
    },
    {
      id: 'T3', kind: 'listen', track: 'DX',
      label: 'T3 DX LFO wave shapes',
      hypothesis: 'Same as T1: what each LFO wave value sounds like.',
      source: 'reface DX Reference Manual p.7',
      expect: 'Slow, deep vibrato in this order: smooth (sine), triangle, rising saw, falling saw, square jumps, random steps (fast), random steps.',
      variants: fmVariants(['Sine', 'Triangle', 'Saw Up', 'Saw Down', 'Square', 'S&H 8', 'S&H'], (p, i) => {
        p.set('dx_operator', { o: 0 }, 'lfo_pmd_on_off', 1);
        p.set('dx_common', {}, 'lfo_wave', i);
        p.set('dx_common', {}, 'lfo_speed', 20);
        p.set('dx_common', {}, 'lfo_delay', 0);
        p.set('dx_common', {}, 'lfo_pmd', 127);
      }),
    },
    {
      id: 'T4', kind: 'listen', track: 'DX',
      label: 'T4 DX frequency coarse/fine',
      hypothesis: 'Ratio mode: Coarse 0 = 0.50, 1 = 1.00, 2 = 2.00 (range 0.50-31.99). Fixed mode: 1 Hz to 9,772 Hz, Coarse 0 Fine 0 = about 1 Hz.',
      source: 'reface DX Reference Manual p.3',
      expect: 'Compared with "Ratio 1/0" on C3: "Ratio 0/0" is one octave lower, "Ratio 2/0" one octave higher. "Fixed 0/0" is silent or a click, and the same on every key.',
      variants: fmVariants(['Ratio 1/0', 'Ratio 0/0', 'Ratio 2/0', 'Fixed 0/0'], (p, i) => {
        const [mode, coarse] = [[0, 1], [0, 0], [0, 2], [1, 0]][i];
        p.set('dx_operator', { o: 0 }, 'freq_mode', mode);
        p.set('dx_operator', { o: 0 }, 'freq_coarse', coarse);
        p.set('dx_operator', { o: 0 }, 'freq_fine', 0);
      }),
    },
    {
      id: 'T5', kind: 'listen', track: 'DX',
      label: 'T5 DX feedback and level scaling',
      hypothesis: 'Feedback type 0 = saw, 1 = square. Keyboard level scaling breaks at C3; depth 127 with curve -LIN fades notes below C3.',
      source: 'reface DX Reference Manual p.4',
      expect: '"FB saw" sounds buzzy and bright, "FB square" hollow. With "Scaling L", notes below C3 get quieter the lower you play, notes above C3 stay the same.',
      variants: fmVariants(['FB off', 'FB saw', 'FB square', 'Scaling L'], (p, i) => {
        if (i === 1 || i === 2) {
          p.set('dx_operator', { o: 0 }, 'level_feedback_level', 127);
          p.set('dx_operator', { o: 0 }, 'level_feedback_type', i === 1 ? 0 : 1);
        }
        if (i === 3) {
          p.set('dx_operator', { o: 0 }, 'keyboard_level_scaling_left_depth', 127);
          p.set('dx_operator', { o: 0 }, 'keyboard_level_scaling_left_curve', 0);
        }
      }),
    },
    {
      id: 'T6', kind: 'auto', track: 'AWM2',
      label: 'T6 XA Control 5-7',
      hypothesis: 'XA Control 5 = A.SW Off, 6 = A.SW1 On, 7 = A.SW2 On (MODX assignable switches; probably unused on the SEQTRAK).',
      source: 'MODX+ Data List, element table; Synthesizer Parameter Manual p.8',
      expect: 'Values 5, 6 and 7 are kept when read back.',
      run: async (io, ctx) => {
        const part = awmTrack(ctx.target);
        const r = await sendAndReadBack(driver, io, part, 'awm_element_osc', { e: 0 }, 'xa_control', [5, 6, 7]);
        return { ok: r.got.join() === '5,6,7', lines: [`${TRACK_NAMES[part]} element 1 XA Control: sent 5, 6, 7; read back ${r.got.join(', ')} (original ${r.original} put back).`] };
      },
    },
    {
      id: 'T7', kind: 'listen', track: 'AWM2',
      label: 'T7 Pitch key follow scale',
      hypothesis: 'Pitch Key Follow is linear, 32 steps per 100 %: 64 = 0 %, 80 = +50 %, 96 = +100 % (normal).',
      source: 'MODX+ Data List (same range, default 0x60); Synthesizer Parameter Manual p.10',
      expect: 'Play C3 and the keys above it: with 64 every key has the same pitch, with 80 two keys make one semitone, with 96 the keys are in normal semitones.',
      variants: [64, 80, 96].map((v) => variant(`Key follow ${v}`, (ctx) => {
        const p = driver.newPatch(awmTrack(ctx.target));
        p.set('sound_name', {}, 'sound_name', `T7 KF ${v}`);
        p.set('awm_element_osc', { e: 0 }, 'pitch_key_follow_sensitivity', v);
        return p;
      }, (ctx) => awmTrack(ctx.target))),
    },
    {
      id: 'T8', kind: 'auto', track: 'AWM2',
      label: 'T8 Wave number 0',
      hypothesis: 'The raw Wave Number equals the Wave List number (1-based), as on the MODX.',
      source: 'MODX+ Data List, element table (weak evidence)',
      expect: 'Raw 0 is not a wave: the SEQTRAK changes it to 1 or ignores it. If 0 is kept, raw = number - 1 is likelier.',
      run: async (io, ctx) => {
        const part = awmTrack(ctx.target);
        const r = await sendAndReadBack(driver, io, part, 'awm_element_osc', { e: 0 }, 'wave_number', [0]);
        const kept = r.got[0] === 0;
        return { ok: !kept, lines: [`${TRACK_NAMES[part]} element 1 Wave Number: sent 0, read back ${r.got[0]} (original ${r.original} put back).`, kept ? '0 was kept: raw = Wave List number - 1 is likelier.' : '0 was not kept, which fits raw = Wave List number.'] };
      },
    },
    {
      id: 'T9', kind: 'info', track: 'user slot',
      label: 'T9 Name bit order',
      hypothesis: 'In 8-to-7 packed names, bit i of the top-bits byte belongs to character i of its group.',
      source: 'SEQTRAK hardware (GAPS #36); no other document covers it',
      expect: 'First rename the sound in the chosen slot in the SEQTRAK app to "Café" (é is C3 A9 in UTF-8). The raw groups then show which bits are set.',
      run: async (io, ctx) => {
        const item = await driver.readUserSlot(io, ctx.bank, ctx.slot, 1500);
        if (item.empty) return { ok: null, lines: [`User ${ctx.bank} slot ${ctx.slot} is empty.`] };
        const nameMsg = item.bulks.find((m) => m.addr[0] === 0x31 && (m.addr[1] & 0xf0) === 0x00);
        const raw = nameMsg ? nameMsg.data.slice(0, 16) : [];
        return { ok: null, lines: [`User ${ctx.bank} slot ${ctx.slot}: "${item.name}".`, `First 16 raw name bytes: ${hex(raw)}.`] };
      },
    },
    {
      id: 'P6', kind: 'listen', track: 'user slot',
      label: 'P6 Filed by category bytes',
      hypothesis: 'sound_name byte 0x66 = group (0 drum, 1 synth, 2 DX) and 0x67 = category - 1 decide where a stored sound is filed; the SEQTRAK then sets type 0x65 itself.',
      source: 'SEQTRAK dumps: "Round Saw Phase_edit01" = 01 05 (Synth / Pad), DX basses 02 00, DX leads 02 01, kicks 00 00 (12-16). P1 and P4 showed 0x65 alone changes nothing.',
      expect: 'Press "Store" (overwrites the chosen slot). It stores an init sound named "P6 SYNTH PAD" with group 1, category 6 (Pad), then reads it back: expect bytes 00 02 01 05 00 00. Then find it in the SEQTRAK app: it should be listed under Synth / Pad, not Kick.',
      run: async (io, ctx) => {
        if (!ctx.confirm(`Overwrite User ${ctx.bank} slot ${ctx.slot} with "P6 SYNTH PAD"?`)) return { ok: false, lines: ['Cancelled.'] };
        const p = driver.newPatch(7);
        p.set('sound_name', {}, 'sound_name', 'P6 SYNTH PAD');
        driver.setCategory(p, 1, 5);
        await io.sendAll(driver.storeMessages(p, ctx.bank, ctx.slot));
        await wait(500);
        const item = await driver.readUserSlot(io, ctx.bank, ctx.slot, 1500);
        const got = item.empty ? null : driver.patchFromItem(item, 7);
        const tail = got ? hex(nameTail(got)) : null;
        return { ok: tail === '00 02 01 05 00 00' && got.name.trim() === 'P6 SYNTH PAD', lines: [`Stored "P6 SYNTH PAD" (group 1, category 6 Pad) to User ${ctx.bank} slot ${ctx.slot}; read back ${got ? `"${got.name.trim()}", bytes 0x64-0x69 = ${tail}` : 'nothing'}.`, 'Now look for it in the SEQTRAK app and mark the result.'] };
      },
      variants: [{
        label: 'Select it on SYNTH 1',
        run: async (drv, io, ctx) => {
          for (const m of drv.selectMessages(7, `user:${ctx.bank}`, { slot: ctx.slot })) io.send(m);
          return `selected User ${ctx.bank} slot ${ctx.slot} on SYNTH 1`;
        },
      }],
    },
    {
      id: 'P7', kind: 'info', track: 'user slots',
      label: 'P7 Empty-slot replies',
      hypothesis: 'A dump request for an empty user slot returns the blocks of the user slot read just before it (confirmed 12-16: slot 50 repeated slot 120, then slot 121). The browser now uses this to mark empty slots.',
      source: 'SEQTRAK P2 runs before and after a factory reset (12-16)',
      expect: 'Reads the chosen slot, then slot 50, then the slot after the chosen one, then slot 50 again. If slot 50 is empty and follows whatever was read before it, the hypothesis holds.',
      run: async (io, ctx) => {
        const seq = [ctx.slot, 50, Math.min(ctx.slot + 1, driver.store.slots), 50];
        const lines = [];
        for (const slot of seq) {
          const item = await driver.readUserSlot(io, ctx.bank, slot, 1500);
          lines.push(`User ${ctx.bank} slot ${slot}: ${item.empty ? 'no blocks' : `"${item.name}" (${item.engine})`}, ${item.bulks.length} messages; header ${item.bulks[0] ? hex(item.bulks[0].addr) : '-'}.`);
        }
        return { ok: null, lines };
      },
    },
    {
      id: 'P2', kind: 'info', track: 'user slots',
      label: 'P2/P3 User slots and tail bytes',
      hypothesis: 'sound_name bytes 0x66-0x67 hold group and category (see P6). Sounds saved on the SEQTRAK go into the first free user slots.',
      source: 'SEQTRAK dumps (12-16); User Guide 9.5',
      expect: 'First save small edits of two presets from different categories on the SEQTRAK ([ALL] + Sound Design knob 1), for example a Bass and a Pad. Then pick User 1 above and press Read (slots 1-16): the edits should be there as "..._edit01", and bytes 0x66-0x67 should differ by category.',
      run: async (io, ctx) => {
        const lines = [`User ${ctx.bank}, slots 1-16: name, type, bytes 0x64-0x69. Empty slots are detected as in the browser (P7).`];
        const items = [];
        await driver.listBank(io, `user:${ctx.bank}`, { from: 1, to: 16, onItem: (i) => items.push(i) });
        for (const item of items) {
          const slot = item.slot;
          if (item.empty) { lines.push(`${slot}: empty${item.echo ? ' (repeated the previous slot)' : ''}`); continue; }
          if (item.uncertain) lines.push(`${slot}: may be empty (same as the previous read):`);
          const p = driver.patchFromItem(item, 7);
          lines.push(`${slot}: "${item.name}" (${item.engine}), type ${driver.soundType(p)}, filed as ${driver.categoryLabel(driver.category(p).group, driver.category(p).category)}, ${hex(nameTail(p))}`);
        }
        return { ok: null, lines };
      },
    },
    {
      id: 'P5', kind: 'auto', track: 'user slot', needsPatch: true,
      label: 'P5 Store a drum kit',
      hypothesis: 'A DrumKit (type 3) can be stored to a user slot and dumped back unchanged.',
      source: 'SEQTRAK DrumKit dump (12-16); User Guide 6.7',
      expect: 'Read a KICK track set to DrumKit first. The kit is stored to the chosen slot (overwritten) and dumped back: all parameters match.',
      run: async (io, ctx) => {
        if (driver.soundType(ctx.patch) !== 3) return { ok: false, lines: [`The patch in the editor has type ${driver.soundType(ctx.patch)}, not 3 (drum kit). Read a DrumKit track first.`] };
        return driver.checks.find((c) => c.id === 'store').run(io, ctx);
      },
    },
  ];
}

/** Text for a key-limited element, e.g. "key C3" for a drum kit pad. */
export function elementKey(patch, e) {
  const lo = patch.get('awm_element_osc', { e }, 'note_limit_low');
  const hi = patch.get('awm_element_osc', { e }, 'note_limit_high');
  return lo === hi ? `key ${noteName(lo)}` : null;
}
