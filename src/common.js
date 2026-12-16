// common.js — what the editor page and the debug page share: DOM helpers, the
// MIDI connection, the driver and its saved settings. Nothing synth-specific.

import { Midi } from './midi.js';
import { SYNTHS } from './synths.js';

export const $ = (id) => document.getElementById(id);

export function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...kids.filter((k) => k !== null && k !== undefined));
  return e;
}

export const hex = (bytes) => bytes.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');

/** One shared state object per page. */
export const state = { driver: null, midi: null, patch: null, log: () => {} };

export function status(text, bad = false) {
  $('status').textContent = text;
  $('status').className = bad ? 'bad' : '';
}

/** The io object drivers use (see DRIVERS.md). */
export const io = {
  send: (bytes) => state.midi.send(bytes),
  sendAll: (list) => state.midi.sendAll(list),
  collect: (isLast, opts) => state.midi.collect(isLast, opts),
};

export function midiReady() {
  if (state.midi && state.midi.ready) return true;
  status('Connect MIDI and pick the synth\'s ports first.', true);
  return false;
}

// ---------- driver and saved settings ----------
const settingsKey = () => `patch-synth-browser:${state.driver.id}:settings`;

/** Loads the synth chosen by ?synth= (or the first one) and applies saved settings. */
export async function loadDriver() {
  const params = new URLSearchParams(location.search);
  const synthId = SYNTHS[params.get('synth')] ? params.get('synth') : Object.keys(SYNTHS)[0];
  // ?spec=URL loads the synth's spec from elsewhere, e.g. a local checkout.
  state.driver = await SYNTHS[synthId].load(params.get('spec') ? { specBase: params.get('spec') } : {});
  try {
    const saved = JSON.parse(localStorage.getItem(settingsKey()) || '{}');
    for (const [k, v] of Object.entries(saved)) if (state.driver.settings[k]) state.driver.settings[k].value = v;
  } catch { /* no saved settings */ }
  return state.driver;
}

export function saveSettings() {
  const values = Object.fromEntries(Object.entries(state.driver.settings).map(([k, s]) => [k, s.value]));
  try { localStorage.setItem(settingsKey(), JSON.stringify(values)); } catch { /* private mode */ }
}

// ---------- MIDI ports ----------
export async function connectMidi() {
  try {
    state.midi = await new Midi((dir, what) => state.log(dir, what)).open();
  } catch (e) {
    status(e.message, true);
    return;
  }
  state.midi.onPortsChanged = fillPorts;
  fillPorts();
}

function fillPorts() {
  const { inputs, outputs } = state.midi.ports();
  const fill = (sel, ports) => {
    const prev = sel.value || localStorage.getItem(`patch-synth-browser:${sel.id}`) || '';
    sel.replaceChildren(el('option', { value: '' }, '(none)'), ...ports.map((p) => el('option', { value: p.id }, p.name)));
    const guess = ports.find((p) => state.driver.portHint.test(p.name));
    sel.value = ports.some((p) => p.id === prev) ? prev : guess ? guess.id : '';
  };
  fill($('midi-in'), inputs);
  fill($('midi-out'), outputs);
  usePorts();
}

export function usePorts() {
  if (!state.midi) return;
  state.midi.use($('midi-in').value, $('midi-out').value);
  for (const id of ['midi-in', 'midi-out']) try { localStorage.setItem(`patch-synth-browser:${id}`, $(id).value); } catch { /* ignore */ }
  $('midi-on').textContent = state.midi.ready ? 'MIDI on' : 'Connect MIDI';
  status(state.midi.ready ? `Connected to ${state.midi.output.name}.` : 'Pick the synth\'s MIDI input and output.', !state.midi.ready);
}

/** Wires the top bar (Connect, ports, track) that both pages have. */
export function wireTopBar(onTarget) {
  const d = state.driver;
  $('midi-on').onclick = connectMidi;
  $('midi-in').onchange = usePorts;
  $('midi-out').onchange = usePorts;
  $('target').replaceChildren(...d.targets.map((t) => el('option', { value: t.value }, t.label)));
  $('target').value = d.defaultTarget;
  if (onTarget) $('target').addEventListener('change', onTarget);
  status(Midi.supported() ? 'Connect MIDI to start.' : 'This browser has no Web MIDI. Use Firefox 108+ or a Chromium browser.', !Midi.supported());
}

export const target = () => Number($('target').value);

export function downloadSyx(bytes, name) {
  const blob = new Blob([bytes], { type: 'application/octet-stream' });
  const a = el('a', { href: URL.createObjectURL(blob), download: `${(name || 'patch').trim().replace(/[^\w-]+/g, '_')}.syx` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
