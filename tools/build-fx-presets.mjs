// Builds synths/seqtrak/fx-presets.json (the starter effect presets) from the
// recipes below. Each recipe names an effect type and the parameters that make
// it; every other parameter of the type gets a neutral value (EQ flat, 0 dB,
// stereo, balanced dry/wet). Values may be raw numbers or the Data List's
// display text. Run: node tools/build-fx-presets.mjs
import { writeFile } from 'node:fs/promises';
import { createDriver } from '../synths/seqtrak/driver.js';
import { loadAnyJson } from '../test/spec-source.mjs';
import { fxParams, fxType, FX_FORMAT, FX_LIBRARY_FORMAT, checkPreset } from '../synths/seqtrak/fx.js';

const SOS_DUB = { title: 'Dub Mixing (Sound On Sound)', url: 'https://www.soundonsound.com/techniques/dub-mixing' };
const SOS_DELAY = { title: 'Six Practical Uses For Delay (Sound On Sound)', url: 'https://www.soundonsound.com/techniques/six-practical-uses-delay' };
const ATTACK_DELAY = { title: 'The Ultimate Delay Guide (Attack Magazine)', url: 'https://www.attackmagazine.com/technique/tutorials/the-ultimate-delay-guide/' };
const ATTACK_LOFI = { title: 'Dirtying Up A Mix With Lo-Fi Texture And Vibe (Attack Magazine)', url: 'https://www.attackmagazine.com/technique/tutorials/dirtying-up-a-mix-with-lo-fi-texture-and-vibe/' };
const ATTACK_LOFI2 = { title: 'The Secrets Of Dance Music Production: Lo-Fi Sound (Attack Magazine)', url: 'https://www.attackmagazine.com/technique/tutorials/the-secrets-of-dance-music-production-lo-fi-sound/' };
const SOS_LOFI = { title: 'Cubase 13: Creating Lo-Fi Effects (Sound On Sound)', url: 'https://www.soundonsound.com/techniques/cubase-13-creating-lo-fi-effects' };
const SOS_MOD = { title: 'Modulation Effects (Sound On Sound)', url: 'https://www.soundonsound.com/sound-advice/modulation-effects' };

const RECIPES = [
  { name: 'Dub Delay', category: 'Delay', type: 'ANALOG DELAY RETRO', credit: SOS_DUB,
    notes: 'Dark, long echoes that keep repeating: high feedback through the "Dub" voicing. Ride Feedback for dub throws.',
    set: { 'Delay Time': 98, 'Feedback Level': 92, 'Delay Input Level': 100, Type: 'Dub', 'Dry/Wet Balance': 76 } },
  { name: 'Dotted Eighth Echo', category: 'Delay', type: 'TEMPO DELAY STEREO', credit: SOS_DELAY,
    notes: 'Tempo-synced dotted-eighth repeats with the lows and highs trimmed so they sit behind the dry sound.',
    set: { 'Delay Time': '8th.', 'Feedback Level': '+24', 'Feedback High Damp': '0.60', 'L/R Diffusion': '+5 ms', 'Dry/Wet Balance': 44,
      'EQ Low Frequency': '180', 'EQ Low Gain': '-6 dB', 'EQ High Frequency': '5.0k', 'EQ High Gain': '-3 dB' } },
  { name: 'Slapback', category: 'Delay', type: 'ANALOG DELAY MODERN', credit: SOS_DELAY,
    notes: 'One short repeat around 100 ms, the classic rockabilly / vocal slap.',
    set: { 'Delay Time': 30, 'Feedback Level': 8, 'Delay Input Level': 110, Type: 'Urban', 'Dry/Wet Balance': 50 } },
  { name: 'Ping-Pong Quarters', category: 'Delay', type: 'TEMPO CROSS DELAY', credit: ATTACK_DELAY,
    notes: 'Quarter-note repeats that bounce left and right.',
    set: { 'Delay Time L>R': '4th', 'Delay Time R>L': '4th', 'Feedback Level': '+20', 'Input Select': 'L&R', 'Feedback High Damp': '0.50', 'Dry/Wet Balance': 40,
      'EQ Low Frequency': '180', 'EQ Low Gain': '-6 dB' } },
  { name: 'Lo-Fi Sampler', category: 'Lo-Fi', type: 'LO-FI', credit: ATTACK_LOFI2,
    notes: 'Lower sample rate and a gentle low-pass, like an early sampler. Mix in to taste.',
    set: { 'Sampling Frequency Control': 3, 'Word Length': 90, 'Pre-LPF Cutoff Frequency': '8.0k', 'Filter Type': 'Clean', 'Dry/Wet Balance': 96 } },
  { name: 'Telephone', category: 'Lo-Fi', type: 'LO-FI', credit: SOS_LOFI,
    notes: 'Band-limited "phone" voice: the Telephone filter on its own.',
    set: { 'Sampling Frequency Control': 0, 'Word Length': 127, 'Filter Type': 'Telephone', 'Dry/Wet Balance': 127 } },
  { name: '8-Bit Crush', category: 'Lo-Fi', type: 'BIT CRUSHER', credit: ATTACK_LOFI2,
    notes: 'Fewer bits and a lower sample rate for gritty digital edges. Sample Rate is in % of the range; its direction is not documented.',
    set: { 'Sample Rate': 4915, Bit: 8, 'Crush Type': 'Soft', 'Dry/Wet Balance': 90 } },
  { name: 'Vinyl Dust', category: 'Lo-Fi', type: 'DIGITAL TURNTABLE', credit: ATTACK_LOFI,
    notes: 'Crackle and a little noise under the sound, with the dry signal kept intact.',
    set: { 'Click Density': 2, 'Click Level': 48, 'Noise Tone': 3, 'Noise Mod Speed': 16, 'Noise Mod Depth': 40, 'Dry Send to Noise': 20,
      'Noise LPF Cutoff Frequency': '5.6k', 'Noise Level': 28, 'Dry Level': 127, 'Dry LPF Cutoff Frequency': '16.0k' } },
  { name: 'Tape Wobble', category: 'Modulation', type: 'SPX CHORUS', credit: ATTACK_LOFI,
    notes: 'Slow, shallow pitch drift like worn tape (wow): a chorus at a low rate, mostly wet.',
    set: { 'LFO Speed': 10, 'LFO Depth': 36, 'Feedback Level': '0', 'Delay Offset': 40, 'Dry/Wet Balance': 100, 'Input Mode': 'Stereo' } },
  { name: 'Wide Ensemble', category: 'Modulation', type: 'ENSEMBLE DETUNE', credit: SOS_MOD,
    notes: 'Two slightly detuned, delayed copies left and right for width without a wobble.',
    set: { Detune: 72, 'Initial Delay Lch': 60, 'Initial Delay Rch': 80, Spread: 63, 'Dry/Wet Balance': 64 } },
  { name: 'Slow Phase', category: 'Modulation', type: 'TEMPO PHASER', credit: SOS_MOD,
    notes: 'A phaser sweep over two bars, synced to the tempo.',
    set: { 'LFO Speed': '4thx8', 'LFO Depth': 96, 'Phase Shift Offset': 40, 'Feedback Level': '+20', 'LFO Phase Reset': 'SEQ Start Reset', 'Dry/Wet Balance': 64, Stage: 8, Diffusion: 'Stereo' } },
  { name: 'Trance Gate', category: 'Rhythm', type: 'SLICE', credit: ATTACK_DELAY,
    notes: 'Chops the sound into sixteenth notes, synced to the tempo. Best on long pads.',
    set: { 'Divide Type': '16th', 'Gate Time': 60, 'Divide Min Level': 0, 'Pan Depth': 64, 'Phase Reset': 'SEQ Start Reset', 'Dry/Wet Balance': 127 } },
  { name: 'Resonant Low-Pass', category: 'Filter', type: 'CONTROL FILTER', credit: SOS_MOD,
    notes: 'A 24 dB low-pass with resonance, half closed. Sweep Cutoff from the Effects tab.',
    set: { 'Filter Type': 'LPF(24dB)', 'Cutoff Frequency Control': 60, Resonance: 90, 'Filter Output Level': '0 dB', 'Dry/Wet Balance': 127 } },
  { name: 'Auto Pan', category: 'Modulation', type: 'AUTO PAN', credit: SOS_MOD,
    notes: 'Moves the sound gently between left and right, about once per second.',
    set: { 'LFO Speed': 24, 'L/R Depth': 90, 'F/R Depth': 0, 'Pan Direction': 'L<>R', 'LFO Wave': 0 } },
];

const NEUTRAL = (p) => {
  const fmt = (v) => p.format(v);
  const [lo, hi] = p.range;
  const find = (re) => { for (let v = lo; v <= hi; v++) if (re.test(fmt(v))) return v; return null; };
  if (/Dry\/Wet/.test(p.name)) return 64;
  if (/Input Mode/.test(p.name)) return find(/^Stereo$/) ?? lo;
  if (/Lag|Diffusion/.test(p.name)) return find(/^[+-]?0 ?ms$/) ?? Math.round((lo + hi) / 2);
  if (/Link/.test(p.name)) return find(/^[+-]?0(\.0+)?$/) ?? Math.round((lo + hi) / 2);
  if (/Cutoff/.test(p.name)) return hi;
  if (/Gain|Level/.test(p.name)) { const z = find(/^[+]?0(\.0+)? ?dB$/); if (z !== null) return z; }
  if (/EQ Low Frequency/.test(p.name)) return find(/^100$/) ?? lo;
  if (/EQ High Frequency/.test(p.name)) return find(/^8\.0k$/) ?? hi;
  if (/EQ Mid Frequency/.test(p.name)) return find(/^1\.0k$/) ?? lo;
  if (/Width/.test(p.name)) return find(/^1(\.0+)?$/) ?? lo;
  return lo;
};

const d = await createDriver({ loadJson: loadAnyJson });
const presets = RECIPES.map((r) => {
  const t = fxType(d.spec, r.type);
  if (!t) throw new Error(`unknown type ${r.type}`);
  const list = fxParams(d.spec, [t.msb, t.lsb]);
  for (const k of Object.keys(r.set)) if (!list.some((p) => p.name === k)) throw new Error(`${r.name}: ${r.type} has no "${k}"`);
  const params = list.map((p) => {
    let raw = NEUTRAL(p);
    if (r.set[p.name] !== undefined) {
      const want = r.set[p.name];
      if (typeof want === 'number') raw = want;
      else {
        raw = null;
        for (let v = p.range[0]; v <= p.range[1]; v++) if (p.format(v) === want) { raw = v; break; }
        if (raw === null) throw new Error(`${r.name}: ${p.name} has no value "${want}"`);
      }
    }
    return { no: p.no, name: p.name, raw, display: p.format(raw) };
  });
  const preset = { format: FX_FORMAT, version: 1, name: r.name, category: r.category, notes: r.notes, credit: r.credit,
    effect: { name: t.name, msb: t.msb, lsb: t.lsb }, params };
  const problems = checkPreset(d.spec, preset);
  if (problems.length) throw new Error(`${r.name}: ${problems.join('; ')}`);
  return preset;
});
const out = new URL('../synths/seqtrak/fx-presets.json', import.meta.url);
await writeFile(out, `${JSON.stringify({ format: FX_LIBRARY_FORMAT, version: 1, source: 'tools/build-fx-presets.mjs', presets }, null, 1)}\n`);
for (const p of presets) console.log(p.name.padEnd(20), p.effect.name.padEnd(20), p.params.map((x) => `${x.name}=${x.display}`).join(', '));
