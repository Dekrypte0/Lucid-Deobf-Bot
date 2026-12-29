/**
 * Live MoonSec V3 escrow acceptance — the EXACT path a Discord `.deobf` job
 * takes, driven headless over the corpus escrow sample:
 *
 *   fs.readFile(var/corpus/<escrow sample>)  →  deobfuscate({ buffer })
 *   → readabilityScore → createPaste (before/after) → fresh Pastefy URLs
 *
 * Env:
 *   ESCROW_FILE  override sample path (default: the 158KB MoonSec V3 escrow)
 *   SKIP_PASTE   1 = pipeline only, no upload
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deobfuscate } from '../src/pipeline.js';
import { createPaste } from '../src/pastefy.js';
import { readabilityScore } from '../src/readable.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SAMPLE = process.env.ESCROW_FILE
  || path.join(ROOT, 'var', 'corpus', 'moonsec-v3__00be3b574bc00f0f.lua');

const src = fs.readFileSync(SAMPLE, 'utf8');
console.log(`sample: ${path.basename(SAMPLE)} — ${src.length} bytes`);

const t0 = Date.now();
const r = await deobfuscate({ buffer: Buffer.from(src, 'utf8'), filename: path.basename(SAMPLE) });
const secs = ((Date.now() - t0) / 1000).toFixed(1);
const out = r.code || '';
const score = readabilityScore(out, 'lua');

console.log(`pipeline: ${secs}s — layers: ${(r.layers || []).map((l) => l.family || l.stage).join(', ') || 'n/a'}`);
console.log(`output: ${out.length} bytes — readability ${score.score} (${score.grade})`);
console.log(`readable passes: ${(r.passes || []).join(', ') || 'n/a'}`);
console.log(`notes: ${(r.notes || []).slice(0, 6).join(' | ') || 'none'}`);

if (process.env.SKIP_PASTE === '1') { console.log('SKIP_PASTE=1 — no upload'); process.exit(0); }

const before = await createPaste({
  title: `BypassX MoonSec V3 escrow — BEFORE (obfuscated ${src.length}B)`,
  text: src.slice(0, 40000),
});
console.log('BEFORE:', before.url);
const after = await createPaste({
  title: `BypassX MoonSec V3 escrow — AFTER (read ${score.score} ${score.grade}, ${out.length}B)`,
  text: out.slice(0, 40000),
});
console.log('AFTER:', after.url);
