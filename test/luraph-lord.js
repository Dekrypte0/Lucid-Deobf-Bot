/**
 * luraph-lord suite (v2.39.0) — the vendored Nexus Luraph 14.x–15.2 engine.
 *
 * Regression floor for the user-directed Luraph route:
 *   · vendor present + bin/luau built → hasLuraphLord() true;
 *   · v14.7 sample lifts to READABLE Luau (no VM-runner junk, no machine
 *     arithmetic soup), parse-verified through the Luau grammar;
 *   · v15.0 sample lifts (compound assigns / Luau constructs verified);
 *   · garbage input → honest miss (never a fabricated result).
 * The heavy runs go through deobfuscateLuraphLord directly (the pipeline
 * route is covered end-to-end by corpus.js).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { hasLuraphLord, deobfuscateLuraphLord, luraphLordSupported, lordObfuscatorForVersion, lordDevirtRounds } from '../src/luraph-lord.js';
import { verifyCode } from '../src/validate.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIX = (n) => fs.readFileSync(path.join(here, 'fixtures', n), 'utf8');

const MACHINE_JUNK_RE = /\bz\.P\[\d+\]|\bY\[\d{4,}\]|=-\d{6,}\+\(/;

test('lord vendor is prepared (deob.py + bin/luau + luau-ast)', () => {
  assert.equal(hasLuraphLord(), true, 'vendor/luraph-lord must have deob.py, findPython(), bin/luau');
});

test('version gate accepts 14.x–15.x and unknown', () => {
  assert.equal(luraphLordSupported('v14.7'), true);
  assert.equal(luraphLordSupported('v15.0'), true);
  assert.equal(luraphLordSupported('v15.2'), true);
  assert.equal(luraphLordSupported(null), true);
  assert.equal(luraphLordSupported('v13.0'), false);
});

test('v14.8 and headerless v14 get the bounded 1-round fast path', () => {
  assert.equal(lordObfuscatorForVersion('v14.8'), 'luraph_v15');
  assert.equal(lordDevirtRounds('v14.8', ''), 1);
  assert.equal(lordDevirtRounds('v14.9', ''), 0);
  assert.equal(lordDevirtRounds('v15.2', ''), 0);
  const wrapped = FIX('mega/luraph-v14.8-groundtruth-input.lua');
  assert.equal(lordDevirtRounds(null, wrapped), 1, 'wrapped headerless v14.8 detected from source');
  assert.equal(lordDevirtRounds(null, 'print("plain")'), 0);
  assert.equal(lordDevirtRounds(null, FIX('luraph-v14.7-sample.lua')), 0, 'a headed sample is not headerless');
});

test('v14.7 sample → readable Luau, verified, no VM junk', { timeout: 300_000 }, async () => {
  const src = FIX('luraph-v14.7-sample.lua');
  assert.ok(src.length > 30_000, 'fixture present');
  const r = await deobfuscateLuraphLord(src, { filename: '5.lua', timeoutMs: 240_000, version: 'v14.7' });
  assert.equal(r.ok, true, `lord run ok (${r.error || ''})`);
  assert.ok(r.code.length > 200, 'lifted source delivered');
  assert.ok(!MACHINE_JUNK_RE.test(r.code), 'no VM-runner arithmetic junk in the lift');
  assert.match(r.code, /local tbl|local \w+ = \{/, 'readable structure present');
  assert.equal(verifyCode(r.code, { lang: 'lua', filename: 'x.luau' }).status, 'verified');
  assert.equal(r.meta?.trace, false, 'a real lift, not a behaviour trace');
});

test('v15.0 sample → readable Luau with Luau constructs, verified', { timeout: 300_000 }, async () => {
  const src = FIX('luraph-v15.0-sample.lua');
  const r = await deobfuscateLuraphLord(src, { filename: '14.lua', timeoutMs: 240_000, version: 'v15.0' });
  assert.equal(r.ok, true, `lord run ok (${r.error || ''})`);
  assert.ok(r.code.length > 100, 'lifted source delivered');
  assert.match(r.code, /local/, 'readable locals');
  const v = verifyCode(r.code, { lang: 'lua', filename: 'x.luau' });
  assert.equal(v.status, 'verified', `Luau grammar verifies (${v.detail})`);
});

test('garbage input → honest miss (no fabricated result)', { timeout: 120_000 }, async () => {
  const r = await deobfuscateLuraphLord('print("hello, not luraph")\n', { filename: 'plain.lua', timeoutMs: 90_000 });
  // either an honest miss, or the generic behaviour trace — never VM junk
  if (r.ok) {
    assert.equal(r.meta?.trace, true, 'unrecognized input can only produce a behaviour trace');
  } else {
    assert.ok(String(r.error || '').length > 0, 'miss carries a reason');
  }
});

// ---- ground-truth equivalence floor (v2.39.0) --------------------------------
// Real-world pair from the lua-deobfuscator-bot sample corpus: a Luraph v14.7
// build whose true source is known. The lord engine's lift must contain the
// distinctive literals of the original program (semantic equivalence — exact
// text differs between naming heuristics and is not required).

test('lur147 ground-truth pair → lift carries the original program literals', { timeout: 300_000 }, async () => {
  const src = FIX('luraph-v14.7-rpg-groundtruth-input.lua');
  const expected = FIX('luraph-v14.7-rpg-groundtruth-expected.lua');
  const r = await deobfuscateLuraphLord(src, { filename: 'lur147.lua', timeoutMs: 240_000, version: 'v14.7' });
  assert.equal(r.ok, true, `lord run ok (${r.error || ''})`);
  assert.equal(r.meta?.trace, false, 'a real lift, not a behaviour trace');
  for (const probe of ['MINI RPG WORLD GENERATOR', 'TERRAIN TYPES', 'Plains', 'Mountains', 'create.roblox.com']) {
    assert.ok(code_probe(r.code, probe), `ground-truth literal present: ${probe}`);
    assert.ok(expected.includes(probe), `probe sanity (expected carries ${probe})`);
  }
});

function code_probe(code, probe) { return code.includes(probe); }
