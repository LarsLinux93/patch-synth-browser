// app.js — the patch editor page. Knows nothing about a specific synth:
// everything synth-specific comes from the driver (see DRIVERS.md).
// Hardware checks, experiments, protocol settings and bank import are on debug.html.

import { $, el, state, status, io, midiReady, loadDriver, wireTopBar, target, downloadSyx } from './common.js';

const ui = { page: null, changed: new Set(), clip: null, collapsed: new Set() };

// ---------- loading a patch ----------
function loadPatch(patch, notes = []) {
  state.patch = patch;
  ui.changed.clear();
  $('empty').hidden = true;
  $('editor').hidden = false;
  $('name').value = state.driver.getName(patch);
  renderFields();
  $('notes').replaceChildren(...notes.map((n) => el('li', {}, n)));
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
  loadPatch(state.driver.newPatch(target()), ['Init patch from the documented defaults. Press Send to hear it.']);
  status('New init patch. Nothing has been sent yet.');
}

async function importSyx(e) {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  const bytes = new Uint8Array(await f.arrayBuffer());
  if (state.driver.importBank && state.driver.importBank(bytes)) {
    status(`${f.name} is a bank, not a single sound. Banks are imported on the debug page.`, true);
    return;
  }
  try {
    const { patch, notes } = state.driver.fromSyx(bytes, target());
    loadPatch(patch, notes);
    status(`Loaded ${f.name}. Press Send to hear it.`);
  } catch (err) {
    status(err.message, true);
  }
}

// ---------- sending and storing ----------
function liveSend(messages) {
  if (state.midi && state.midi.ready) for (const m of messages) state.midi.send(m);
}

async function sendPatch() {
  if (!state.patch || !midiReady()) return;
  await io.sendAll(state.driver.sendMessages(state.patch));
  status(`Sent "${state.driver.getName(state.patch)}" to the track.`);
}

async function storePatch() {
  if (!midiReady()) return;
  const bank = Number($('bank').value);
  const slot = Math.min(state.driver.store.slots, Math.max(1, Number($('slot').value) || 1));
  const bankName = $('bank').selectedOptions[0].textContent;
  const name = state.driver.getName(state.patch);
  if (!confirm(`Overwrite ${bankName}, slot ${slot} with "${name}"?\n\nWhat is stored there now will be lost.`)) return;
  status(`Storing "${name}"…`);
  if (state.driver.storeWithReceipt) {
    const r = await state.driver.storeWithReceipt(io, state.patch, bank, slot);
    status(`Stored "${name}" to ${bankName} slot ${slot}${r.ok === false ? ` (${r.note})` : ''}.`, r.ok === false);
  } else {
    await io.sendAll(state.driver.storeMessages(state.patch, bank, slot));
    status(`Stored "${name}" to ${bankName} slot ${slot}.`);
  }
}

// ---------- name, group, category (optional driver member patchFields) ----------
function renderFields() {
  $('describe').textContent = state.driver.describe(state.patch);
  $('store-category').textContent = state.driver.storeHint ? state.driver.storeHint(state.patch) : '';
  const fields = state.driver.patchFields ? state.driver.patchFields(state.patch) : [];
  $('fields').replaceChildren(...fields.map((f) => {
    const input = el('select', {
      onchange: () => { f.set(input.value); renderFields(); },
    }, ...f.options.map((o) => el('option', { value: o.value }, o.label)));
    input.value = f.get();
    return el('label', { title: f.title }, `${f.label} `, input);
  }));
}

// ---------- front panel ----------
// Pages that repeat (elements, operators) are merged into one tab and shown side by side.
function tabs(pages) {
  const out = [];
  for (const p of pages) {
    if (!p.column) { out.push({ id: p.id, title: p.title, pages: [p] }); continue; }
    const id = `cols:${p.column.group}`;
    let t = out.find((x) => x.id === id);
    if (!t) out.push(t = { id, title: p.column.group === 'element' ? 'Elements' : 'Operators', pages: [], columns: true });
    t.pages.push(p);
  }
  return out;
}

function render() {
  const all = tabs(state.driver.pages(state.patch));
  if (!all.some((t) => t.id === ui.page)) ui.page = (all.find((t) => t.columns) || all[0]).id;
  $('pages').replaceChildren(...all.map((t) =>
    el('button', { 'aria-current': t.id === ui.page ? 'page' : null, onclick: () => { ui.page = t.id; render(); } }, t.title)));
  const tab = all.find((t) => t.id === ui.page);
  $('panel').replaceChildren(tab.columns ? renderColumns(tab) : renderPage(tab.pages[0]));
}

function renderPage(page) {
  return el('div', {}, ...page.sections.map((s) =>
    el('section', { class: 'section' },
      el('h3', { title: s.info }, s.title),
      el('div', { class: 'groups' }, ...s.groups.map((g) =>
        el('fieldset', {}, el('legend', {}, g.title), ...g.controls.map((c) => renderControl(c, true))))))));
}

const groupKey = (c) => { const [block, , param] = c.key.split('|'); return `${block}|${param}`; };

function renderColumns(tab) {
  const cols = tab.pages;
  const first = cols[0];
  const head = el('tr', {}, el('th', { class: 'corner' }),
    ...cols.map((p) => el('th', { class: p.column.on ? '' : 'off' }, columnHead(p, tab))));
  const table = el('table', { class: 'matrix' }, el('thead', {}, head));
  first.sections.forEach((s, si) => {
    s.groups.forEach((g, gi) => {
      const id = `${tab.id}|${si}|${g.title}`;
      const closed = ui.collapsed.has(id);
      const body = el('tbody', {});
      body.append(el('tr', { class: 'group' }, el('th', {
        colspan: cols.length + 1,
        onclick: () => { if (closed) ui.collapsed.delete(id); else ui.collapsed.add(id); render(); },
      }, `${closed ? '▸' : '▾'} ${g.title}`)));
      if (!closed) {
        g.controls.forEach((c, ci) => {
          body.append(el('tr', {}, el('th', { title: c.title }, c.label),
            ...cols.map((p) => {
              const cc = p.sections[si] && p.sections[si].groups[gi] && p.sections[si].groups[gi].controls[ci];
              return el('td', { class: p.column.on ? '' : 'off' }, cc ? renderControl(cc, false) : '');
            })));
        });
      }
      table.append(body);
    });
  });
  return el('div', { class: 'matrix-wrap' }, table);
}

function columnHead(p, tab) {
  const controls = p.sections.flatMap((s) => s.groups).flatMap((g) => g.controls);
  const sw = controls.find((c) => /\|(element_assign|on_off)$/.test(c.key));
  const box = sw ? el('input', {
    type: 'checkbox', checked: Boolean(sw.get()), title: 'On / off',
    onchange: () => { const r = sw.set(box.checked ? 1 : 0); liveSend(r.messages); ui.changed.add(sw.key); render(); },
  }) : null;
  const env = state.driver.envelope ? state.driver.envelope(state.patch, p.id) : null;
  return el('div', { class: 'colhead', title: p.title },
    el('label', {}, box, ` ${p.column.label}`),
    env ? envelopeSvg(env) : null,
    el('div', {},
      el('button', { title: 'Copy this column', onclick: () => { ui.clip = { group: p.column.group, from: p.column.label, values: new Map(controls.map((c) => [groupKey(c), c.get()])) }; status(`Copied ${p.column.label}.`); render(); } }, 'copy'),
      el('button', { title: 'Paste the copied column here', disabled: !ui.clip || ui.clip.group !== p.column.group, onclick: () => pasteColumn(controls, p) }, 'paste')));
}

function pasteColumn(controls, p) {
  for (const c of controls) {
    const k = groupKey(c);
    if (!ui.clip.values.has(k)) continue;
    const v = ui.clip.values.get(k);
    if (JSON.stringify(v) === JSON.stringify(c.get())) continue;
    c.set(v);
    ui.changed.add(c.key);
  }
  if (state.midi && state.midi.ready) io.sendAll(state.driver.sendMessages(state.patch));
  status(`Pasted ${ui.clip.from} into ${p.column.label}.`);
  render();
}

function envelopeSvg({ points, sustain }) {
  const W = 96;
  const H = 28;
  const xy = points.map(([x, y]) => `${(x * W).toFixed(1)},${(H - y * H).toFixed(1)}`).join(' ');
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `-1 -1 ${W + 2} ${H + 2}`);
  svg.setAttribute('class', 'env');
  const line = document.createElementNS(ns, 'polyline');
  line.setAttribute('points', xy);
  svg.append(line);
  if (points[sustain]) {
    const dot = document.createElementNS(ns, 'circle');
    dot.setAttribute('cx', points[sustain][0] * W);
    dot.setAttribute('cy', H - points[sustain][1] * H);
    dot.setAttribute('r', 1.8);
    svg.append(dot);
  }
  return svg;
}

function renderControl(c, withLabel) {
  const out = el('output');
  const show = (v) => { out.textContent = c.format(v); out.title = `raw ${Array.isArray(v) ? v.join(' ') : v}`; };
  const row = el(withLabel ? 'label' : 'div', { class: `control${c.available ? '' : ' na'}${ui.changed.has(c.key) ? ' changed' : ''}`, title: c.title });
  // Live edit: at most one message per 40 ms while a slider moves.
  let pending;
  let applied;
  let relayout = false;
  let timer = null;
  const apply = (v) => {
    applied = v;
    const r = c.set(v);
    const messages = r.messages;
    relayout = r.relayout;
    ui.changed.add(c.key);
    row.classList.add('changed');
    liveSend(messages);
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
    if (v !== applied) apply(v); // a slider already sent this value while moving
    if (relayout || /^(aeg|eg)_/.test(c.key.split('|')[2])) render(); // layout or envelope drawing changed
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
  if (withLabel) row.append(el('span', {}, c.label));
  row.append(input);
  if (c.kind !== 'select') row.append(out);
  return row;
}

// ---------- sounds list ----------
const browse = { abort: null, items: [] };

function browseBanks() {
  $('browse-bank').replaceChildren(...state.driver.browseBanks(target()).map((b) => el('option', { value: b.value }, b.label)));
  const cats = state.driver.browseCategories ? state.driver.browseCategories(target()) : [];
  $('browse-category').replaceChildren(el('option', { value: '' }, 'All categories'), ...cats.map((c) => el('option', { value: c.toLowerCase() }, c)));
  bankChanged();
}

function bankChanged() {
  const isUser = $('browse-bank').value.startsWith('user:');
  $('sounds').classList.toggle('user', isUser);
  $('sound-list').replaceChildren();
  $('browse-status').textContent = '';
  if (!isUser) listBank(); // presets come from the spec: list them right away
}

async function listBank() {
  const bank = $('browse-bank').value;
  const isUser = bank.startsWith('user:');
  if (isUser && !midiReady()) return;
  if (browse.abort) browse.abort.aborted = true;
  const abort = { aborted: false };
  browse.abort = abort;
  browse.items = [];
  $('sound-list').replaceChildren();
  $('browse-stop').disabled = !isUser;
  $('browse-list').disabled = isUser;
  const from = Number($('browse-from').value) || 1;
  const to = Number($('browse-to').value) || state.driver.store.slots;
  try {
    await state.driver.listBank(io, bank, {
      from, to, signal: abort,
      onItem: (item) => {
        if (abort.aborted) return;
        browse.items.push(item);
        if (isUser) $('browse-status').textContent = `slot ${item.slot}…`;
        $('sound-list').append(soundItem(bank, item));
        filterBrowse();
      },
    });
  } finally {
    if (browse.abort === abort) {
      $('browse-stop').disabled = true;
      $('browse-list').disabled = false;
      $('browse-status').textContent = `${browse.items.filter((i) => !i.empty).length} sounds${abort.aborted ? ' (stopped)' : ''}`;
    }
  }
}

function soundItem(bank, item) {
  const label = item.empty ? '(empty)' : `${item.name || '(no name)'}${item.uncertain ? ' ?' : ''}`;
  return el('li', {
    'data-name': (item.name || '').toLowerCase(),
    'data-category': (item.category || '').toLowerCase(),
    class: item.empty ? 'empty-slot' : null,
    title: [item.category, ...(item.notes || [])].filter(Boolean).join('\n'),
  }, el('button', { disabled: item.empty, onclick: () => playItem(bank, item) },
    el('span', { class: 'no' }, String(item.slot)), ` ${label}`, el('span', { class: 'cat' }, item.category || '')));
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
  for (const row of $('sound-list').children) {
    row.hidden = (Boolean(f) && !row.dataset.name.includes(f)) || (Boolean(cat) && row.dataset.category !== cat);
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
  const d = state.driver;
  wireTopBar(browseBanks);
  $('bank').replaceChildren(...d.store.banks.map((b) => el('option', { value: b.value }, b.label)));
  $('slot').max = d.store.slots;
  $('browse-to').value = d.store.slots;
  $('read').onclick = readFromSynth;
  $('init').onclick = newInit;
  $('import').onchange = importSyx;
  $('name').onchange = () => { liveSend(d.setName(state.patch, $('name').value)); renderFields(); };
  $('send').onclick = sendPatch;
  $('store').onclick = storePatch;
  $('export').onclick = () => state.patch && downloadSyx(d.toSyx(state.patch), d.getName(state.patch));
  $('browse-bank').onchange = bankChanged;
  $('browse-list').onclick = listBank;
  $('browse-stop').onclick = () => { if (browse.abort) browse.abort.aborted = true; };
  $('browse-filter').oninput = filterBrowse;
  $('browse-category').onchange = filterBrowse;
  browseBanks();
}

start();
