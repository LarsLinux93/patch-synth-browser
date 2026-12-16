# patch-synth-browser

A plain patch editor for hardware synths, in the browser, over MIDI System Exclusive.

- **One page, no build step, no dependencies.** HTML, a few lines of CSS and plain JavaScript modules.
- **Brutalist on purpose.** Browser-default controls in bordered groups, laid out like a front panel.
- **Works in Firefox 108+ and Chromium browsers** (Chrome, Edge, Opera).
- **One folder per synth.** Each synth is a driver that reads its own JSON specification.
  The first one is the Yamaha SEQTRAK (AWM2 and FM sounds), driven by the SysEx spec in
  [seqtrak-editor](https://github.com/LarsLinux93/seqtrak-editor).

The front-panel idea (grouped sliders, operators side by side) comes from
[Synthmata](https://github.com/synthmata/synthmata.github.io). No Synthmata code is used.

## Use it

Web MIDI with SysEx needs the page on `https://` or `http://localhost`. To run it locally, serve this folder:

```sh
python3 -m http.server 8000
# open http://localhost:8000/
```

Then:

1. **Connect.** Plug in the synth, click **Connect MIDI** and allow MIDI access.
   Firefox asks you to install a small "site permission" add-on that it makes itself; accept it.
   Pick the synth's input and output, then the track to edit.
2. **Pick a sound.** Click a sound in the list on the left: it is selected on the track and read into the
   editor. Or press **Read track** (the sound the track plays now), **Init** (all documented defaults), or
   **Import .syx**.
3. **Edit.** Every change is sent to the track at once. Elements (AWM2) or operators (FM) are shown side by
   side, each with an on/off switch, a drawing of its amplitude envelope, and copy / paste. Group titles fold.
   **Send** sends the whole patch again.
4. **Keep it.** Set Group and Category (the SEQTRAK files the sound by them), then:
   - **Save as new** stores the patch in the first free user slot, from the bank set on the debug page
     (default User 2-16; User 1 holds the factory FM sounds). The page remembers which slots it has seen used
     or empty, so it reads only the slots it does not know yet, and tells you where the sound went.
   - **Save to User b / s** overwrites the user slot the sound was loaded from (after asking).
   - **Export .syx** saves a file.
5. **Effects.** The FX strip picks a preset for Insertion A and B, saves the current effect as a preset of
   your own, and **lock**s the track's effects: while locked, every sound you load on that track keeps
   them, like an effect plugin in a DAW. Your presets stay in the browser; **export** / **import** move
   them as a JSON file ([format](docs/fx-preset-format.md)). The starter presets follow ideas from Sound On
   Sound and Attack Magazine articles, credited in each preset's tooltip.

Each control's tooltip shows the parameter's id, address offset, range and default. Dimmed controls are
parameters the synth's documentation marks as unused on this track type.

## Debug page

`debug.html` (link in the top bar) holds the tools for hardware work, away from editing: protocol settings
(saved in the browser, they also apply to the editor), Identity request and SysEx transmit, the load/save
checks, the experiments, bank import (DX7 cartridges) and the MIDI log.

### Loading the spec from elsewhere

The SEQTRAK driver loads its spec from a pinned commit of seqtrak-editor on GitHub (`SPEC_BASE` in
`synths/seqtrak/driver.js`). To try a local spec checkout, serve a folder that holds both repositories
and add `?spec=`:

```sh
cd ..   # the folder with patch-synth-browser/ and seqtrak-editor/
python3 -m http.server 8000
# http://localhost:8000/patch-synth-browser/?spec=/seqtrak-editor/spec/
```

## Tests

```sh
node --test test/*.test.mjs
# offline, against a local spec checkout:
SEQTRAK_SPEC_DIR=../seqtrak-editor/spec node --test test/*.test.mjs
```

## Layout

| Path | What it is |
|---|---|
| `index.html`, `src/app.js` | The editor page. Knows nothing about any particular synth. |
| `debug.html`, `src/debug.js` | The debug page: settings, checks, experiments, bank import, MIDI log. |
| `src/common.js` | What both pages share: DOM helpers, MIDI ports, driver loading, saved settings. |
| `style.css` | Both pages. |
| `synths/seqtrak/fx.js`, `fx-presets.json` | Effect presets: read, apply, check; the starter presets (built by `tools/build-fx-presets.mjs`). |
| `docs/fx-preset-format.md` | The effect preset JSON format, for any editor. |
| `src/midi.js` | Web MIDI: open with SysEx, ports, send, collect replies. |
| `src/synths.js` | The list of synths. |
| `synths/seqtrak/` | The SEQTRAK driver: `driver.js`, `layout.json` (front-panel grouping), and the SysEx codec and patch model. |
| `DRIVERS.md` | How to add a synth. |

## Sounds list

The list on the left follows the track:

- **Preset sounds** come from the Sound List in the spec (drum, synth or DX, to match the track).
  Clicking one selects it with Bank Select and Program Change on the track's MIDI channel, then reads the
  track into the editor. The mapping from Sound List number to bank and program is not stated in the Data
  List (it is marked as inferred in the spec), so check that the right sound arrives.
- **User 1-16** are read from the SEQTRAK slot by slot with **List**, one dump request each. Narrow the slot
  range to go faster. The SEQTRAK answers a request for an empty slot with a copy of the user slot it read
  just before (seen on hardware, test P7). So when a slot repeats the slot read before it, the list reads
  another sound and that slot again: if it now repeats the other sound, it is listed as empty. A slot that
  cannot be re-checked is marked with "?".

## Import a DX7 cartridge

On the debug page, "Import .syx" also takes a DX7 32-voice cartridge (`F0 43 0n 09 20 00`, 4104 bytes). Each
voice is converted for the SEQTRAK DX track and listed under "Imported bank", with its original name. "Send"
plays one voice on the DX track; "Store selected…" stores the ticked voices to consecutive slots of a user bank, after one
confirmation, and waits for the SEQTRAK's receipt after each one.

The SEQTRAK DX engine has 4 operators and 12 algorithms, the DX7 6 and 32, so this is an approximation.
For each voice the converter (`synths/seqtrak/dx7.js`) tries every set of 4 operators with every SEQTRAK
algorithm and keeps the one that loses least: carriers stay carriers, loud operators are kept, and
modulation links are kept where possible. Lost: two operators, the per-operator break point (the SEQTRAK
uses C3) and the DX7's function data. Detune, feedback and pitch EG levels are rough mappings. The
category is guessed from the name.

Sources: DX7 Operating Manual, MIDI Data Format (voice parameters and ranges, 32-voice bulk) and p.13
(LFO waves); SEQTRAK Data List p.161 (algorithms). The manual does not show how the 4096 bytes pack the
voices; the standard 128-byte cartridge layout is used and is unconfirmed.

## Load/save checks

On the debug page: one-click tests for the load and save routines. Run them in order and use **Copy report** to send the result.

| Check | What it does | Expected |
|---|---|---|
| 1. Round trip | Reads the track, changes the volume by one step, sends it, reads it again, then sends the original back. | PASS: all blocks match the changed sound. |
| 2. Init to track | Sends a new init patch to the track and reads it back. | PASS, or a list of what the SEQTRAK changed. |
| 3. Read user slot | Dumps the chosen user slot. | INFO: the name and blocks, or "no blocks" for an empty slot. |
| 4. Store and verify | Stores the patch in the editor, renamed "CHK hh:mm:ss", to the chosen slot (overwrites it, asks first), dumps the slot and compares. | PASS. |

Then, by hand: power the SEQTRAK off and on, and run check 3 on the same slot. The sound should still be there.

Findings from the first hardware test (2026-12-16) are built in:

- **Checksum.** The SEQTRAK's bulk checksum covers the model ID, address and data, but not the byte count.
  Bulk sets with any other checksum are ignored, while single parameter changes (no checksum) still work.
- **Names** are UTF-8 packed 8-to-7: a byte with the top bits, then 7 bytes ("hats08" = `00 68 61 74 73 30 38 00`).
- **Arpeggiator block in user slots:** a slot holding a drum sound had none, one holding a synth sound had one (at
  part 0). It is sent when the sound has one; the setting "Arpeggiator in user store" can leave it out.
- **FM sounds have an LFO block** (`31 49 00` on the DX track), although the Data List lists it for the other
  tracks only. The editor adds it for FM sounds (`applyHardwareOverrides` in `synths/seqtrak/driver.js`).
- **FM blocks in user memory** keep their fixed addresses (`48 09 00`, `49 o9 00`); storing and reading back works.
- **Reserved bytes** are kept by the SEQTRAK at its own values, and byte `0x65` of the name block changes with the
  sound (likely a sound type; unconfirmed). The checks list these as information, not failures.
- **Format Version** read from the SEQTRAK: `01 01 00 00`. It is reused when sending.

Checks 1 and 4 change something before sending (volume, or a "CHK hh:mm:ss" name), so a PASS proves the SEQTRAK
accepted the data.

FM blocks in user memory keep their fixed addresses (spec GAPS #34, resolved on hardware).

More findings from the hardware tests:

- **Category bytes.** Bytes `0x66` and `0x67` of the name block are reserved in the Data List, but the SEQTRAK
  files a stored sound by them: `0x66` is the group (0 drum, 1 synth, 2 DX) and `0x67` the Sound List category,
  counted from 0 ("Round Saw Phase_edit01" = `01 05`, Synth / Pad). Byte `0x65` (type: 1 drum, 2 synth, 3 drum kit,
  4 DX) is rewritten by the SEQTRAK from them. An init sound stored with `00 00` was filed as drum / Kick. New
  sounds now get their track's group and first category, and the Patch panel has **Group** and **Category** fields.
- **Drum sounds and drum kits** are ordinary AWM2 sounds. A DrumKit (track type 2 of a drum track) puts one element
  on each Synth key, C3 to F#3; the element pages show the key.
- **Receipt.** After every bulk set the SEQTRAK sends a short bulk at `01 20 00` that repeats the footer address.

## Experiments

On the debug page: hardware tests for readings that the SEQTRAK documents leave open and that come from other official Yamaha
documents (reface DX Data List and Reference Manual, MODX+ Data List, Synthesizer Parameter Manual) or from earlier
SEQTRAK dumps. Each row names its hypothesis and source. Results go into the same report as the checks.

| Kind | What happens |
|---|---|
| auto (T1, T6, T8, P5) | The editor sends values, reads them back and prints PASS or FAIL. Original values are put back. |
| listen (T2-T5, T7, P6) | Each button sends a prepared sound to the track. Play it, then press **As expected** or **Not as expected**. |
| info (T9, P2, P7) | The editor reads user slots and prints raw bytes for comparison. |

Most experiments only change a track's sound. **P5** stores the drum kit in the editor and **P6** an init sound
filed as Synth / Pad, both to the chosen slot; both ask first.

Where a value has a reading from another synth (DX LFO wave names, pitch EG in semitones, XA Control 5-7, pitch key
follow in percent), the editor shows it marked "(reface DX, unconfirmed)" or "(MODX, unconfirmed)". The setting
**Show readings from other Yamaha synths** turns this off. The spec in seqtrak-editor changes only after a test
passes.
