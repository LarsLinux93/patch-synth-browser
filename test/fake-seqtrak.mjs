import { parseMessage, checksum, bulkDump } from '../synths/seqtrak/sysex.js';

// A pretend SEQTRAK for tests: keeps bulk sets per header address and replays
// them on a dump request. Like the real SEQTRAK, it ignores a bulk set if any
// checksum is wrong (model + address + data, seen on hardware). It checks the
// editor's logic, not the real device.

export class FakeSeqtrak {
  constructor() {
    this.sets = new Map(); // "mm nn" -> [messages]
    this.pending = null;
    this.listeners = new Set();
    this.sent = [];
  }

  key(mm, nn) {
    return `${mm} ${nn}`;
  }

  /** Put a bulk set (header, blocks, footer) into memory. */
  load(messages) {
    const h = messages[0];
    this.sets.set(this.key(h[9], h[10]), messages.map((m) => [...m]));
  }

  /** Handle a message from the editor. */
  receive(bytes) {
    this.sent.push([...bytes]);
    if (bytes[0] !== 0xf0 || bytes[1] !== 0x43) return;
    const kind = bytes[2] >> 4;
    if (kind === 2 && bytes[6] === 0x11) {
      let set = this.sets.get(this.key(bytes[7], bytes[8]));
      const user = bytes[7] >= 0x03;
      // Like the real SEQTRAK: an empty user slot answers with the last user slot read,
      // under the requested slot's header and footer.
      if (!set && user && this.echoEmpty && this.lastUser) {
        set = this.lastUser.map((m) => {
          if (m[8] !== 0x11 && m[8] !== 0x12) return m;
          const r = [...m];
          r[9] = bytes[7];
          r[10] = bytes[8];
          r[r.length - 2] = checksum(r.slice(7, -2));
          return r;
        });
      }
      if (set && user) this.lastUser = set;
      if (set) setTimeout(() => set.forEach((m) => this.emit(m)), 1);
      return;
    }
    if (kind === 1 && bytes[5] === 0x0c) {
      // Parameter Change: patch the byte(s) into the edit-buffer copy that holds this block.
      const [ah, am, al] = bytes.slice(6, 9);
      const data = bytes.slice(9, -1);
      const clamp = this.clamp && this.clamp(ah, am, al, data);
      for (const [k, set] of this.sets) {
        if (!k.startsWith('2 ')) continue;
        const m = set.find((x) => x[8] === ah && x[9] === am);
        if (!m) continue;
        (clamp || data).forEach((d, i) => { m[11 + al + i] = d; });
        m[m.length - 2] = checksum(m.slice(7, -2));
      }
      return;
    }
    if (kind === 0) {
      const addrHigh = bytes[8];
      if (addrHigh === 0x11) this.pending = [bytes];
      else if (this.pending) this.pending.push(bytes);
      if (addrHigh === 0x12 && this.pending) {
        const ok = this.pending.every((m) => parseMessage(m).checksumOk.modelAddressData);
        if (ok) this.load(this.pending);
        // Like the real SEQTRAK: a receipt bulk at 01 20 00 that echoes the footer; 00 = OK.
        if (this.receipts) {
          const f = this.pending[this.pending.length - 1];
          setTimeout(() => this.emit(bulkDump([0x01, 0x20, 0x00], [ok ? 0 : 1, 0x12, f[9], f[10], 0, 0])), 1);
        }
        this.pending = null;
      }
    }
  }

  emit(bytes) {
    for (const fn of this.listeners) fn([...bytes]);
  }

  /** An io object as the editor's midi.js provides it. */
  io() {
    const self = this;
    return {
      send: (b) => self.receive(b),
      sendAll: async (list) => list.forEach((b) => self.receive(b)),
      collect(isLast, { idleMs = 50 } = {}) {
        return new Promise((resolve) => {
          const got = [];
          let idle;
          const fn = (b) => {
            got.push(b);
            clearTimeout(idle);
            if (isLast(b)) finish();
            else idle = setTimeout(finish, Math.min(idleMs, 50));
          };
          const finish = () => { clearTimeout(idle); self.listeners.delete(fn); resolve(got); };
          idle = setTimeout(finish, 100);
          self.listeners.add(fn);
        });
      },
    };
  }
}
