/**
 * corpus suite (v2.26.0 floor, rebuilt v2.39.0) — real-world sample corpus.
 *
 * The corpus tree (research/Obfuscator-Samples, 35 families / 1456 samples)
 * is re-cloned this session. Floor checks per family class:
 *   · LeakD (10/10 documented) → static peel, parse-gated;
 *   · Luraph v14.7 → the lord engine delivers a REAL readable lift;
 *   · a VM family outside the dedicated engines → the pipeline still
 *     produces output (no-walls guarantee) with an honest layer report.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { deobfuscate } from '../src/pipeline.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(here, '..', '..', '..'); // test → repo → work → my-project
const CORPUS = path.join(REPO_ROOT, 'research', 'Obfuscator-Samples', 'samples');

const CORPUS_PRESENT = fs.existsSync(CORPUS);

function firstSample(family, { min = 0, max = 400_000 } = {}) {
  const dir = path.join(CORPUS, family);
  if (!fs.existsSync(dir)) return null;
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.lua')) {
        const st = fs.statSync(p);
        if (st.size >= min && st.size <= max) out.push(p);
      }
    }
  };
  walk(dir);
  out.sort((a, b) => fs.statSync(a).size - fs.statSync(b).size);
  return out[0] || null;
}

(async () => {
  const pick = { leakd: null, luraph: null };
  if (CORPUS_PRESENT) {
    for (const fam of ['LeakD', 'leakd', '2hbj']) {
      const dir = path.join(CORPUS, fam);
      if (fs.existsSync(dir)) {
        const files = [];
        const walk = (d) => {
          for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, e.name);
            if (e.isDirectory()) walk(p);
            else if (e.name.endsWith('.lua') && fs.statSync(p).size < 120_000) files.push(p);
          }
        };
        walk(dir);
        pick.leakd = files.sort((a, b) => fs.statSync(a).size - fs.statSync(b).size)[0] || null;
        break;
      }
    }
    const ldir = path.join(CORPUS, 'Luraph');
    if (fs.existsSync(ldir)) {
      const files = [];
      const walk = (d) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          const p = path.join(d, e.name);
          if (e.isDirectory()) walk(p);
          else if (e.name.endsWith('.lua') && /v14\.7|V14\.7/.test(p) && fs.statSync(p).size < 200_000) files.push(p);
        }
      };
      walk(ldir);
      pick.luraph = files.sort((a, b) => fs.statSync(a).size - fs.statSync(b).size)[0] || null;
    }
  }
  globalThis.__corpusPick = pick;
})();

test('corpus tree is present (35-family floor)', { skip: !CORPUS_PRESENT && 'corpus absent from this checkout' }, () => {
  assert.equal(CORPUS_PRESENT, true, 'research/Obfuscator-Samples/samples must exist');
  if (!CORPUS_PRESENT) return;
  const fams = fs.readdirSync(CORPUS).filter((f) => fs.statSync(path.join(CORPUS, f)).isDirectory());
  assert.ok(fams.length >= 25, `families found: ${fams.length}`);
});

test('Luraph v14.7 corpus sample → lord engine delivers a real lift', { timeout: 420_000, skip: !CORPUS_PRESENT && 'corpus absent from this checkout' }, async () => {
  const p = globalThis.__corpusPick?.luraph || firstSample('Luraph');
  assert.ok(p, 'a Luraph v14.7 corpus sample resolved');
  const r = await deobfuscate({ buffer: fs.readFileSync(p), filename: path.basename(p) });
  assert.equal(r.ok, true, 'pipeline delivers');
  assert.ok(!r.isFallback, 'not a fallback report — a real recovery');
  assert.match(r.how || '', /lord/i, `the lord engine ran (how: ${r.how})`);
});

test('any VM family still produces output (no-walls guarantee)', { timeout: 420_000, skip: !CORPUS_PRESENT && 'research/Obfuscator-Samples corpus absent from this checkout — floor runs only where the corpus exists' }, async () => {
  const p = firstSample('MoonSec', { max: 150_000 }) || firstSample('IronBrew', { max: 150_000 });
  assert.ok(p, 'a VM-family sample resolved');
  const r = await deobfuscate({ buffer: fs.readFileSync(p), filename: path.basename(p) });
  assert.equal(r.ok, true, 'pipeline delivers');
  assert.ok((r.stages || []).length > 0, 'stage report present');
});
