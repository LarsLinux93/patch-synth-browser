// patch.js — one SEQTRAK sound ("patch") as a set of raw SysEx blocks.
//
// A patch keeps each block as its exact data bytes, so whatever the device
// sends is kept byte for byte (reserved bytes included) and can be sent back.
// Parameters are read and written through the spec, never by hard-coded offsets.

import { readParam, writeParam, defaultValue, encodeValue, isStringParam } from './codec.js';
import { RESERVED_DEFAULTS, trackGroup } from './spec.js';
import { bulkDump, parameterChange, BULK_TARGET } from './sysex.js';

/** Stable key of a block instance, e.g. "awm_element_osc|e=2". The part is not part of the key. */
export function blockKey(blockId, vars) {
  const v = Object.entries(vars)
    .filter(([k]) => k !== 'p')
    .sort()
    .map(([k, x]) => `${k}=${x}`)
    .join(',');
  return v ? `${blockId}|${v}` : blockId;
}

/** 'awm2' or 'fm' for a part (DX track = part 9 is FM). */
export function engineForPart(part) {
  return part === 9 ? 'fm' : 'awm2';
}

export class Patch {
  /**
   * @param {import('./spec.js').Spec} spec
   * @param {'awm2'|'fm'} engine
   * @param {number} part  0..10, the track this patch belongs to
   */
  constructor(spec, engine, part) {
    this.spec = spec;
    this.engine = engine;
    this.part = part;
    this.group = trackGroup(part);
    /** @type {Map<string, {blockId: string, vars: object, data: number[]}>} */
    this.blocks = new Map();
    this.formatVersion = null; // raw data of the Format Version block, if the device sent one
  }

  /** A new patch filled with the Data List defaults ("init" sound). */
  static init(spec, engine, part, name = engine === 'fm' ? 'Init FM' : 'Init AWM2') {
    const p = new Patch(spec, engine, part);
    for (const { blockId, vars } of spec.soundLayout(engine, part)) {
      const block = spec.block(blockId);
      let data;
      if (block.default_image) {
        // Spec-provided byte image at documented defaults, reserved bytes included.
        data = block.default_image.trim().split(/\s+/).map((h) => parseInt(h, 16));
      } else {
        data = new Array(block.size).fill(0);
        for (const [off, val] of Object.entries(RESERVED_DEFAULTS[blockId] || {})) data[Number(off)] = val;
        for (const param of block.params) writeParam(data, param, defaultValue(param));
      }
      if (data.length !== block.size) throw new Error(`default_image of ${blockId} has ${data.length} bytes, expected ${block.size}`);
      p.blocks.set(blockKey(blockId, vars), { blockId, vars: { ...vars }, data });
    }
    p.applyInitRules();
    p.set('sound_name', {}, 'sound_name', name);
    return p;
  }

  /**
   * Defaults that the Data List gives as a note rather than in the Default column.
   *  - Element Assign: element 1 on, elements 2-8 off (DL p.148)
   *  - Trigger/Gate Mode: 1 (Gate) on Synth and Sampler tracks (DL p.148)
   *  - DX Output Level: operators 2 and 3 start at 0 (DL p.152)
   */
  applyInitRules() {
    for (const b of this.blocks.values()) {
      if (b.blockId === 'awm_element_osc') {
        this.set(b.blockId, b.vars, 'element_assign', b.vars.e === 0 ? 1 : 0);
        if (this.group === 'synth' || this.group === 'sampler') this.set(b.blockId, b.vars, 'trigger_gate_mode', 1);
      }
      if (b.blockId === 'dx_operator' && (b.vars.o === 1 || b.vars.o === 2)) {
        this.set(b.blockId, b.vars, 'level_output_level', 0);
      }
    }
  }

  /**
   * Build a patch from received bulk dumps (parsed by sysex.parseMessage).
   * Blocks that are not part of a sound are ignored and listed in `skipped`.
   */
  static fromBulks(spec, bulks, part) {
    const blocks = [];
    let formatVersion = null;
    const skipped = [];
    let hasDx = false;
    for (const msg of bulks) {
      const [h, m, l] = msg.addr;
      if (h === 0x11 || h === 0x12) continue; // header / footer
      if (h === 0x00 && m === 0x7f && l === 0x00) {
        formatVersion = msg.data;
        continue;
      }
      const hit = spec.identifyAddress(msg.addr);
      if (!hit || hit.block.group !== 'Sound') {
        skipped.push(msg.addr);
        continue;
      }
      if (hit.block.id.startsWith('dx_')) hasDx = true;
      blocks.push({ blockId: hit.block.id, vars: hit.vars, data: Array.from(msg.data) });
    }
    const engine = hasDx || part === 9 ? 'fm' : 'awm2';
    const p = new Patch(spec, engine, part);
    p.formatVersion = formatVersion;
    for (const b of blocks) {
      const size = spec.block(b.blockId).size;
      if (b.data.length !== size) skipped.push({ addr: b.blockId, reason: `size ${b.data.length}, spec says ${size}` });
      p.blocks.set(blockKey(b.blockId, b.vars), b);
    }
    p.skipped = skipped;
    return p;
  }

  instance(blockId, vars = {}) {
    return this.blocks.get(blockKey(blockId, vars));
  }

  param(blockId, paramId) {
    const param = this.spec.block(blockId).params.find((x) => x.id === paramId);
    if (!param) throw new Error(`${blockId}.${paramId} not in spec`);
    return param;
  }

  get(blockId, vars, paramId) {
    const inst = this.instance(blockId, vars);
    if (!inst) return undefined;
    return readParam(inst.data, this.param(blockId, paramId));
  }

  set(blockId, vars, paramId, value) {
    const inst = this.instance(blockId, vars);
    if (!inst) throw new Error(`Patch has no block ${blockKey(blockId, vars)}`);
    writeParam(inst.data, this.param(blockId, paramId), value);
  }

  get name() {
    return this.instance('sound_name') ? this.get('sound_name', {}, 'sound_name') : '';
  }

  /** Blocks expected for this engine that the patch does not have (e.g. a partial dump). */
  missingBlocks() {
    return this.spec
      .soundLayout(this.engine, this.part)
      .filter(({ blockId, vars }) => !this.instance(blockId, vars))
      .map(({ blockId, vars }) => blockKey(blockId, vars));
  }

  /**
   * Bulk messages that write this patch.
   * @param {{kind:'editBuffer', part:number} | {kind:'user', bank:number, program:number}} target
   * @param {object} opts  device number, checksum mode, include the Format Version block
   *
   * Edit buffer: blocks are addressed with p = the target part (Data List p.120).
   * User memory: blocks are addressed with p = 0. DX blocks have no part in their
   * address, so they are sent unchanged (how the SEQTRAK files them is a hardware test).
   */
  toBulks(target, { device = 0, checksumMode = 'modelAddressData', includeFormatVersion = false } = {}) {
    let mm, nn, p;
    if (target.kind === 'editBuffer') {
      mm = BULK_TARGET.soundEditBuffer;
      nn = target.part;
      p = target.part;
    } else {
      mm = BULK_TARGET.soundUser(target.bank);
      nn = target.program;
      p = 0;
    }
    const out = [bulkDump([0x11, mm, nn], [], device, checksumMode)];
    if (includeFormatVersion && this.formatVersion) out.push(bulkDump([0x00, 0x7f, 0x00], this.formatVersion, device, checksumMode));
    const order = this.spec.raw.soundPatch.block_order;
    const list = [...this.blocks.values()].sort((a, b) => order.indexOf(a.blockId) - order.indexOf(b.blockId));
    for (const b of list) {
      const block = this.spec.block(b.blockId);
      const usesP = block.address.mid.vars.some((v) => v.name === 'p');
      const vars = usesP ? { ...b.vars, p } : b.vars;
      out.push(bulkDump(this.spec.blockAddress(b.blockId, vars), b.data, device, checksumMode));
    }
    out.push(bulkDump([0x12, mm, nn], [], device, checksumMode));
    return out;
  }

  /** One Parameter Change message for the edit buffer of `part`. */
  parameterChangeFor(blockId, vars, paramId, part = this.part, device = 0) {
    const param = this.param(blockId, paramId);
    const block = this.spec.block(blockId);
    const usesP = block.address.mid.vars.some((v) => v.name === 'p');
    const addr = this.spec.paramAddress(blockId, usesP ? { ...vars, p: part } : vars, param);
    const inst = this.instance(blockId, vars);
    const data = isStringParam(param)
      ? inst.data.slice(param.offset, param.offset + param.size)
      : encodeValue(param.encoding, readParam(inst.data, param));
    return parameterChange(addr, data, device);
  }
}
