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

// ---------- start ----------
function renderSettings() {
  const d = state.driver;
  $('settings').replaceChildren(...Object.values(d.settings).map((s) => {
    let input;
    if (s.type === 'select') {
      input = el('select', { onchange: () => { s.value = input.value; } }, ...s.options.map((o) => el('option', { value: o.value }, o.label)));
      input.value = s.value;
    } else if (s.type === 'checkbox') {
      input = el('input', { type: 'checkbox', checked: s.value, onchange: () => { s.value = input.checked; } });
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
  $('midi-on').onclick = enableMidi;
  $('midi-in').onchange = usePorts;
  $('midi-out').onchange = usePorts;
  $('read').onclick = readFromSynth;
  $('init').onclick = newInit;
  $('import').onchange = async (e) => {
    const f = e.target.files[0];
    if (f) loadSyx(new Uint8Array(await f.arrayBuffer()), f.name);
  };
  $('name').onchange = () => liveSend(state.driver.setName(state.patch, $('name').value));
  $('send').onclick = sendPatch;
  $('store').onclick = storePatch;
  $('export').onclick = exportSyx;
  $('share').onclick = copyShareLink;
  $('log-clear').onclick = () => $('log').replaceChildren();
  status(Midi.supported() ? 'Ready. Enable MIDI to connect.' : 'This browser has no Web MIDI. Use Firefox 108+ or a Chromium browser.', !Midi.supported());
  if (params.get('p')) loadSyx(fromBase64Url(params.get('p')), 'the link');
}

start();
