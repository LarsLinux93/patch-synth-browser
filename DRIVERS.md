# Adding a synth

A synth is a folder under `synths/` with a module that exports `createDriver(opts)`. Register it in
`src/synths.js`. The page (`src/app.js`) only uses the driver object described here, so nothing
outside the synth's folder has to change.

Keep the synth's knowledge in data where you can: the SEQTRAK driver reads addresses, sizes, ranges,
defaults and value names from a JSON spec, and its front-panel grouping from `layout.json`.

## The driver object

| Member | What the page does with it |
|---|---|
| `id`, `name` | Shown in the synth picker; `id` selects it in the URL (`?synth=`). |
| `portHint` | RegExp used to pre-select the synth's MIDI ports by name. |
| `targets`, `defaultTarget` | Choices for "Track" (`[{value, label}]`): where a patch is read from and sent to. |
| `settings` | `{key: {label, type: 'number'\|'select'\|'checkbox', value, min?, max?, options?, title?}}`. The page edits `value` in place. |
| `utilities` | Extra buttons: `[{label, title, run(io)}]`. |
| `store` | `{banks: [{value, label}], slots: n}` for "Store to". |
| `newPatch(target)` | Returns a patch at the documented defaults. |
| `readPatch(io, target)` | Async. Requests the patch from the synth; returns `{patch, notes}`. |
| `sendMessages(patch)` | SysEx messages that load the patch into its target. |
| `storeMessages(patch, bank, slot)` | SysEx messages that store it to a user slot. |
| `storedNote(patch, bank, slot)` | Text shown after storing. |
| `toSyx(patch)`, `fromSyx(bytes, target)` | `.syx` export, and import returning `{patch, notes}`. |
| `getName(patch)`, `setName(patch, name)` | `setName` returns the live-edit messages. |
| `describe(patch)` | One line about the patch. |
| `describeIncoming(bytes)` | Text for the log about unrequested SysEx, or `null`. |
| `pages(patch)` | The front panel, see below. |

Optional, for the browser and the checks:

| Member | What the page does with it |
|---|---|
| `browseBanks(target)` | Banks for the "Browse sounds" list: `[{value, label}]`. |
| `listBank(io, bank, {from, to, onItem, signal})` | Calls `onItem({slot, name, empty?, category?, engine?, bulks?, notes?})` per entry. Stops when `signal.aborted`. |
| `patchFromItem(item, target)` | "Open": a patch from an entry that was read from the synth. |
| `selectMessages(target, bank, item)` | "Load on track": MIDI messages that select the entry; the page then calls `readPatch`. |
| `checks` | `[{id, label, title, needsPatch?, run(io, ctx)}]`; `run` resolves with `{ok: true \| false \| null, lines}` (`null` = information only). `ctx = {target, bank, slot, patch, confirm(text)}`. |
| `experiments` | Hardware tests for unconfirmed readings: `[{id, label, kind: 'auto' \| 'listen' \| 'info', track, hypothesis, source, expect, needsPatch?, stores?, run?(io, ctx), variants?: [{label, run(driver, io, ctx)}]}]`. `run` resolves like a check. A variant sends something to listen to and resolves with a line for the report; `listen` rows get "As expected" / "Not as expected" buttons. |
| `patchFields(patch)` | Extra fields for the Patch panel: `[{label, title, options: [{value, label}], get(), set(value)}]`. The page asks again after each change, so one field can change the options of another. |
| `storeHint(patch)` | A line shown next to the Store button, e.g. where the synth will file the patch. |
| `browseCategories(target)` | Category names for the browser's Category filter; list entries carry `category`. |
| `importBank(bytes)` | Called first on "Import .syx": a bank file in another format, converted to this synth's patches, as `{title, notes, items: [{index, name, category, info, patch}]}`; `null` if the file is not one. The page lists the items and can store a selection to consecutive slots. |
| `findFreeSlot(io, {known(bank, slot), onRead(item, bank)})` | "Save as new": resolves with the first free user slot `{bank, slot}` or `null`. `known` returns what the page remembers (`'used'` slots are skipped). |
| `fx` | Effect presets: `{slots: [{id, label}], presets, presetFormat, libraryFormat, read(patch, slot), apply(patch, slot, preset) -> messages, fits(slot, preset), check(preset) -> problems, same(a, b)}`. The page shows the FX strip, keeps the person's presets and track locks in the browser. |
| `storeWithReceipt(io, patch, bank, slot)` | Store and wait for the synth's reply; resolves with `{ok: true \| false \| null, note}` (`null` = no reply). Used for batch stores; without it the page sends `storeMessages`. |

A patch is opaque to the page: only the driver reads or changes it.

`io` is `{send(bytes), sendAll(list), collect(isLast, {idleMs, maxMs})}`. `collect` resolves with the
SysEx messages that arrived until `isLast(bytes)` was true or the synth went quiet.

## Pages, sections, groups, controls

```
pages(patch) -> [{ id, title, column?, sections: [{ title, info, groups: [{ title, controls: [control] }] }] }]

column = { group, index, label, on }   // repeated pages (elements, operators): shown side by side

control = {
  key,              // unique and stable, e.g. "dx_operator|{\"o\":0}|eg_rate_1"
  label, title,     // name and tooltip
  available,        // false: shown struck through (unused on this target)
  kind: 'range' | 'select',
  min, max,         // for 'range'
  options,          // for 'select': [{ value, label }]; value can be any JSON value
  get(),            // current raw value
  set(value),       // stores it; returns { messages, relayout }
  format(value),    // text shown next to the control
}
```

Pages with the same `column.group` are merged into one tab and shown side by side, one column per page;
their sections and groups must line up. `envelope(patch, pageId)` (optional) returns
`{points: [[x, y], ...], sustain}` (0..1) for a small envelope drawing in the column head.

`messages` are sent at once when MIDI is connected. `relayout: true` makes the page rebuild the panel,
for example after an effect type change renames the effect's parameters.
