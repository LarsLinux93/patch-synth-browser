// Where tests read the SEQTRAK spec from: a local seqtrak-editor checkout if
// SEQTRAK_SPEC_DIR is set (e.g. ../seqtrak-editor/spec), else the pinned URL.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { SPEC_BASE } from '../synths/seqtrak/driver.js';

const dir = process.env.SEQTRAK_SPEC_DIR;

export async function loadSpecJson(rel) {
  if (dir) return JSON.parse(await readFile(path.join(dir, rel), 'utf8'));
  const r = await fetch(SPEC_BASE + rel);
  if (!r.ok) throw new Error(`${SPEC_BASE}${rel}: HTTP ${r.status}`);
  return r.json();
}

/** loadJson for createDriver: spec files by URL, layout.json from disk. */
export async function loadAnyJson(url) {
  if (url.startsWith('file:')) return JSON.parse(await readFile(new URL(url), 'utf8'));
  if (url.startsWith(SPEC_BASE)) return loadSpecJson(url.slice(SPEC_BASE.length));
  throw new Error(`unexpected url ${url}`);
}
