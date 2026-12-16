// debug.js — the debug page: protocol settings, utilities, load/save checks,
// experiments, bank import (e.g. DX7 cartridges) and the MIDI log.
// Uses only the driver interface (see DRIVERS.md).

import { $, el, hex, state, status, io, midiReady, loadDriver, saveSettings, wireTopBar, target } from './common.js';

// ---------- log ----------
state.log = (dir, what) => {
  const arrow = { in: '<-', out: '->' }[dir] || '--';
  const box = $('log');
  box.append(`${new Date().toLocaleTimeString()} ${arrow} ${Array.isArray(what) ? hex(what) : what}\n`);
  while (box.childNodes.length > 500) box.firstChild.remove();
  box.scrollTop = box.scrollHeight;
};

function setPatch(patch, source) {
  state.patch = patch;
  $('patch-name').textContent = `Patch: "${state.driver.getName(patch)}" (${source}) · ${state.driver.describe(patch)}`;
}

// ---------- settings and utilities ----------
function renderSettings() {
  const d = state.driver;
  $('settings').replaceChildren(...Object.values(d.settings).map((s) => {
    let input;
    const changed = (v) => { s.value = v; saveSettings(); };
    if (s.type === 'select') {
      input = el('select', { onchange: () => changed(input.value) }, ...s.options.map((o) => el('option', { value: o.value }, o.label)));
      input.value = s.value;
    } else if (s.type === 'checkbox') {
      input = el('input', { type: 'checkbox', checked: s.value, onchange: () => changed(input.checked) });
    } else {
      input = el('input', { type: 'number', min: s.min, max: s.max, value: s.value, onchange: () => changed(Number(input.value)) });
    }
    return el('label', { title: s.title }, `${s.label} `, input);
  }));
  $('utilities').replaceChildren(...d.utilities.map((u) =>
    el('button', { title: u.title, onclick: () => midiReady() && u.run(io) }, u.label)));
}

// ---------- checks ----------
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

function renderChecks() {
  $('check-bank').replaceChildren(...state.driver.store.banks.map((b) => el('option', { value: b.value }, b.label)));
  $('check-bank').value = state.driver.store.banks.at(-1).value;
  $('check-buttons').replaceChildren(...(state.driver.checks || []).map((c) =>
    el('button', { title: c.title, onclick: () => runCheck(c) }, c.label)));
}

async function runCheck(c) {
  if (!midiReady()) return;
  if (c.needsPatch && !state.patch) {
    const msg = `${c.label} needs a patch: read the track, make an init patch or import one, then run it again.`;
    reportLine(`== ${c.label} · ${new Date().toLocaleString()}\nNOT RUN\n${msg}\n`);
    status(msg, true);
    return;
  }
  reportLine(`== ${c.label} · ${new Date().toLocaleString()}`);
  status(`Running ${c.label}…`);
  try {
    const { ok, lines } = await c.run(io, checkContext());
    const verdict = ok === null ? 'INFO' : ok ? 'PASS' : 'FAIL';
    reportLine(`${verdict}\n${lines.join('\n')}\n`);
    status(`${c.label}: ${verdict.toLowerCase()}, see the report.`, ok === false);
  } catch (e) {
    reportLine(`ERROR ${e.message}\n`);
    status(`${c.label}: ${e.message}`, true);
  }
}

// ---------- experiments ----------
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
    status(`${x.id} needs a patch first.`, true);
    reportLine(`== ${x.label} · ${new Date().toLocaleString()}\nNOT RUN\nNo patch.\n`);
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

// ---------- bank import (optional driver member importBank) ----------
const bankImport = { items: [], stop: false };

function showBank(bank, source) {
  bankImport.items = bank.items;
  $('bank-import').hidden = false;
  $('bank-title').textContent = `${bank.title} from ${source}: ${bank.items.length} sounds.`;
  $('bank-notes').replaceChildren(...bank.notes.map((n) => el('li', {}, n)));
  $('bank-store-bank').replaceChildren(...state.driver.store.banks.map((b) => el('option', { value: b.value }, b.label)));
  $('bank-store-bank').value = state.driver.store.banks.at(-1).value;
  $('bank-table').replaceChildren();
  renderBankTable();
  status(`Imported ${bank.items.length} sounds from ${source}.`);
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
        el('td', {},
          el('button', { title: 'Make this the patch for the checks', onclick: () => setPatch(state.driver.clone(it.patch), 'imported bank') }, 'Use'), ' ',
          el('button', { title: 'Play it on its track (not stored)', onclick: async () => { if (midiReady()) { await io.sendAll(state.driver.sendMessages(it.patch)); status(`Sent "${it.name}" to its track.`); } } }, 'Send')),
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
  let done = 0;
  let noReceipt = 0;
  let failed = 0;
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

// ---------- patch for the checks ----------
async function readTrack() {
  if (!midiReady()) return;
  try {
    const { patch } = await state.driver.readPatch(io, target());
    setPatch(patch, 'read from the track');
    status(`Read "${state.driver.getName(patch)}".`);
  } catch (e) {
    status(e.message, true);
  }
}

async function importFile(e) {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  const bytes = new Uint8Array(await f.arrayBuffer());
  const bank = state.driver.importBank ? state.driver.importBank(bytes) : null;
  if (bank) { showBank(bank, f.name); return; }
  try {
    setPatch(state.driver.fromSyx(bytes, target()).patch, f.name);
    status(`Loaded ${f.name}.`);
  } catch (err) {
    status(err.message, true);
  }
}

// ---------- start ----------
async function start() {
  try {
    await loadDriver();
  } catch (e) {
    status(`Could not load the synth's spec: ${e.message}`, true);
    return;
  }
  wireTopBar();
  renderSettings();
  renderChecks();
  renderExperiments();
  // Unrequested SysEx from the synth, described for the log.
  const describe = (bytes) => { const t = state.driver.describeIncoming(bytes); if (t) state.log('note', t); };
  const connect = $('midi-on').onclick;
  $('midi-on').onclick = async () => { await connect(); if (state.midi) state.midi.listeners.add(describe); };
  $('read').onclick = readTrack;
  $('init').onclick = () => setPatch(state.driver.newPatch(target()), 'init');
  $('import').onchange = importFile;
  $('check-copy').onclick = async () => {
    try { await navigator.clipboard.writeText($('check-report').textContent); status('Report copied.'); } catch { status('Select the report text and copy it by hand.', true); }
  };
  $('check-clear').onclick = () => $('check-report').replaceChildren();
  $('bank-store').onclick = storeBank;
  $('bank-stop').onclick = () => { bankImport.stop = true; };
  $('bank-first').oninput = renderBankTable;
  $('bank-all').onclick = () => { bankImport.items.forEach((it) => { $(`bank-pick-${it.index}`).checked = true; }); renderBankTable(); };
  $('bank-none').onclick = () => { bankImport.items.forEach((it) => { $(`bank-pick-${it.index}`).checked = false; }); renderBankTable(); };
  $('log-clear').onclick = () => $('log').replaceChildren();
}

start();
