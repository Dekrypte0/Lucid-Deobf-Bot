/**
 * FINAL SCAN — the last and biggest audit of every supported service.
 *
 * Runs every sample in var/corpus/ (+ test/fixtures) through the LIVE
 * pipeline (detect → peel loop → readability → verify) and emits a
 * per-family exploit matrix:
 *   var/final-scan-report.json   machine-readable
 *   var/final-scan-report.md     human matrix
 *
 * Usage: node scripts/final-scan.js [--only familyid1,familyid2] [--quick]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectLayers } from '../src/layers.js';
import { deobfuscate } from '../src/pipeline.js';
import { readabilityScore } from '../src/readable.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CORPUS = path.join(ROOT, 'var', 'corpus');
const OUT_JSON = path.join(ROOT, 'var', 'final-scan-report.json');
const OUT_MD = path.join(ROOT, 'var', 'final-scan-report.md');

const only = (() => {
  const i = process.argv.indexOf('--only');
  return i >= 0 ? process.argv[i + 1].split(',').map((s) => s.trim()) : null;
})();

// VM-junk artifacts — any hit means the "recovered code" is not real source.
// v2.10.0: matching runs on the code with the structured PAYLOADS rows
// (`encoding = "ascii85"` etc.) masked — those are legitimate structured
// signal, not junk (the old check flagged our own report vocabulary).
const ARTIFACTS = ['LPH#', 'ascii85', 'encoded_bytes', '__pc', '[dup]', 'nil % nil',
  'payload_ascii85', 'MOONSEC_INVENTORY', 'opcode_map', 'dispatch_trace'];
const artifactsIn = (s) => {
  // Mask ALL report-metadata/pool-data lines — captured pool strings and
  // structured rows legitimately contain report vocabulary (`__pc` is a real
  // captured local name, `encoding = "ascii85"` is payload structure, pool
  // entries `[N] = "..."` are data). Artifacts only matter in CODE.
  const masked = s.replace(/^\s*(encoding|preview|locals|magic|decoded_bytes|encoded_bytes|lzma_inflated|id|payload_ascii85_decoded_b64)\s*=.*$/gm, '')
    .replace(/^\s*\[\d+\]\s*=.*$/gm, '');
  return ARTIFACTS.filter((a) => masked.includes(a));
};

const files = [
  ...fs.existsSync(CORPUS) ? fs.readdirSync(CORPUS).filter((f) => /\.(lua|luau|js)$/.test(f)).map((f) => ({ file: path.join(CORPUS, f), family: f.includes('__') ? f.split('__')[0] : f.replace(/\.(lua|luau|js)$/, '') })) : [],
  { file: path.join(ROOT, 'test/fixtures/tokrascript-6961824067-sample.luau'), family: 'luraph-v14' },
  { file: path.join(ROOT, 'test/fixtures/luraph-v15.1-real-sample.lua'), family: 'luraph-v15.1' },
  { file: path.join(ROOT, 'test/fixtures/luraph-v15-closure-maker-sample.lua'), family: 'luraph-v15.1-b' },
].filter((e) => fs.existsSync(e.file) && (!only || only.some((o) => e.family === o || e.file.includes(o))));

console.log(`final scan: ${files.length} sample(s)\n`);
// merge mode: keep rows from previous runs (keyed by file) so chunked scans accumulate
const rows = [];
try {
  for (const prev of JSON.parse(fs.readFileSync(OUT_JSON, 'utf8'))) {
    if (!files.some((e) => path.relative(ROOT, e.file) === prev.file)) rows.push(prev);
  }
} catch { /* first run */ }
for (const { file, family } of files) {
  const buf = fs.readFileSync(file);
  const t0 = Date.now();
  const row = { family, file: path.relative(ROOT, file), bytesIn: buf.length };
  try {
    const layers = detectLayers(buf);
    row.inputLayers = layers.multi ? layers.summary : (layers.layers?.[0]?.name || null);
    const r = await deobfuscate({ buffer: buf, filename: path.basename(file) });
    row.ok = r.ok;
    row.detected = r.detected ? `${r.detected.id}${r.detected.version ? ` ${r.detected.version}` : ''}` : null;
    row.confidence = r.detected?.confidence ?? null;
    row.bytesOut = r.code?.length || 0;
    row.ms = Date.now() - t0;
    row.verified = r.verification?.status || null;
    if (r.ok && r.code) {
      const rs = readabilityScore(r.code);
      row.readability = rs.score;
      row.grade = rs.grade;
      row.artifacts = artifactsIn(r.code);
      row.snippet = r.code.split('\n').filter((l) => l.trim() && !l.startsWith('--')).slice(0, 2).join(' ⏎ ').slice(0, 140);
      row.stages = (r.stages || []).map((s) => s.name).join(',');
      const hitStages = (r.stages || []).filter((s) => /:hit$/.test(s.name)).map((s) => s.name);
      row.engine = hitStages.join(',') || 'auto';
    } else {
      row.note = (r.note || r.partialNote || '').slice(0, 200);
      row.stages = (r.stages || []).map((s) => s.name).join(',');
    }
  } catch (e) {
    row.ok = false;
    row.error = String(e?.message || e).slice(0, 160);
    row.ms = Date.now() - t0;
  }
  rows.push(row);
  const isDataTable = (row.engine || '').includes('static-peel') && !/vm-lift:hit|devirt/.test(row.engine || '');
  const bar = isDataTable ? 55 : 85;
  const verdict = row.ok ? (row.readability >= bar && !row.artifacts?.length ? (isDataTable ? 'CLEAN*' : 'CLEAN') : 'PARTIAL') : 'FAIL';
  console.log(`[${verdict.padEnd(7)}] ${family.padEnd(26)} ${String(row.bytesIn).padStart(8)}B → ${String(row.bytesOut ?? '-').padStart(8)}B  read=${row.readability ?? '-'} ${row.grade ?? ''} ${row.artifacts?.length ? `artifacts:${row.artifacts.join('|')}` : ''} ${row.detected ? `(${row.detected} ${row.confidence ?? ''}%)` : ''} ${row.error || ''}`);
  fs.writeFileSync(OUT_JSON, JSON.stringify(rows, null, 2));
}

// ---- markdown matrix ---------------------------------------------------------
const lines = [
  '# Final Scan — all-services exploit matrix', '',
  '| verdict | family | detected | bytes in→out | readability | artifacts | engine hit | ms |',
  '|---|---|---|---|---|---|---|---|',
];
const isDataTableRow = (r) => {
  const engine = r.engine || '';
  // Data-table outputs: static-peel signal tables AND dynamic constant-pool
  // harvests — pool tables are DATA (decrypted constants), not source prose.
  return (engine.includes('static-peel') && !/vm-lift:hit|devirt/.test(engine))
    || /dynamic constant harvest/.test(r.how || '');
};
for (const r of rows) {
  const isDataTable = isDataTableRow(r);
  const bar = isDataTable ? 55 : 85; // data-table peels are graded as signal tables
  const verdict = r.ok ? (r.readability >= bar && !(r.artifacts || []).length ? (isDataTable ? 'CLEAN*' : 'CLEAN') : 'PARTIAL') : 'FAIL';
  lines.push(`| ${verdict} | ${r.family} | ${r.detected || '-'} ${r.confidence ?? ''} | ${r.bytesIn}→${r.bytesOut ?? '-'} | ${r.readability ?? '-'} ${r.grade || ''} | ${(r.artifacts || []).join(',') || '-'} | ${r.engine || '-'} | ${r.ms} |`);
}
lines.push('', 'CLEAN\* = static-peel data table — graded as a signal table (well-formed, no artifacts, shrank the input), not as source prose.');
fs.writeFileSync(OUT_MD, lines.join('\n') + '\n');
console.log(`\nreport → ${OUT_JSON}\n        ${OUT_MD}`);
const clean = rows.filter((r) => r.ok && r.readability >= 85 && !(r.artifacts || []).length).length;
const cleanDt = rows.filter((r) => {
  const dt = isDataTableRow(r);
  return r.ok && !(r.readability >= 85 && !(r.artifacts || []).length) && dt && r.readability >= 55 && !(r.artifacts || []).length;
}).length;
const partial = rows.filter((r) => {
  const dt = isDataTableRow(r);
  const cleanAsDataTable = dt && r.readability >= 55 && !(r.artifacts || []).length;
  return r.ok && !cleanAsDataTable && (r.readability < 85 || (r.artifacts || []).length);
}).length;
const fail = rows.filter((r) => !r.ok).length;
console.log(`verdicts: ${clean} CLEAN / ${cleanDt} CLEAN* (data-table) / ${partial} PARTIAL / ${fail} FAIL of ${rows.length}`);
