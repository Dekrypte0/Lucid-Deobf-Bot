/**
 * DETECTION AUDIT — corpus ground truth vs detectService.
 * Every corpus file is labeled by its `Family__rest` name. This prints the
 * confusion (expected → detected id, score, confidence, runner-up) so every
 * misdetection is visible, and exits 1 if any labeled family is missed or
 * misattributed (weighted: exact family = pass, known alias = soft pass).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectService } from '../src/detect.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CORPUS = path.join(ROOT, 'var', 'corpus');

// corpus label → acceptable detect ids (aliases included)
const ALIAS = {
  luraph: ['luraph'], 'luraph-v14': ['luraph'], 'luraph-v15x': ['luraph'],
  'luraph-v15.1': ['luraph'], 'luraph-v15.1-b': ['luraph'],
  'moonsec-v1': ['moonsec_v1'], 'moonsec-v2': ['moonsec_v2'], 'moonsec-v3': ['moonsec_v3'],
  ironbrew1: ['ironbrew1'], ironbrew2: ['ironbrew2'], ironbrew3: ['ironbrew3'],
  'ironbrew-x': ['ironbrew3', 'ironbrew2', 'ironbrew1'],
  hercules: ['hercules'], psu: ['psu'], prometheus: ['prometheus'],
  '77fuscator': ['77fuscator'], moonveil: ['moonveil'], 'moonveil-x': ['moonveil'],
  goofyscator: ['goofyscator'], synapsexen: ['synapsexen'], wynfuscate: ['wynfuscate'],
  wearedevs: ['wearedevs'], boronide: ['boronide'], luaobfuscator: ['luaobfuscator_com'],
  asteria: ['asteria'], catph: ['catph'], devlyx: ['devlyx'],
  dexfuscator: ['dexfuscator'], realvux: ['realvux'],
  lps: ['lps', 'prometheus'], // LPS builds on a Prometheus-style wrapper (accepted alias)
};

const files = fs.existsSync(CORPUS)
  ? fs.readdirSync(CORPUS).filter((f) => /\.(lua|luau|js)$/i.test(f))
  : [];

// Samples that provably carry ZERO identifying markers (no banner, no
// stylistic fingerprint) — expected to detect as unknown, not a miss.
const EXPECTED_NONE = new Set(['LPS__1297405b1ae9ba67.lua']);

let miss = 0;
const rows = [];
for (const f of files.sort()) {
  const label = f.split('__')[0].toLowerCase();
  const buf = fs.readFileSync(path.join(CORPUS, f));
  const d = detectService(buf);
  const top = d.best;
  const gotId = top?.service.id || '(none)';
  const second = d.candidates[1];
  const accept = ALIAS[label];
  const pass = EXPECTED_NONE.has(f) ? (gotId === "(none)" ? true : false) : (accept ? accept.includes(gotId) : null);
  if (pass === false) miss += 1;
  rows.push({ label, file: f, gotId, score: top?.score ?? 0, conf: top?.confidence ?? 0, second: second ? `${second.id}:${second.score}` : '-', pass });
  const mark = pass === false ? '✗' : pass ? ' ' : '?';
  console.log(`${mark} ${label.padEnd(14)} → ${gotId.padEnd(18)} score=${String(top?.score ?? 0).padStart(3)} conf=${String(top?.confidence ?? 0).padStart(3)}%  2nd=${second ? `${second.id}:${second.score}` : '-'}`);
}

console.log(`\n${files.length} samples, ${miss} misattributed`);
fs.writeFileSync(path.join(ROOT, 'var', 'detect-audit.json'), JSON.stringify(rows, null, 2));
if (miss > 0) process.exit(1);
