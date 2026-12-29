/**
 * Live end-to-end acceptance run — the EXACT path a Discord `.deobf <link>`
 * job takes, driven headless:
 *
 *   safeFetch(URL)  →  deobfuscate({ buffer }) [full v2.4 peel loop]
 *                   →  createPaste({ title, text })  →  fresh Pastefy URL
 *
 * Target: TokraScript Games/6961824067.luau — the acceptance sample whose
 * previous live run produced the non-readable VM-inventory paste
 * (https://pastefy.app/fgR7E4oM/raw).
 *
 * Env:
 *   TOKRA_URL   override sample URL
 *   SKIP_PASTE  1 = pipeline only, no upload
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { safeFetch } from '../src/fetchurl.js';
import { deobfuscate } from '../src/pipeline.js';
import { createPaste } from '../src/pastefy.js';
import { readabilityScore } from '../src/readable.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const URL_TO_RUN = process.env.TOKRA_URL
  || 'https://raw.githubusercontent.com/sladostrastnik/TokraScript/refs/heads/main/Games/6961824067.luau';
const OLD_PASTE = path.join(ROOT, 'var', 'tokra-old-bad-paste.lua');
const OUT_FILE = path.join(ROOT, 'var', 'tokra-live-v270-output.lua');
const OLD_OUT = path.join(ROOT, 'var', 'tokrascript-current-output.lua');

const t0 = Date.now();
const sec = (ms) => `${(ms / 1000).toFixed(1)}s`;

console.log(`[1/4] fetching live input: ${URL_TO_RUN}`);
const fetched = await safeFetch(URL_TO_RUN, { maxBytes: 12 * 1024 * 1024, timeoutMs: 60_000 });
if (!fetched || !fetched.buffer || !fetched.buffer.length) {
  console.error('FETCH FAILED:', JSON.stringify(fetched).slice(0, 400));
  process.exit(1);
}
const buffer = Buffer.isBuffer(fetched.buffer) ? fetched.buffer : Buffer.from(fetched.buffer);
console.log(`      fetched ${buffer.length} bytes (${fetched.contentType || 'no ctype'}) in ${sec(Date.now() - t0)}`);

console.log('[2/4] running live pipeline (detect → peel loop ×N → readability → verify)…');
const t1 = Date.now();
const result = await deobfuscate({ buffer, filename: '6961824067.luau' });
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
  layers: (result.layers || []).map((l) => ({ family: l.family, peel: l.peel, note: (l.note || '').slice(0, 120) })),
  inputLayers: result.inputLayers ? { count: result.inputLayers.layers?.length ?? null, multi: result.inputLayers.multi, summary: result.inputLayers.summary } : null,
  layerSummary: result.layerSummary || null,
  readability: result.readability || null,
  verification: result.verification ? { status: result.verification.status } : null,
  stages: (result.stages || []).map((s) => `${s.name}${s.ms ? ` (${sec(s.ms)})` : ''}`),
};
console.log(JSON.stringify(summary, null, 2));

if (!result.ok || !result.code) {
  console.error('PIPELINE DID NOT RECOVER CODE — failure reply text follows');
  console.error(result.note || result.partialNote || '(no note)');
  process.exit(2);
}

fs.writeFileSync(OUT_FILE, result.code, 'utf8');
console.log(`      output saved → ${OUT_FILE}`);

// readability / comparison vs the old non-readable paste
const scoreNew = readabilityScore(result.code);
const oldCode = fs.existsSync(OLD_PASTE) ? fs.readFileSync(OLD_PASTE, 'utf8') : null;
const oldScore = oldCode ? readabilityScore(oldCode) : null;
const artifacts = ['LPH#', 'ascii85', '__pc', '[dup]', 'nil % nil', 'encoded_bytes', 'payload_ascii85'];
const artifactHits = (s) => artifacts.filter((a) => s.includes(a));

console.log('[4/4] old vs new');
console.log(JSON.stringify({
  new: { bytes: result.code.length, readability: scoreNew, artifacts: artifactHits(result.code) },
  old: oldCode ? { bytes: oldCode.length, readability: oldScore, artifacts: artifactHits(oldCode) } : 'old paste not cached locally',
}, null, 2));

if (process.env.SKIP_PASTE === '1') {
  console.log('SKIP_PASTE=1 → not uploading');
  process.exit(0);
}

console.log('[paste] pushing fresh Pastefy paste…');
try {
  const paste = await createPaste({
    title: 'BypassX Deobf — TokraScript (Luraph v14.4.2 VM) — 6961824067.luau — v2.7.0 full source',
    text: result.code,
  });
  console.log(JSON.stringify({ url: paste.url, rawUrl: paste.rawUrl, id: paste.id, parts: paste.parts?.length || 1 }, null, 2));
} catch (e) {
  console.error('PASTE FAILED:', e.code || '', String(e.message || e).slice(0, 300));
  process.exit(3);
}
