# patch-synth-browser

A plain patch editor for hardware synths, in the browser, over MIDI System Exclusive.

- **One page, no build step, no dependencies.** HTML, a few lines of CSS and plain JavaScript modules.
- **Brutalist on purpose.** Browser-default controls in bordered groups, laid out like a front panel.
- **Works in Firefox 108+ and Chromium browsers** (Chrome, Edge, Opera).
- **One folder per synth.** Each synth is a driver that reads its own JSON specification.
  The first one is the Yamaha SEQTRAK (AWM2 and FM sounds), driven by the SysEx spec in
  [seqtrak-editor](https://github.com/LarsLinux93/seqtrak-editor).

The front-panel idea (grouped sliders, a setup panel, patch share links) comes from
[Synthmata](https://github.com/synthmata/synthmata.github.io). No Synthmata code is used.

## Use it

Web MIDI with SysEx needs the page on `https://` or `http://localhost`. To run it locally, serve this folder:

```sh
python3 -m http.server 8000
# open http://localhost:8000/
```

Then:

1. **Connect.** Plug in the synth, click **Enable MIDI** and allow MIDI access.
   Firefox asks you to install a small "site permission" add-on that it makes itself; accept it.
   Pick the synth's input and output.
2. **Load a patch.** Pick a track, then either **Read from synth** (the sound the track plays now) or
   **New init patch** (all documented defaults). You can also import a `.syx` file or open a share link.
3. **Edit.** With **Live edit** on, every change is sent at once. **Send patch to track** sends the whole patch.
4. **Keep it.** **Export .syx** saves a file, **Copy share link** puts the whole patch in a URL, and
   **Store…** writes it to a user slot on the synth. Storing overwrites that slot, so the page asks first.

Each control's tooltip shows the parameter's id, address offset, range and default. Struck-through names
are parameters the synth's documentation marks as unused on this track type.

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
| `index.html`, `style.css` | The page. |
| `src/app.js` | Page logic. Knows nothing about any particular synth. |
| `src/midi.js` | Web MIDI: open with SysEx, ports, send, collect replies. |
| `src/synths.js` | The list of synths. |
| `synths/seqtrak/` | The SEQTRAK driver: `driver.js`, `layout.json` (front-panel grouping), and the SysEx codec and patch model. |
| `DRIVERS.md` | How to add a synth. |

## SEQTRAK: what still needs a real device

The official documents leave some protocol details open (seqtrak-editor `spec/GAPS.md`). On first use, please check:

- Does **Identity request** get a reply? If reads get no answer, try other **Device no.** values (GAPS #1).
- After **Read from synth**, the notes say which **checksum** mode matched. Set that mode before sending.
- Do the 4 **Format Version** bytes appear in the notes (GAPS #2)?
- Is element 1's **wave number** the wave you expect, or the one before it (GAPS #10)?
- **Store** an FM patch to a spare slot and load it on the SEQTRAK. Do the operator settings come along (GAPS #5)?
- **Turn on SysEx transmit**, then turn a knob on the SEQTRAK. Its parameter change should show in the MIDI log.
