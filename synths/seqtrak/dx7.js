// dx7.js — import a DX7 32-voice cartridge (.syx) as SEQTRAK DX sounds.
//
// Sources (official Yamaha documents only):
// - DX7 Operating Manual, MIDI Data Format (pp.30-31): 32-voice bulk = F0 43 0n 09 20 00,
//   4096 data bytes, 2's-complement checksum; voice parameter order and ranges
//   (OP6 first, then pitch EG, algorithm 0-31, feedback 0-7, LFO, transpose 0-48, name).
//   LFO waves (p.13): TRIANGL, SAW DWN, SAW UP, SQUARE, SINE, S/HOLD. Algorithm 1 (p.11).
// - SEQTRAK Data List p.161: the 12 DX algorithms.
// The Operating Manual does not show how the 4096 bytes pack 32 voices into 128 bytes each;
// the layout used here is the standard DX7 cartridge packing. It decoded every field of a
// real cartridge inside the manual's ranges, but treat it as unconfirmed.
//
// The SEQTRAK DX engine has 4 operators and 12 algorithms; the DX7 has 6 and 32, so the
// conversion is an approximation: chooseAlgorithm() keeps the 4 operators that matter most.

// DX7 algorithms 1-32: [carriers, edges "m>t", feedback op]. The full chart is printed on the
// DX7's front panel, not in the Operating Manual; only algorithm 1 is checked against p.11.
const DX7_ALG = [
  [[1,3],'2>1 6>5 5>4 4>3',6], [[1,3],'2>1 6>5 5>4 4>3',2], [[1,4],'3>2 2>1 6>5 5>4',6], [[1,4],'3>2 2>1 6>5 5>4',6],
  [[1,3,5],'2>1 4>3 6>5',6], [[1,3,5],'2>1 4>3 6>5',6], [[1,3],'2>1 4>3 5>3 6>5',6], [[1,3],'2>1 4>3 5>3 6>5',4],
  [[1,3],'2>1 4>3 5>3 6>5',2], [[1,4],'3>2 2>1 5>4 6>4',3], [[1,4],'3>2 2>1 5>4 6>4',6], [[1,3],'2>1 4>3 5>3 6>3',2],
  [[1,3],'2>1 4>3 5>3 6>3',6], [[1,3],'2>1 4>3 5>4 6>4',6], [[1,3],'2>1 4>3 5>4 6>4',2], [[1],'2>1 3>1 5>1 4>3 6>5',6],
  [[1],'2>1 3>1 5>1 4>3 6>5',2], [[1],'2>1 3>1 4>1 5>4 6>5',3], [[1,4,5],'3>2 2>1 6>4 6>5',6], [[1,2,4],'3>1 3>2 5>4 6>4',3],
  [[1,2,4,5],'3>1 3>2 6>4 6>5',3], [[1,3,4,5],'2>1 6>3 6>4 6>5',6], [[1,2,4,5],'3>2 6>4 6>5',6], [[1,2,3,4,5],'6>3 6>4 6>5',6],
  [[1,2,3,4,5],'6>4 6>5',6], [[1,2,4],'3>2 5>4 6>4',6], [[1,2,4],'3>2 5>4 6>4',3], [[1,3,6],'2>1 5>4 4>3',5],
  [[1,2,3,5],'4>3 6>5',6], [[1,2,3,6],'5>4 4>3',5], [[1,2,3,4,5],'6>5',6], [[1,2,3,4,5,6],'',6],
].map(([c, e, fb]) => ({ carriers: c, edges: e ? e.split(' ').map((s) => s.split('>').map(Number)) : [], fb }));

// SEQTRAK DX algorithms 1-12 (Data List p.161)
const ST_ALG = [
  [[1],'4>3 3>2 2>1'], [[1],'3>2 4>2 2>1'], [[1],'3>2 2>1 4>1'], [[1],'4>2 4>3 2>1 3>1'],
  [[1],'2>1 3>1 4>1'], [[1,2],'4>3 3>2'], [[1,2],'4>3 3>1 3>2'], [[1,3],'2>1 4>3'],
  [[1,2,3],'4>1 4>2 4>3'], [[1,2,3],'4>2 4>3'], [[1,2,3],'4>3'], [[1,2,3,4],''],
].map(([c, e]) => ({ carriers: c, edges: e ? e.split(' ').map((s) => s.split('>').map(Number)) : [] }));

export function parseCart(bytes) {
  const b = Uint8Array.from(bytes);
  const at = b.findIndex((x, i) => x === 0xf0 && b[i + 1] === 0x43 && (b[i + 2] & 0xf0) === 0 && b[i + 3] === 0x09);
  if (at < 0) throw new Error('No DX7 32-voice bulk (F0 43 0n 09 20 00) in this file.');
  const data = b.subarray(at + 6, at + 6 + 4096);
  if (data.length < 4096) throw new Error('DX7 bulk is shorter than 4096 bytes.');
  const sum = data.reduce((a, x) => a + x, 0);
  const checksumOk = ((-sum) & 0x7f) === b[at + 6 + 4096];
  const voices = [];
  for (let v = 0; v < 32; v++) voices.push(unpackVoice(data.subarray(v * 128, v * 128 + 128)));
  return { voices, checksumOk };
}

function unpackVoice(x) {
  const ops = [];
  for (let i = 0; i < 6; i++) {
    const o = x.subarray(i * 17, i * 17 + 17);
    ops[5 - i] = { // stored op6 first
      rate: [...o.subarray(0, 4)], level: [...o.subarray(4, 8)], bp: o[8], ld: o[9], rd: o[10],
      lc: o[11] & 3, rc: (o[11] >> 2) & 3, rs: o[12] & 7, det: (o[12] >> 3) & 15,
      ams: o[13] & 3, kvs: (o[13] >> 2) & 7, ol: o[14], mode: o[15] & 1, fc: (o[15] >> 1) & 31, ff: o[16],
    };
  }
  const name = String.fromCharCode(...x.subarray(118, 128)).replace(/[^\x20-\x7e]/g, ' ').trimEnd();
  return {
    ops, pr: [...x.subarray(102, 106)], pl: [...x.subarray(106, 110)], alg: (x[110] & 31) + 1,
    fb: x[111] & 7, oks: (x[111] >> 3) & 1, lfs: x[112], lfd: x[113], lpmd: x[114], lamd: x[115],
    lks: x[116] & 1, lfw: (x[116] >> 1) & 7, lpms: (x[116] >> 4) & 7, trnsp: x[117], name,
  };
}

const amp = (ol) => (ol <= 0 ? 0 : Math.pow(2, (ol - 99) / 8)); // ~0.75 dB per step

/** Pick 4 of 6 operators and a SEQTRAK algorithm; returns mapping st op (1-4) -> dx7 op. */
export function chooseAlgorithm(voice) {
  const a = DX7_ALG[voice.alg - 1];
  const isCar = (op) => a.carriers.includes(op);
  const w = (op) => amp(voice.ops[op - 1].ol);
  const has = (edges, m, t) => edges.some(([x, y]) => x === m && y === t);
  let best = null;
  const ops = [1, 2, 3, 4, 5, 6];
  for (let i = 0; i < 6; i++) for (let j = i + 1; j < 6; j++) {
    const subset = ops.filter((_, k) => k !== i && k !== j);
    const dropped = [ops[i], ops[j]];
    let dropCost = 0;
    for (const d of dropped) dropCost += isCar(d) ? w(d) * 10 : w(d) * 3 * a.edges.filter(([m]) => m === d).length;
    for (const perm of permutations(subset)) {
      for (let s = 0; s < 12; s++) {
        const st = ST_ALG[s];
        let cost = dropCost;
        for (let k = 0; k < 4; k++) {
          const op = perm[k], car = st.carriers.includes(k + 1);
          if (car !== isCar(op)) cost += w(op) * 10;
        }
        for (const [m, t] of a.edges) {
          if (!subset.includes(m) || !subset.includes(t)) continue;
          if (!has(st.edges, perm.indexOf(m) + 1, perm.indexOf(t) + 1)) cost += w(m) * 3;
        }
        for (const [m, t] of st.edges) {
          if (!has(a.edges, perm[m - 1], perm[t - 1])) cost += w(perm[m - 1]) * 3;
        }
        // keep the feedback operator if it matters
        if (!subset.includes(a.fb) && voice.fb > 0) cost += w(a.fb) * voice.fb * 0.3;
        if (!best || cost < best.cost - 1e-9) best = { cost, alg: s + 1, map: perm, dropped };
      }
    }
  }
  return best;
}

function* permutations(arr) {
  if (arr.length <= 1) { yield arr; return; }
  for (let i = 0; i < arr.length; i++) for (const p of permutations([...arr.slice(0, i), ...arr.slice(i + 1)])) yield [arr[i], ...p];
}

const s127 = (v) => Math.max(0, Math.min(127, Math.round((v * 127) / 99)));
const LFO_WAVE = [1, 3, 2, 4, 0, 6]; // DX7 TRI, SAW DN, SAW UP, SQU, SINE, S/H -> SEQTRAK labels
const AMS = [0, 0.33, 0.66, 1];

const KEYWORDS = [
  [/bass|low|sub/i, 0], [/pad|space|dream|hill|mood|land|pacific|cast/i, 5], [/str/i, 6], [/brass|horn/i, 7],
  [/pia|ep\b|rhod/i, 2], [/org/i, 4], [/bell|chime/i, 12], [/seq|bleep|pulse|robot/i, 13], [/lead|saw|pwm|sid|synth/i, 1],
];
export function guessCategory(name) {
  for (const [re, c] of KEYWORDS) if (re.test(name)) return c;
  return 1; // Synth Lead
}

/** Build a SEQTRAK DX patch (driver Patch) from a DX7 voice. */
export function convertVoice(driver, voice, target = 9) {
  const p = driver.newPatch(target);
  p.formatVersion = [1, 1, 0, 0];
  const choice = chooseAlgorithm(voice);
  const dx7alg = DX7_ALG[voice.alg - 1];
  const c = (k, v) => p.set('dx_common', {}, k, v);
  c('algorithm', choice.alg - 1);
  c('lfo_wave', LFO_WAVE[voice.lfw] ?? 0);
  c('lfo_speed', s127(voice.lfs)); c('lfo_delay', s127(voice.lfd));
  c('lfo_pmd', Math.round(s127(voice.lpmd) * voice.lpms / 7));
  for (let i = 0; i < 4; i++) {
    c(`peg_rate_${i + 1}`, s127(voice.pr[i]));
    c(`peg_level_${i + 1}`, Math.max(16, Math.min(112, 64 + Math.round(((voice.pl[i] - 50) * 48) / 49))));
  }
  p.set('sound_general', {}, 'note_shift', Math.max(40, Math.min(88, 64 + voice.trnsp - 24)));
  choice.map.forEach((dxOp, k) => {
    const s = voice.ops[dxOp - 1];
    const o = (id, v) => p.set('dx_operator', { o: k }, id, v);
    o('on_off', 1);
    for (let i = 0; i < 4; i++) { o(`eg_rate_${i + 1}`, s127(s.rate[i])); o(`eg_level_${i + 1}`, s127(s.level[i])); }
    o('eg_keyboard_rate_scaling', Math.round((s.rs * 127) / 7));
    o('keyboard_level_scaling_left_depth', s127(s.ld)); o('keyboard_level_scaling_right_depth', s127(s.rd));
    o('keyboard_level_scaling_left_curve', s.lc); o('keyboard_level_scaling_right_curve', s.rc);
    o('lfo_amd_depth', Math.round(s127(voice.lamd) * AMS[s.ams]));
    o('level_velocity_sensitivity', Math.round((s.kvs * 127) / 7));
    o('level_output_level', s127(s.ol));
    o('level_feedback_level', dxOp === dx7alg.fb ? Math.round((voice.fb * 127) / 7) : 0);
    o('level_feedback_type', 0);
    o('lfo_pmd_on_off', voice.lpms > 0 ? 1 : 0);
    o('peg_on_off', 1);
    o('freq_mode', s.mode); o('freq_coarse', s.fc); o('freq_fine', s.ff);
    o('freq_detune', 64 + (s.det - 7) * 3);
  });
  driver.setName(p, voice.name || 'DX7 voice');
  const category = guessCategory(voice.name);
  driver.setCategory(p, 2, category);
  return { patch: p, choice, category };
}
export { DX7_ALG, ST_ALG };
