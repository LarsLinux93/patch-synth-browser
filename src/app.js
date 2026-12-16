// app.js — the editor page. Knows nothing about a specific synth: everything
// synth-specific comes from the driver (see DRIVERS.md).

import { Midi } from './midi.js';
import { SYNTHS } from './synths.js';

const $ = (id) => document.getElementById(id);
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...kids.filter((k) => k !== null && k !== undefined));
  return e;
}
const hex = (bytes) => bytes.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');

const state = { driver: null, midi: null, patch: null, page: null, changed: new Set() };

// ---------- status and log ----------
function status(text, bad = false) {
  $('status').textContent = text;
  $('status').className = bad ? 'bad' : '';
}

function log(dir, what) {
  const arrow = { in: '<-', out: '->' }[dir] || '--';
  const box = $('log');
  box.append(`${new Date().toLocaleTimeString()} ${arrow} ${Array.isArray(what) ? hex(what) : what}\n`);
  while (box.childNodes.length > 500) box.firstChild.remove();
  box.scrollTop = box.scrollHeight;
}

function showNotes(notes) {
  $('notes').replaceChildren(...notes.map((n) => el('li', {}, n)));
}

// ---------- MIDI ----------
const io = {
  send: (bytes) => state.midi.send(bytes),
  sendAll: (list) => state.midi.sendAll(list),
  collect: (isLast, opts) => state.midi.collect(isLast, opts),
};

function midiReady() {
  if (state.midi && state.midi.ready) return true;
  status('Enable MIDI and pick the synth\'s input and output first.', true);
  return false;
}

async function enableMidi() {
  try {
    state.midi = await new Midi(log).open();
  } catch (e) {
    status(e.message, true);
    return;
  }
  state.midi.onPortsChanged = fillPorts;
  state.midi.listeners.add((bytes) => {
    const text = state.driver && state.driver.describeIncoming(bytes);
    if (text) log('note', text);
  });
  fillPorts();
}

function fillPorts() {
  const { inputs, outputs } = state.midi.ports();
  const fill = (sel, ports) => {
    const prev = sel.value;
    sel.replaceChildren(el('option', { value: '' }, '(none)'), ...ports.map((p) => el('option', { value: p.id }, p.name)));
    const guess = ports.find((p) => state.driver.portHint.test(p.name));
    sel.value = ports.some((p) => p.id === prev) ? prev : guess ? guess.id : '';
  };
  fill($('midi-in'), inputs);
  fill($('midi-out'), outputs);
  usePorts();
}

function usePorts() {
  state.midi.use($('midi-in').value, $('midi-out').value);
  status(state.midi.ready ? `Connected to ${state.midi.output.name}.` : 'Pick the synth\'s MIDI input and output.', !state.midi.ready);
}

// ---------- patch loading ----------
function target() {
  return Number($('target').value);
}

function loadPatch(patch, notes) {
  state.patch = patch;
  state.changed.clear();
  state.page = null;
  $('patch').hidden = false;
  $('name').value = state.driver.getName(patch);
  $('describe').textContent = state.driver.describe(patch);
  renderFields();
  showNotes(notes);
  render();
}

async function readFromSynth() {
  if (!midiReady()) return;
  status('Reading…');
  try {
    const { patch, notes } = await state.driver.readPatch(io, target());
    loadPatch(patch, notes);
    status(`Read "${state.driver.getName(patch)}".`);
  } catch (e) {
    status(e.message, true);
  }
}

function newInit() {
  loadPatch(state.driver.newPatch(target()), ['New patch from the documented defaults. Nothing has been sent yet.']);
}

function loadSyx(bytes, source) {
  try {
    const { patch, notes } = state.driver.fromSyx(bytes, target());
    loadPatch(patch, [`Loaded from ${source}.`, ...notes]);
  } catch (e) {
    status(e.message, true);
  }
}

// ---------- bank import (optional driver member importBank) ----------
const bankImport = { items: [], stop: false };

function showBank(bank, source) {
  bankImport.items = bank.items;
  $('bank-import').hidden = false;
  $('bank-title').textContent = `${bank.title} from ${source}: ${bank.items.length} sounds.`;
  $('bank-notes').replaceChildren(...bank.notes.map((n) => el('li', {}, n)));
  $('bank-table').replaceChildren();
  $('bank-store-bank').replaceChildren(...state.driver.store.banks.map((b) => el('option', { value: b.value }, b.label)));
  renderBankTable();
  status(`Imported ${bank.items.length} sounds from ${source}. See "Imported bank".`);
}

function bankSelection() {
  return bankImport.items.filter((it) => $(`bank-pick-${it.index}`)?.checked);
}

function renderBankTable() {
  const first = Math.max(1, Number($('bank-first').value) || 1);
  const picked = new Set(bankSelection().map((it) => it.index));
  const fresh = !$('bank-table').rows.length;
  let slot = first;
  $('bank-table').replaceChildren(
    el('tr', {}, el('th', {}, ''), el('th', {}, '#'), el('th', {}, 'Name'), el('th', {}, 'Category'), el('th', {}, 'Slot'), el('th', {}, 'Conversion'), el('th', {}, ''), el('th', {}, 'Result')),
    ...bankImport.items.map((it) => {
      const on = fresh || picked.has(it.index);
      const box = el('input', { type: 'checkbox', id: `bank-pick-${it.index}`, checked: on, onchange: renderBankTable });
      const to = on ? slot++ : null;
      return el('tr', {},
        el('td', {}, box), el('td', {}, String(it.index)), el('td', {}, it.name), el('td', {}, it.category),
        el('td', {}, to ? String(to) : ''), el('td', {}, el('small', {}, it.info)),
        el('td', {}, el('button', { onclick: () => loadPatch(state.driver.clone(it.patch), [`Opened ${it.name} from the imported bank. Send it to its track to listen; nothing is stored yet.`, it.info]) }, 'Open')),
        el('td', { id: `bank-result-${it.index}` }, ''));
    }));
}

async function storeBank() {
  if (!midiReady()) return;
  const items = bankSelection();
  if (!items.length) { status('Select at least one sound to store.', true); return; }
  const bank = Number($('bank-store-bank').value);
  const bankName = $('bank-store-bank').selectedOptions[0].textContent;
  const first = Math.max(1, Number($('bank-first').value) || 1);
  const last = first + items.length - 1;
  if (last > state.driver.store.slots) { status(`${items.length} sounds from slot ${first} would end at slot ${last}; the last slot is ${state.driver.store.slots}.`, true); return; }
  if (!confirm(`Overwrite ${bankName}, slots ${first} to ${last}, with ${items.length} imported sounds?\n\nWhat is stored in those slots now will be lost.`)) return;
  bankImport.stop = false;
  $('bank-stop').disabled = false;
  $('bank-store').disabled = true;
  let done = 0, noReceipt = 0, failed = 0;
  try {
    for (const [i, it] of items.entries()) {
      if (bankImport.stop) break;
      const slot = first + i;
      $('bank-status').textContent = `Storing ${i + 1} of ${items.length}: "${it.name}" to slot ${slot}…`;
      let result = { ok: null, note: 'sent' };
      if (state.driver.storeWithReceipt) result = await state.driver.storeWithReceipt(io, it.patch, bank, slot);
      else await io.sendAll(state.driver.storeMessages(it.patch, bank, slot));
      if (result.ok === false) failed++;
      if (result.ok === null) noReceipt++;
      done++;
      $(`bank-result-${it.index}`).textContent = `slot ${slot}: ${result.note}`;
    }
  } catch (e) {
    status(e.message, true);
  } finally {
    $('bank-stop').disabled = true;
    $('bank-store').disabled = false;
  }
  const extra = [failed && `${failed} reported an error`, noReceipt && `${noReceipt} without a receipt`].filter(Boolean).join(', ');
  $('bank-status').textContent = `Stored ${done} of ${items.length} to ${bankName} from slot ${first}${extra ? ` (${extra})` : ''}.`;
  status($('bank-status').textContent, Boolean(failed));
}

// ---------- sending ----------
async function sendPatch() {
  if (!midiReady()) return;
  const msgs = state.driver.sendMessages(state.patch);
  await io.sendAll(msgs);
  status(`Sent ${msgs.length} messages. Read the track back to check what arrived.`);
}

async function storePatch() {
  if (!midiReady()) return;
  const bank = Number($('bank').value);
  const slot = Math.min(state.driver.store.slots, Math.max(1, Number($('slot').value) || 1));
  const bankName = $('bank').selectedOptions[0].textContent;
  const name = state.driver.getName(state.patch);
  if (!confirm(`Overwrite ${bankName}, slot ${slot} on the synth with "${name}"?\n\nWhat is stored there now will be lost.`)) return;
  const msgs = state.driver.storeMessages(state.patch, bank, slot);
  await io.sendAll(msgs);
  status(`Stored "${name}" to ${bankName} slot ${slot}. ${state.driver.storedNote(state.patch, bank, slot)}`);
}

function liveSend(messages) {
  if ($('live').checked && state.midi && state.midi.ready) for (const m of messages) state.midi.send(m);
}

function exportSyx() {
  const blob = new Blob([state.driver.toSyx(state.patch)], { type: 'application/octet-stream' });
  const a = el('a', { href: URL.createObjectURL(blob), download: `${(state.driver.getName(state.patch) || 'patch').trim().replace(/[^\w-]+/g, '_')}.syx` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// Share link (idea from Synthmata): the whole .syx in the URL, base64url-encoded.
function toBase64Url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function fromBase64Url(text) {
  const s = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

async function copyShareLink() {
  const url = new URL(location.href);
  url.searchParams.set('synth', state.driver.id);
  url.searchParams.set('p', toBase64Url(state.driver.toSyx(state.patch)));
  try {
    await navigator.clipboard.writeText(url.href);
    status('Share link copied.');
  } catch {
    prompt('Copy this link:', url.href);
  }
}

// ---------- front panel ----------
function render() {
  const pages = state.driver.pages(state.patch);
  if (!pages.some((p) => p.id === state.page)) state.page = pages[0].id;
  $('pages').replaceChildren(...pages.map((p) =>
    el('button', { 'aria-current': p.id === state.page ? 'page' : null, onclick: () => { state.page = p.id; render(); } }, p.title)));
  const page = pages.find((p) => p.id === state.page);
  $('panel').replaceChildren(...page.sections.map((s) =>
    el('section', { class: 'section' },
      el('h2', {}, `${s.title} `, el('small', {}, s.info)),
      el('div', { class: 'groups' }, ...s.groups.map((g) =>
        el('fieldset', {}, el('legend', {}, g.title), ...g.controls.map(renderControl)))))));
}

function renderControl(c) {
  const out = el('output');
  const show = (v) => { out.textContent = c.format(v); out.title = `raw ${Array.isArray(v) ? v.join(' ') : v}`; };
  const row = el('label', { class: `control${c.available ? '' : ' na'}${state.changed.has(c.key) ? ' changed' : ''}`, title: c.title });
  // Live edit sends at most one message per 40 ms while a slider moves.
  let pending;
  let applied;
  let timer = null;
  const apply = (v) => {
    applied = v;
    const { messages, relayout } = c.set(v);
    state.changed.add(c.key);
    row.classList.add('changed');
    liveSend(messages);
    return relayout;
  };
  const tick = () => {
    timer = null;
    if (pending !== applied) { apply(pending); timer = setTimeout(tick, 40); }
  };
  const moving = (v) => {
    pending = v;
    show(v);
    if (timer) return;
    apply(v);
    timer = setTimeout(tick, 40);
  };
  const done = (v) => {
    clearTimeout(timer);
    timer = null;
    pending = v;
    show(v);
    if (apply(v)) render();
  };
  const value = c.get();
  let input;
  if (c.kind === 'select') {
    input = el('select', { onchange: () => done(c.options[input.selectedIndex].value) },
      ...c.options.map((o) => el('option', {}, o.label)));
    const i = c.options.findIndex((o) => JSON.stringify(o.value) === JSON.stringify(value));
    if (i >= 0) input.selectedIndex = i;
    else { input.prepend(el('option', {}, `(unlisted ${value})`)); input.selectedIndex = 0; c.options.unshift({ value }); }
  } else {
    input = el('input', { type: 'range', min: c.min, max: c.max, value,
      oninput: () => moving(Number(input.value)),
      onchange: () => done(Number(input.value)) });
  }
  show(value);
  // A select shows its value itself; the output only adds the raw number as a tooltip.
  row.append(el('span', {}, c.label), input);
  if (c.kind !== 'select') row.append(out);
  return row;
}

// ---------- browser ----------
const browse = { abort: null, items: [] };

function browseBanks() {
  $('browse-bank').replaceChildren(...state.driver.browseBanks(target()).map((b) => el('option', { value: b.value }, b.label)));
  const cats = state.driver.browseCategories ? state.driver.browseCategories(target()) : [];
  $('browse-category').replaceChildren(el('option', { value: '' }, 'All categories'), ...cats.map((c, i) => el('option', { value: c.toLowerCase() }, `${i + 1} ${c}`)));
}

async function listBank() {
  const bank = $('browse-bank').value;
  const isUser = bank.startsWith('user:');
  if (isUser && !midiReady()) return;
  browse.items = [];
  browse.abort = { aborted: false };
  $('browse-stop').disabled = false;
  $('browse-list').disabled = true;
  $('browse-table').replaceChildren(el('tr', {}, el('th', {}, isUser ? 'Slot' : 'No.'), el('th', {}, 'Name'), el('th', {}, 'Category'), el('th', {}, 'Engine'), el('th', {}, ''), el('th', {}, '')));
  const from = Number($('browse-from').value) || 1;
  const to = Number($('browse-to').value) || 128;
  try {
    await state.driver.listBank(io, bank, {
      from, to, signal: browse.abort,
      onItem: (item) => {
        browse.items.push(item);
        $('browse-status').textContent = isUser ? `slot ${item.slot} of ${to}` : `${browse.items.length} sounds`;
        $('browse-table').append(browseRow(bank, item));
      },
    });
  } finally {
    $('browse-stop').disabled = true;
    $('browse-list').disabled = false;
    $('browse-status').textContent = `${browse.items.length} listed${browse.abort.aborted ? ' (stopped)' : ''}.`;
    filterBrowse();
  }
}

function browseRow(bank, item) {
  const open = item.bulks && !item.empty
    ? el('button', { title: 'Open the sound read from this slot in the editor. Nothing is sent.', onclick: () => {
      loadPatch(state.driver.patchFromItem(item, target()), [`Opened ${$('browse-bank').selectedOptions[0].textContent} slot ${item.slot}.`, ...item.notes]);
    } }, 'Open')
    : null;
  const play = item.empty ? null : el('button', {
    title: 'Select this sound on the track (Bank Select + Program Change), then read the track into the editor.',
    onclick: () => playItem(bank, item),
  }, 'Load on track');
  return el('tr', { 'data-name': (item.name || '').toLowerCase(), 'data-category': (item.category || '').toLowerCase() },
    el('td', {}, String(item.slot)),
    el('td', { title: (item.notes || []).join('\n') }, item.empty ? '(empty)' : `${item.name}${item.uncertain ? ' (may be empty)' : ''}`),
    el('td', {}, item.empty ? '' : `${item.group && item.group !== 'Drum' && item.group !== 'Synth' ? `${item.group} / ` : ''}${item.category || ''}`),
    el('td', {}, item.engine || ''),
    el('td', {}, open || ''), el('td', {}, play || ''));
}

async function playItem(bank, item) {
  if (!midiReady()) return;
  for (const m of state.driver.selectMessages(target(), bank, item)) state.midi.send(m);
  await new Promise((r) => setTimeout(r, 500));
  await readFromSynth();
}

function filterBrowse() {
  const f = $('browse-filter').value.trim().toLowerCase();
  const cat = $('browse-category').value;
  for (const row of $('browse-table').querySelectorAll('tr[data-name]')) {
    row.hidden = (Boolean(f) && !row.dataset.name.includes(f)) || (Boolean(cat) && row.dataset.category !== cat);
  }
}

// ---------- checks ----------
function renderChecks() {
  $('check-bank').replaceChildren(...state.driver.store.banks.map((b) => el('option', { value: b.value }, b.label)));
  $('check-bank').value = state.driver.store.banks.at(-1).value;
  $('check-buttons').replaceChildren(...state.driver.checks.map((c) =>
    el('button', { title: c.title, onclick: () => runCheck(c) }, c.label)));
}

async function runCheck(c) {
  if (!midiReady()) return;
  const report = $('check-report');
  if (c.needsPatch && !state.patch) {
    const msg = `${c.label} needs a patch in the editor: read one from the synth, create an init patch, or open one from the browser, then run it again.`;
    report.append(`== ${c.label} · ${new Date().toLocaleString()}\nNOT RUN\n${msg}\n\n`);
    status(msg, true);
    return;
  }
  report.append(`== ${c.label} · ${new Date().toLocaleString()}\n`);
  status(`Running ${c.label}…`);
  try {
    const { ok, lines } = await c.run(io, {
      target: target(),
      bank: Number($('check-bank').value),
      slot: Math.min(state.driver.store.slots, Math.max(1, Number($('check-slot').value) || 1)),
      patch: state.patch,
      confirm: (text) => confirm(text),
    });
    const verdict = ok === null ? 'INFO' : ok ? 'PASS' : 'FAIL';
    report.append(`${verdict}\n${lines.join('\n')}\n\n`);
    status(`${c.label}: ${verdict.toLowerCase()}, see the report.`, ok === false);
  } catch (e) {
    report.append(`ERROR ${e.message}\n\n`);
    status(`${c.label}: ${e.message}`, true);
  }
}

// ---------- extra patch fields (optional driver member) ----------
function renderFields() {
  $('store-category').textContent = state.driver.storeHint ? state.driver.storeHint(state.patch) : '';
  const fields = state.driver.patchFields ? state.driver.patchFields(state.patch) : [];
  $('fields').replaceChildren(...fields.map((f) => {
    const input = el('select', {
      onchange: () => {
        f.set(input.value);
        $('describe').textContent = state.driver.describe(state.patch);
        renderFields(); // a field may change the options of another
      },
    }, ...f.options.map((o) => el('option', { value: o.value }, o.label)));
    input.value = f.get();
    return el('label', { title: f.title }, `${f.label} `, input);
  }));
}

// ---------- experiments (optional driver member) ----------
function checkContext() {
  return {
    target: target(),
    bank: Number($('check-bank').value),
    slot: Math.min(state.driver.store.slots, Math.max(1, Number($('check-slot').value) || 1)),
    patch: state.patch,
    confirm: (text) => confirm(text),
  };
}

function reportLine(text) {
  $('check-report').append(`${text}\n`);
}

function renderExperiments() {
  const list = state.driver.experiments || [];
  $('experiments').hidden = !list.length;
  $('experiment-table').replaceChildren(
    el('tr', {}, el('th', {}, 'Test'), el('th', {}, 'Hypothesis and source'), el('th', {}, 'What to do / expect'), el('th', {}, 'Run')),
    ...list.map((x) => {
      const buttons = [];
      if (x.run) buttons.push(el('button', { onclick: () => runExperiment(x) }, x.stores ? 'Store both…' : x.kind === 'info' ? 'Read' : 'Run'));
      for (const v of x.variants || []) {
        buttons.push(el('button', {
          onclick: async () => {
            if (!midiReady()) return;
            try {
              const what = await v.run(state.driver, io, checkContext());
              reportLine(`${x.id}: ${what}`);
              status(`${x.id}: ${what}. Listen now.`);
            } catch (e) { status(`${x.id}: ${e.message}`, true); }
          },
        }, v.label));
      }
      if (x.kind === 'listen') {
        for (const [label, verdict] of [['As expected', 'PASS'], ['Not as expected', 'FAIL']]) {
          buttons.push(el('button', {
            onclick: () => {
              const note = prompt(`${x.id} ${verdict}: anything to add? (optional)`) || '';
              reportLine(`== ${x.label} · ${new Date().toLocaleString()}\n${verdict} (heard)\nHypothesis: ${x.hypothesis}\nSource: ${x.source}${note ? `\nNote: ${note}` : ''}\n`);
              status(`${x.id} marked ${verdict}.`);
            },
          }, label));
        }
      }
      return el('tr', {},
        el('td', {}, el('strong', {}, x.label), el('br'), el('small', {}, `${x.kind} · ${x.track}`)),
        el('td', {}, x.hypothesis, el('br'), el('small', {}, x.source)),
        el('td', {}, x.expect),
        el('td', {}, ...buttons.flatMap((b) => [b, ' '])));
    }));
}

async function runExperiment(x) {
  if (!midiReady()) return;
  if (x.needsPatch && !state.patch) {
    status(`${x.id} needs a patch in the editor first.`, true);
    reportLine(`== ${x.label} · ${new Date().toLocaleString()}\nNOT RUN\nNo patch in the editor.\n`);
    return;
  }
  status(`Running ${x.id}…`);
  try {
    const { ok, lines } = await x.run(io, checkContext());
    const verdict = ok === null ? 'INFO' : ok ? 'PASS' : 'FAIL';
    reportLine(`== ${x.label} · ${new Date().toLocaleString()}\n${verdict}\nHypothesis: ${x.hypothesis}\nSource: ${x.source}\n${lines.join('\n')}\n`);
    status(`${x.id}: ${verdict.toLowerCase()}, see the report.`, ok === false);
  } catch (e) {
    reportLine(`== ${x.label}\nERROR ${e.message}\n`);
    status(`${x.id}: ${e.message}`, true);
  }
}

// ---------- start ----------
function renderSettings() {
  const d = state.driver;
  $('settings').replaceChildren(...Object.values(d.settings).map((s) => {
    let input;
    if (s.type === 'select') {
      input = el('select', { onchange: () => { s.value = input.value; } }, ...s.options.map((o) => el('option', { value: o.value }, o.label)));
      input.value = s.value;
    } else if (s.type === 'checkbox') {
      input = el('input', { type: 'checkbox', checked: s.value, onchange: () => { s.value = input.checked; if (state.patch) render(); } });
    } else {
      input = el('input', { type: 'number', min: s.min, max: s.max, value: s.value, size: 4, onchange: () => { s.value = Number(input.value); } });
    }
    return el('label', { title: s.title }, `${s.label} `, input);
  }));
  $('utilities').replaceChildren(...d.utilities.map((u) =>
    el('button', { title: u.title, onclick: () => midiReady() && u.run(io) }, u.label)));
  $('target').replaceChildren(...d.targets.map((t) => el('option', { value: t.value }, t.label)));
  $('target').value = d.defaultTarget;
  $('bank').replaceChildren(...d.store.banks.map((b) => el('option', { value: b.value }, b.label)));
  $('slot').max = d.store.slots;
}

async function start() {
  const params = new URLSearchParams(location.search);
  const synthId = SYNTHS[params.get('synth')] ? params.get('synth') : Object.keys(SYNTHS)[0];
  $('synth').replaceChildren(...Object.entries(SYNTHS).map(([id, s]) => el('option', { value: id }, s.name)));
  $('synth').value = synthId;
  $('synth').onchange = () => { location.search = `?synth=${$('synth').value}`; };
  try {
    // ?spec=URL loads the synth's spec from elsewhere, e.g. a local checkout.
    state.driver = await SYNTHS[synthId].load(params.get('spec') ? { specBase: params.get('spec') } : {});
  } catch (e) {
    status(`Could not load the ${synthId} spec: ${e.message}`, true);
    return;
  }
  renderSettings();
  browseBanks();
  renderChecks();
  renderExperiments();
  $('midi-on').onclick = enableMidi;
  $('midi-in').onchange = usePorts;
  $('midi-out').onchange = usePorts;
  $('read').onclick = readFromSynth;
  $('init').onclick = newInit;
  $('import').onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    const bytes = new Uint8Array(await f.arrayBuffer());
    const bank = state.driver.importBank ? state.driver.importBank(bytes) : null;
    if (bank) showBank(bank, f.name);
    else loadSyx(bytes, f.name);
  };
  $('name').onchange = () => liveSend(state.driver.setName(state.patch, $('name').value));
  $('send').onclick = sendPatch;
  $('store').onclick = storePatch;
  $('bank-store').onclick = storeBank;
  $('bank-stop').onclick = () => { bankImport.stop = true; };
  $('bank-first').oninput = renderBankTable;
  $('bank-all').onclick = () => { bankImport.items.forEach((it) => { $(`bank-pick-${it.index}`).checked = true; }); renderBankTable(); };
  $('bank-none').onclick = () => { bankImport.items.forEach((it) => { $(`bank-pick-${it.index}`).checked = false; }); renderBankTable(); };
  $('export').onclick = exportSyx;
  $('share').onclick = copyShareLink;
  $('log-clear').onclick = () => $('log').replaceChildren();
  $('target').addEventListener('change', browseBanks);
  $('browse-list').onclick = listBank;
  $('browse-stop').onclick = () => { browse.abort.aborted = true; };
  $('browse-filter').oninput = filterBrowse;
  $('browse-category').onchange = filterBrowse;
  $('check-copy').onclick = async () => {
    try { await navigator.clipboard.writeText($('check-report').textContent); status('Report copied.'); } catch { status('Select the report text and copy it by hand.', true); }
  };
  $('check-clear').onclick = () => $('check-report').replaceChildren();
  status(Midi.supported() ? 'Ready. Enable MIDI to connect.' : 'This browser has no Web MIDI. Use Firefox 108+ or a Chromium browser.', !Midi.supported());
  if (params.get('p')) loadSyx(fromBase64Url(params.get('p')), 'the link');
}

start();
