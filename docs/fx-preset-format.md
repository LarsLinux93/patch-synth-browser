# SEQTRAK effect preset format (version 1)

An effect preset stores one insertion effect with all its settings, apart from any sound. It is plain JSON,
so any editor (browser, picoTracker, TouchOSC, a DAW script) can read and write it. The values are the raw
numbers of the SEQTRAK's SysEx parameters, so applying a preset needs only the address map and no
conversions.

## One preset

```json
{
  "format": "seqtrak-fx-preset",
  "version": 1,
  "name": "Dub Delay",
  "category": "Delay",
  "notes": "Dark, long echoes that keep repeating.",
  "credit": { "title": "Dub Mixing (Sound On Sound)", "url": "https://www.soundonsound.com/techniques/dub-mixing" },
  "effect": { "name": "ANALOG DELAY RETRO", "msb": 2, "lsb": 96 },
  "params": [
    { "no": 1, "name": "Delay Time", "raw": 98, "display": "362.6ms" },
    { "no": 2, "name": "Feedback Level", "raw": 92, "display": "92" }
  ]
}
```

| Field | Required | Meaning |
|---|---|---|
| `format`, `version` | yes | `"seqtrak-fx-preset"`, `1`. |
| `name` | yes | Shown in menus. Unique within a library. |
| `category` | no | Grouping in menus, e.g. Delay, Lo-Fi, Modulation, Filter, Rhythm. |
| `notes`, `credit` | no | Free text, and where the idea came from (`title`, `url`). |
| `effect.msb`, `effect.lsb` | yes | Effect type, as written to "Insertion A/B Type" (2 bytes). `effect.name` is for people. |
| `params[].no` | yes | Parameter number 1-24 of that type (Data List pp.64-88). |
| `params[].raw` | yes | Value written to "Insertion A/B Parameter <no>" (2 bytes, 7 bits each). |
| `params[].name`, `params[].display` | no | The Data List's name and display text for the value, for people and for checking. |

A preset should list every parameter its effect type uses, so that applying it gives the same sound
whatever was in the slot before. Parameters it leaves out keep their current values.

## Applying a preset to a track

For Insertion A (block `31 2p 00` for part p; see the spec's address map) or Insertion B (`31 3p 00`):

1. Send a Parameter Change for the type (offset 0, 2 bytes: msb, lsb).
2. Send a Parameter Change for each `params[]` entry, at that slot's "Parameter <no>" offset.
3. For Insertion A, switch it on: set bit 0 of "Insertion FX Switch" (offset 0x29 of `31 1p 00`). Insertion
   B is always on.

Both insertion slots take the effect types marked "single" in `spec/tables/effect_types.json`.

A preset belongs to the person, not to a sound: an editor can keep a track's effects "locked" by applying
the same preset again after each sound change. The SEQTRAK itself stores the effects inside each sound.

## A library

A file of presets:

```json
{ "format": "seqtrak-fx-presets", "version": 1, "presets": [ ... ] }
```

The browser editor exports and imports this format (FX strip, "export" / "import"). Its starter presets are in
`synths/seqtrak/fx-presets.json`, built by `tools/build-fx-presets.mjs`.
