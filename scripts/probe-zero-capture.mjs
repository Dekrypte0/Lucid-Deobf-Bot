/**
 * Biggest Scan probe — run harvestConstants over the zero-capture samples
 * and print WHY each is silent (log lines + detection + head bytes).
 * Usage: node scripts/probe-zero-capture.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { harvestConstants } from '../src/harvest.js';

const HERE = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const FIXDIR = path.join(HERE, 'test', 'fixtures', 'thirdparty');
const ZERO = ['25ms-obf.lua', 'junkie-obf.lua', 'junkie-obf2.lua', 'luarmor-obf.lua', 'luraph5-obf.lua', 'moonveil-obf.lua', 'somecoolobfuscator-obf.lua'];

for (const f of ZERO) {
  const p = path.join(FIXDIR, f);
  const src = fs.readFileSync(p, 'utf8');
  const t0 = Date.now();
  let r;
  try {
    r = await harvestConstants(p, { timeoutMs: 60_000 });
  } catch (e) {
    console.log(`\n=== ${f} (${src.length}B) === THREW: ${String(e?.message || e).slice(0, 200)}`);
    continue;
  }
  const dt = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`\n=== ${f} (${src.length}B) — ${dt}s ok=${r.ok} strings=${r.strings.length} chunks=${r.chunks.length} err=${(r.error || '').slice(0, 120)}`);
  console.log('  head:', JSON.stringify(src.slice(0, 160)));
  const log = (r.log || []).slice(-14);
  for (const l of log) console.log('  |', String(l).slice(0, 180));
  if (r.strings.length) console.log('  strings:', JSON.stringify(r.strings.slice(0, 5)));
}
