// spec.js — load the SEQTRAK SysEx spec (seqtrak-editor, spec/) and answer questions about it.
// No DOM here; the loader function is injected so Node tests can read from disk.

const SPEC_FILES = {
  addressMap: 'address_map.json',
  protocol: 'protocol.json',
  soundPatch: 'sound_patch.json',
  waves: 'tables/waves.json',
  eqFreq: 'tables/eq_frequency_tables.json',
  lfoDest: 'tables/lfo_destinations.json',
  arpPresets: 'tables/arp_presets.json',
  effectTypes: 'tables/effect_types.json',
  effectParams: 'tables/effect_params.json',
  dataAssign: 'tables/effect_data_assign_tables.json',
  midi: 'midi.json',
  sounds: 'tables/sounds.json',
};

/**
 * Reserved bytes whose Data List default is not 0 (DL p.146, p.148, p.150).
 * The spec leaves reserved bytes out of `params`; these are needed so an
 * init bulk matches Yamaha's documented defaults byte for byte.
 * Keyed by block id, then byte offset.
 */
export const RESERVED_DEFAULTS = {
  sound_lfo: { 0x0d: 0x0f, 0x10: 0x0f, 0x13: 0x0f },
  awm_element_osc: { 0x09: 0x01 },
  awm_element_filter: { 0x04: 0x02, 0x09: 0x40 },
};

/** Track group of each part, as used by `availability` in the spec. */
export function trackGroup(part) {
  if (part <= 6) return 'drum';
  if (part <= 8) return 'synth';
  if (part === 9) return 'dx';
  return 'sampler';
}

export const TRACK_NAMES = ['KICK', 'SNARE', 'CLAP', 'HAT 1', 'HAT 2', 'PERC 1', 'PERC 2', 'SYNTH 1', 'SYNTH 2', 'DX', 'SAMPLER'];

/**
 * Load all spec files.
 * @param {(path: string) => Promise<any>} loadJson  resolves a path relative to /spec
 */
export async function loadSpec(loadJson) {
  const raw = {};
  for (const [key, path] of Object.entries(SPEC_FILES)) raw[key] = await loadJson(path);
  return new Spec(raw);
}

export class Spec {
  constructor(raw) {
    this.raw = raw;
    this.blocks = new Map(raw.addressMap.blocks.map((b) => [b.id, b]));
    this.waveByNo = new Map(raw.waves.waves.map((w) => [w.no, w]));
    this.eqTables = new Map(raw.eqFreq.tables.map((t) => [t.id, new Map(t.entries.map((e) => [e.raw, e]))]));
    this.lfoDest = new Map(raw.lfoDest.destinations.map((d) => [d.no, d]));
    this.effectTypes = raw.effectTypes.types;
    this.dataAssign = new Map(raw.dataAssign.tables.map((t) => [String(t.id), new Map(t.entries.map((e) => [e.raw, e.label]))]));
  }

  block(id) {
    const b = this.blocks.get(id);
    if (!b) throw new Error(`Block not in spec: ${id}`);
    return b;
  }

  /** 3-byte SysEx address of a block for the given index variables, e.g. {p: 7, e: 0}. */
  blockAddress(blockId, vars = {}) {
    const a = this.block(blockId).address;
    let mid = a.mid.const;
    for (const v of a.mid.vars) {
      if (vars[v.name] === undefined) throw new Error(`${blockId} needs index ${v.name}`);
      mid |= vars[v.name] << v.shift;
    }
    return [a.high, mid, a.low];
  }

  /** Address of one parameter inside a block instance. */
  paramAddress(blockId, vars, param) {
    const [h, m, l] = this.blockAddress(blockId, vars);
    return [h, m, l + param.offset];
  }

  /** Find which block (and index variables) a received address belongs to. */
  identifyAddress(addr) {
    const [h, m, l] = addr;
    for (const b of this.blocks.values()) {
      if (b.address.high !== h || b.address.low !== l) continue;
      const vars = {};
      let mid = m;
      // Pull each variable out of the mid byte, highest shift first.
      const vs = [...b.address.mid.vars].sort((x, y) => y.shift - x.shift);
      let rest = m & ~b.address.mid.const;
      if ((m & b.address.mid.const) !== b.address.mid.const) continue;
      for (const v of vs) {
        const mask = v.shift === 0 ? 0x0f : 0x07 << v.shift;
        vars[v.name] = (rest & mask) >> v.shift;
        rest &= ~mask;
      }
      if (rest !== 0) continue;
      // The value must be one the block allows.
      let ok = true;
      for (const [name, val] of Object.entries(vars)) {
        const allowed = b.index[name] && b.index[name].values;
        // Part 0 is also how every block is addressed inside a user-memory set (DL p.120).
        if (allowed && !allowed.includes(val) && !(name === 'p' && val === 0)) ok = false;
      }
      if (vs.length === 0 && mid !== b.address.mid.const) ok = false;
      if (ok) return { block: b, vars };
    }
    return null;
  }

  /**
   * Blocks that make up one sound for an engine ('awm2' | 'fm'), expanded
   * per element/operator. Returns [{blockId, vars}] with vars.p = part.
   */
  soundLayout(engine, part) {
    const def = this.raw.soundPatch.engines[engine];
    if (!def) throw new Error(`Unknown engine ${engine}`);
    const out = [];
    for (const entry of def.blocks) {
      const m = entry.match(/^([a-z0-9_]+)(\*)?(?:\[(\w)=(\d+)\.\.(\d+)\])?$/);
      if (!m) throw new Error(`Cannot read block entry ${entry}`);
      const [, id, optional, varName, from, to] = m;
      const block = this.block(id);
      const usesP = block.address.mid.vars.some((v) => v.name === 'p');
      if (usesP && block.index.p && !block.index.p.values.includes(part)) {
        if (optional) continue; // e.g. arpeggiator exists only for parts 7-9
      }
      const base = usesP ? { p: part } : {};
      if (varName) {
        for (let i = Number(from); i <= Number(to); i++) out.push({ blockId: id, vars: { ...base, [varName]: i } });
      } else {
        out.push({ blockId: id, vars: base });
      }
    }
    return out;
  }

  /** Is a parameter documented as available on this track group? */
  isAvailable(param, group) {
    const a = param.availability;
    if (!a) return true;
    if (a.only_for && !a.only_for.includes(group)) return false;
    if (a.not_for && a.not_for.includes(group)) return false;
    return true;
  }

  effectTypeName([msb, lsb]) {
    const t = this.effectTypes.find((x) => x.msb === msb && x.lsb === lsb);
    return t ? t.name : `type ${hex2(msb)} ${hex2(lsb)}`;
  }

  /**
   * Parameter list (no 1..24) of an effect type, for an insertion/master slot,
   * via effect_types.json param_list.single_master -> effect_params.json lists[].
   */
  effectParamNames([msb, lsb]) {
    const t = this.effectTypes.find((x) => x.msb === msb && x.lsb === lsb);
    const idx = t && t.param_list ? t.param_list.single_master : undefined;
    if (idx === undefined) return null;
    const list = this.raw.effectParams.lists[idx];
    return list ? list.params : null;
  }

  /** Human-readable text for a raw value. Unknown or undocumented values show the raw number. */
  format(param, value) {
    const v = param.values || {};
    if (v.special && v.special[String(value)] !== undefined) return v.special[String(value)];
    switch (v.kind) {
      case 'string':
        return value;
      case 'enum': {
        if (v.map) return v.map[String(value)] ?? `? (${value})`;
        if (v.labels) {
          const lo = param.range ? param.range[0] : 0;
          return v.labels[value - lo] ?? v.labels[value] ?? `? (${value})`;
        }
        return String(value);
      }
      case 'note':
        return noteName(value);
      case 'pan': {
        const d = value - (v.center ?? 64);
        return d === 0 ? 'C' : d < 0 ? `L${-d}` : `R${d}`;
      }
      case 'number': {
        const n = value * (v.scale ?? 1) + (v.offset ?? 0);
        const txt = Number.isInteger(n) ? String(n) : n.toFixed(2);
        const signed = (v.offset ?? 0) < 0 && n > 0 ? `+${txt}` : txt;
        return v.unit && v.unit !== 'step' ? `${signed} ${v.unit}` : signed;
      }
      case 'table':
        return this.formatTable(v.table, value);
      case 'bitfield': {
        const on = Object.entries(v.bits || {}).filter(([bit]) => value & (1 << Number(bit))).map(([, n]) => n);
        return on.length ? on.join(', ') : 'none';
      }
      case 'effect_type':
        return this.effectTypeName(value);
      default:
        return Array.isArray(value) ? value.join(' ') : String(value);
    }
  }

  formatTable(table, value) {
    if (table === 'waves') {
      const w = this.waveByNo.get(value);
      return w ? `${value}: ${w.name}` : `${value} (not in preset list)`;
    }
    if (this.eqTables.has(table)) {
      const e = this.eqTables.get(table).get(value);
      return e ? `${e.label} Hz` : String(value);
    }
    if (table === 'lfo_destinations') {
      const d = this.lfoDest.get(value);
      return d ? d.name : String(value);
    }
    if (table === 'arp_presets') {
      const p = this.raw.arpPresets.presets.find((x) => x.no === value + 1);
      return p ? p.name : String(value);
    }
    if (table.startsWith('effect_data_assign/')) {
      const t = this.dataAssign.get(table.split('/')[1]);
      return (t && t.get(value)) || String(value);
    }
    return String(value);
  }
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
/** MIDI note number to name, C-2 = 0 (Yamaha convention, C3 = 60). */
export function noteName(n) {
  return `${NOTE_NAMES[n % 12]}${Math.floor(n / 12) - 2}`;
}

function hex2(n) {
  return n.toString(16).toUpperCase().padStart(2, '0');
}
