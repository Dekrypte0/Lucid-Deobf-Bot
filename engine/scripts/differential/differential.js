#!/usr/bin/env node
'use strict';
// Differential check: for each sample marked "differential": "runnable" in the
// corpus manifest, run the original and the engine's rewrite in the sandboxed
// Lua VM and require identical output. Exit 1 on any mismatch or engine error.
//
// Usage: node differential.js <bypassx-deobf binary> <corpus dir>

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { runSource } = require('./lua-sandbox');

const [binary, corpusDir] = process.argv.slice(2);
if (!binary || !corpusDir) {
  console.error('usage: node differential.js <bypassx-deobf> <corpus dir>');
  process.exit(2);
}

const manifest = JSON.parse(fs.readFileSync(path.join(corpusDir, 'manifest.json'), 'utf8'));
const budget = String(process.env.LUA_BUDGET || 50000000);
process.env.LUA_BUDGET = budget;

function sha256Prefix(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex').slice(0, 12);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bx-diff-'));
let failures = 0;
let passes = 0;
const rows = [];

for (const s of manifest.samples) {
  const src = path.join(corpusDir, s.file);
  const orig = fs.readFileSync(src);
  if (sha256Prefix(orig) !== s.sha256) {
    rows.push(`FAIL ${s.id}: sha256 mismatch (manifest ${s.sha256})`);
    failures++;
    continue;
  }
  if (s.differential !== 'runnable') {
    rows.push(`SKIP ${s.id}: differential=${s.differential}`);
    continue;
  }

  const out = path.join(tmp, `${s.id}.lua`);
  // Scrubbed environment: the engine never inherits secrets from this process.
  const r = spawnSync(binary, ['deobfuscate', src, '--out', out], {
    env: {},
    timeout: 60_000,
    encoding: 'utf8',
  });
  if (r.status !== 0) {
    rows.push(`FAIL ${s.id}: engine exit ${r.status} ${String(r.stderr || r.error || '').trim()}`);
    failures++;
    continue;
  }

  if (!fs.existsSync(out)) {
    rows.push(`FAIL ${s.id}: engine exited 0 but wrote no output`);
    failures++;
    continue;
  }

  const a = runSource(orig.toString('utf8'));
  const b = runSource(fs.readFileSync(out, 'utf8'));
  const same =
    a.ok === b.ok &&
    a.error === b.error &&
    JSON.stringify(a.output) === JSON.stringify(b.output) &&
    a.ok; // require the original to run cleanly, so the check is meaningful

  if (same) {
    passes++;
    rows.push(`PASS ${s.id}: ${a.output.length} lines identical`);
  } else {
    failures++;
    rows.push(
      `FAIL ${s.id}: original ok=${a.ok} (${a.error}) rewritten ok=${b.ok} (${b.error}); ` +
        `lines ${a.output.length} vs ${b.output.length}`
    );
  }
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(rows.join('\n'));
console.log(`\ndifferential: ${passes} passed, ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
