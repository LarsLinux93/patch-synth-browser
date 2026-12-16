// midi.js — Web MIDI for any synth: open with SysEx, pick ports, send, listen.
//
// Works in Firefox (108+) and in Chromium browsers (Chrome, Edge, Opera).
// Both need the page on https:// or http://localhost. Firefox asks the user to
// install a small "site permission add-on" the first time; it generates that
// add-on itself, nothing has to be downloaded from elsewhere.

export class Midi {
  constructor(log = () => {}) {
    this.log = log;
    this.access = null;
    this.input = null;
    this.output = null;
    this.listeners = new Set();
    this.onPortsChanged = null;
  }

  static supported() {
    return typeof navigator !== 'undefined' && typeof navigator.requestMIDIAccess === 'function';
  }

  async open() {
    if (!Midi.supported()) {
      throw new Error('This browser has no Web MIDI. Use Firefox 108+ or a Chromium browser.');
    }
    if (typeof isSecureContext !== 'undefined' && !isSecureContext) {
      throw new Error('Web MIDI needs https:// or http://localhost. Open the page from one of those.');
    }
    try {
      this.access = await navigator.requestMIDIAccess({ sysex: true });
    } catch (e) {
      // Firefox: SecurityError when the add-on prompt is declined or no device is connected.
      throw new Error(`MIDI access was refused (${e.name}). Connect the synth, reload, and allow MIDI with SysEx when the browser asks.`);
    }
    this.access.onstatechange = () => this.onPortsChanged && this.onPortsChanged();
    return this;
  }

  ports() {
    return {
      inputs: [...this.access.inputs.values()],
      outputs: [...this.access.outputs.values()],
    };
  }

  /** Select ports by id; an empty id clears that side. */
  use(inputId, outputId) {
    if (this.input) this.input.onmidimessage = null;
    this.input = inputId ? this.access.inputs.get(inputId) || null : null;
    this.output = outputId ? this.access.outputs.get(outputId) || null : null;
    if (this.input) {
      this.input.onmidimessage = (e) => {
        const bytes = Array.from(e.data);
        if (bytes[0] !== 0xf0) return; // only System Exclusive is used here
        this.log('in', bytes);
        for (const fn of this.listeners) fn(bytes);
      };
    }
  }

  get ready() {
    return Boolean(this.input && this.output);
  }

  send(bytes) {
    if (!this.output) throw new Error('No MIDI output selected');
    this.log('out', bytes);
    this.output.send(bytes);
  }

  /** Send several messages with a gap, so the synth's input buffer keeps up. */
  async sendAll(messages, gapMs = 20) {
    for (const m of messages) {
      this.send(m);
      await new Promise((r) => setTimeout(r, gapMs));
    }
  }

  /**
   * Collect incoming SysEx until isLast(bytes) is true, or no message has come
   * for idleMs, or maxMs have passed. Resolves with what arrived; never rejects.
   */
  collect(isLast, { idleMs = 1500, maxMs = 10000 } = {}) {
    return new Promise((resolve) => {
      const got = [];
      let idle = null;
      const finish = () => {
        clearTimeout(idle);
        clearTimeout(hard);
        this.listeners.delete(fn);
        resolve(got);
      };
      const fn = (bytes) => {
        got.push(bytes);
        clearTimeout(idle);
        if (isLast(bytes)) finish();
        else idle = setTimeout(finish, idleMs);
      };
      idle = setTimeout(finish, idleMs * 2);
      const hard = setTimeout(finish, maxMs);
      this.listeners.add(fn);
    });
  }
}
