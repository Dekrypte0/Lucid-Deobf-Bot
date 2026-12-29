/**
 * Biggest Scan probe #2 — full pipeline recovery state for the silent samples.
 * Usage: node scripts/probe-pipeline-zero.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deobfuscate } from '../src/pipeline.js';
import { readabilityScore } from '../src/readable.js';

const HERE = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const FIXDIR = path.join(HERE, 'test', 'fixtures', 'thirdparty');
const FILES = process.argv[2]
  ? [process.argv[2]]
  : ['25ms-obf.lua', 'junkie-obf.lua', 'luarmor-obf.lua', 'moonveil-obf.lua', 'somecoolobfuscator-obf.lua'];

for (const f of FILES) {
  const p = path.join(FIXDIR, f);
  const buf = fs.readFileSync(p);
  const t0 = Date.now();
  let r;
  try {
    r = await deobfuscate({ buffer: buf, filename: f });
  } catch (e) {
    console.log(`${f}: THREW ${String(e?.message || e).slice(0, 200)}`);
    continue;
  }
  const dt = ((Date.now() - t0) / 1000).toFixed(1);
  const code = r.code || '';
  const score = code ? readabilityScore(code, 'lua') : { score: 0, grade: 'none' };
  console.log(`\n=== ${f} (${buf.length}B) — ${dt}s ok=${r.ok} detected=${r.detected?.name || '?'} ${r.detected?.version || ''} (${r.detected?.confidence || 0}%)`);
  console.log(`  out: ${code.length}B read=${score.score}(${score.grade}) binary=${!!r.binaryOutput}`);
  console.log(`  stages: ${(r.stages || []).map((s) => s.name).join(' → ').slice(0, 400)}`);
  const note = r.note || r.partialNote || '';
  if (note) console.log(`  note: ${String(note).slice(0, 220)}`);
  const outp = path.join(HERE, 'var', `bigscan-${f.replace(/\.lua$/, '')}-out.lua`);
  if (code) fs.writeFileSync(outp, code);
}
