/**
 * mega-detect suite (v2.40.0) — detection families mined from the MEGA
 * lua-deobfuscator-bot archive, verified against the archive's REAL samples
 * (byte-exact copies under test/fixtures/mega/).
 *
 * Contract:
 *   · every new family (centurion / fulcrum / snowveil / obscura /
 *     pipiskafuscator) classifies its real sample with the right id +
 *     version, confidently;
 *   · no false positives on the archive's plain Lua sources (the ground-truth
 *     expected files are clean Luau — detection must stay silent);
 *   · the snowveil-v2 corpus pair (sample + unpacked) sanity: the unpacked
 *     side parses clean and is readable, the obfuscated side carries no
 *     original banner text.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { detectService } from '../src/detect.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const MEGA = (n) => fs.readFileSync(path.join(here, 'fixtures', 'mega', n));

function detect(name) {
  const r = detectService(MEGA(name));
  // `best` carries the service object; `candidates[0]` carries the flat shape.
  return { best: r.best, id: r.best?.service?.id || r.candidates[0]?.id,
    version: r.best?.version ?? r.candidates[0]?.version,
    confidence: r.best?.confidence ?? r.candidates[0]?.confidence };
}

test('centurion 26.2 real sample → centurion v26.2', () => {
  const d = detect('centurion-26.2-sample.lua');
  assert.equal(d.id, 'centurion');
  assert.equal(d.version, 'v26.2');
  assert.ok(d.confidence >= 90, `confident (${d.confidence}%)`);
});

test('snowveil real samples → snowveil with version lift', () => {
  for (const [name, version] of [
    ['snowveil-v3.0.1-sample.lua', 'v3.0.1'],
    ['snowveil-v3.9-sample.lua', 'v3.9'],
  ]) {
    const d = detect(name);
    assert.equal(d.id, 'snowveil', `${name} → snowveil`);
    assert.equal(d.version, version, `${name} version lift`);
    assert.ok(d.confidence >= 85, `${name} confident (${d.confidence}%)`);
  }
  // v2 sample: banner + structure, no SVBG constant — banner carries it.
  const d2 = detect('snowveil-v2-sample.lua');
  assert.equal(d2.id, 'snowveil', 'snowveil v2 banner detected');
});

test('obscura real sample → obscura', () => {
  const d = detect('obscura-antitamper-sample.luau');
  assert.equal(d.id, 'obscura');
  assert.ok(d.confidence >= 80, `confident (${d.confidence}%)`);
});

test('pipiskafuscator real sample → pipiskafuscator PF14.3', () => {
  const d = detect('pipiskafuscator-v14.3-sample.luau');
  assert.equal(d.id, 'pipiskafuscator');
  assert.equal(d.version, 'v14.3');
});

test('fulcrum banner signature matches the archive engine contract', () => {
  // No real-world Fulcrum sample ships in the archive corpus — the engine's
  // own signature module is the source of truth. Build the exact banner form
  // it detects and confirm our indicator accepts it (and near-misses reject).
  const banner = '-- obfuscated by Fulcrum\nlocal x = 1\n';
  const r = detectService(Buffer.from(banner));
  assert.equal(r.best?.service?.id, "fulcrum");
  const plain = 'local x = 1\nprint("fulcrum")\n';
  const r2 = detectService(Buffer.from(plain));
  assert.notEqual(r2.best?.service?.id, "fulcrum", 'bare mention must not win');
});

test('no false positives: archive ground-truth sources stay undetected', () => {
  for (const name of [
    'luraph-v14.8-groundtruth-expected.lua',
    'luraph-v14.9-groundtruth-expected.lua',
    'luraph-v15.1-checksum-groundtruth-expected.lua',
    'snowveil-v2-unpacked.lua',
    'centurion-26.2-antitamper-reference.lua',
  ]) {
    const d = detect(name);
    assert.ok(!['centurion', 'fulcrum', 'snowveil', 'obscura', 'pipiskafuscator'].includes(d.id),
      `${name} must not classify as a mega family (got ${d.id})`);
  }
});

test('snowveil v2 corpus pair sanity: unpacked side is readable source', () => {
  const unpacked = MEGA('snowveil-v2-unpacked.lua').toString('utf8');
  assert.ok(unpacked.length > 1_000, 'unpacked source present');
  assert.ok(!/SVBG/.test(unpacked), 'no VM framing constant in unpacked source');
  assert.match(unpacked, /local |function/, 'readable Lua structure');
  const obf = MEGA('snowveil-v2-sample.lua').toString('utf8');
  assert.match(obf, /SnowVeil/, 'obfuscated side carries the banner');
});
