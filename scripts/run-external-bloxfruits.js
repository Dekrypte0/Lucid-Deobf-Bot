/**
 * Live end-to-end run — user-requested sample:
 *   https://raw.githubusercontent.com/PulseKn/bloxfruitspvp/refs/heads/main/bloxfruits.lua
 * Usage: node scripts/run-external-bloxfruits.js  (env: SKIP_PASTE=1 default off)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { safeFetch } from '../src/fetchurl.js';
import { deobfuscate } from '../src/pipeline.js';
import { createPaste } from '../src/pastefy.js';
import { readabilityScore } from '../src/readable.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const URL_TO_RUN = process.env.BF_URL
  || 'https://raw.githubusercontent.com/PulseKn/bloxfruitspvp/refs/heads/main/bloxfruits.lua';
const OUT_FILE = path.join(ROOT, 'var', 'external', 'bloxfruits-deobf-output.lua');
const LOCAL_CACHE = path.join(ROOT, 'var', 'external', 'bloxfruits.lua');

const t0 = Date.now();
const sec = (ms) => `${(ms / 1000).toFixed(1)}s`;

let buffer;
if (fs.existsSync(LOCAL_CACHE) && process.env.BF_REFETCH !== '1') {
  buffer = fs.readFileSync(LOCAL_CACHE);
  console.log(`[1/4] using cached input: ${LOCAL_CACHE} (${buffer.length} bytes)`);
} else {
  console.log(`[1/4] fetching live input: ${URL_TO_RUN}`);
  const fetched = await safeFetch(URL_TO_RUN, { maxBytes: 12 * 1024 * 1024, timeoutMs: 60_000 });
  if (!fetched || !fetched.buffer || !fetched.buffer.length) {
    console.error('FETCH FAILED:', JSON.stringify(fetched).slice(0, 400));
    process.exit(1);
  }
  buffer = Buffer.isBuffer(fetched.buffer) ? fetched.buffer : Buffer.from(fetched.buffer);
  console.log(`      fetched ${buffer.length} bytes in ${sec(Date.now() - t0)}`);
}

console.log('[2/4] running live pipeline (detect → peel loop ×N → readability → verify)…');
const t1 = Date.now();
const result = await deobfuscate({ buffer, filename: 'bloxfruits.lua' });
const dur = Date.now() - t1;
console.log(`      pipeline done in ${sec(dur)} — ok=${result.ok} detected=${result.detected?.name} ${result.detected?.version || ''}`);

console.log('[3/4] result summary');
const summary = {
  ok: result.ok,
  detected: result.detected ? { id: result.detected.id, name: result.detected.name, version: result.detected.version, confidence: result.detected.confidence } : null,
  binaryOutput: !!result.binaryOutput,
  recoveredSize: result.code ? result.code.length : 0,
  originalSize: result.originalSize,
  durationMs: result.durationMs,
  layers: (result.layers || []).map((l) => ({ family: l.family, peel: l.peel, note: (l.note || '').slice(0, 160) })),
  layerSummary: result.layerSummary || null,
  readability: result.readability || null,
  verification: result.verification ? { status: result.verification.status } : null,
  stages: (result.stages || []).map((s) => `${s.name}${s.ms ? ` (${sec(s.ms)})` : ''}`),
};
console.log(JSON.stringify(summary, null, 2));

if (!result.ok || !result.code) {
  console.error('PIPELINE DID NOT RECOVER CODE — failure note follows');
  console.error(result.note || result.partialNote || '(no note)');
  process.exit(2);
}

fs.writeFileSync(OUT_FILE, result.code, 'utf8');
console.log(`      output saved → ${OUT_FILE}`);

const score = readabilityScore(result.code);
const artifacts = ['LPH#', 'ascii85', '__pc', '[dup]', 'nil % nil', 'encoded_bytes', 'payload_ascii85', 'LPH_JIT', 'LPH_NO_VIRTUALIZE'];
const artifactHits = artifacts.filter((a) => result.code.includes(a));
console.log('[4/4] output quality');
console.log(JSON.stringify({ bytes: result.code.length, readability: score, artifacts: artifactHits, lines: result.code.split('\n').length }, null, 2));

if (process.env.SKIP_PASTE === '1') {
  console.log('SKIP_PASTE=1 → not uploading');
  process.exit(0);
}

console.log('[paste] pushing fresh Pastefy paste…');
try {
  const paste = await createPaste({
    title: 'BypassX Deobf — Luraph v14.7 (bloxfruits.lua) — full recovery',
    text: result.code,
  });
  console.log(JSON.stringify({ url: paste.url, rawUrl: paste.rawUrl, id: paste.id, parts: paste.parts?.length || 1 }, null, 2));
} catch (e) {
  console.error('PASTE FAILED:', e.code || '', String(e.message || e).slice(0, 300));
  process.exit(3);
}
