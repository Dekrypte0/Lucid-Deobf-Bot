/**
 * mega-engines suite (v2.40.0) — the vendored MEGA-archive engines wired
 * through the repo adapters (src/centurion.js, src/fulcrum.js).
 *
 * Contract:
 *   · Centurion 26.2 — REAL VM-IR unpack of the archive's byte-exact sample
 *     (sha256 558aff1a…): honest partial (sourceRecovered:false), stats in
 *     the miss reason, banner-gated (no banner → no run);
 *   · Fulcrum — REAL static lift: pool-table reads + scalar arithmetic
 *     folded into literals, honest PARTIAL header, banner-gated;
 *   · both adapters stay silent (null-able) when the vendor tree is absent;
 *   · no fabricated "source" ever leaves either engine.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { hasCenturion, deobfuscateCenturion } from '../src/centurion.js';
import { hasFulcrum, deobfuscateFulcrum } from '../src/fulcrum.js';
import { verifyCode } from '../src/validate.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const MEGA = (n) => fs.readFileSync(path.join(here, 'fixtures', 'mega', n));

test('vendored engines are present', () => {
  assert.equal(hasCenturion(), true, 'vendor/mega/src/centurion.js present');
  assert.equal(hasFulcrum(), true, 'vendor/mega/src/fulcrum.js present');
});

test('centurion real 26.2 sample → honest VM-IR unpack with real stats', { timeout: 180_000 }, async () => {
  const bytes = MEGA('centurion-26.2-sample.lua');
  const r = await deobfuscateCenturion(bytes, { timeoutMs: 120_000 });
  assert.ok(r, 'adapter engaged');
  // Honesty: no verified source candidate exists without the archive's
  // SHA-gated refinement assets — the adapter must NOT claim ok:true code.
  assert.equal(r.ok, false, 'no fabricated source (ok:false without candidate assets)');
  assert.match(r.error, /VM-IR unpack complete/, 'real unpack stats surfaced');
  assert.match(r.error, /39 prototypes/, 'prototype count matches the archive docs');
  assert.match(r.error, /6,?966 instruction slots/, 'instruction-slot count matches the archive docs');
  assert.equal(r.verification?.sourceRecovered, false);
  assert.equal(r.verification?.equivalenceVerified, false);
});

test('centurion is banner-gated: plain source never reaches the engine', async () => {
  const r = await deobfuscateCenturion('print("not centurion")\n', { timeoutMs: 10_000 });
  assert.equal(r.ok, false);
  assert.match(r.error, /banner/, 'honest banner-gate miss');
});

test('fulcrum real static sample → real lift with folded literals', { timeout: 120_000 }, async () => {
  const r = await deobfuscateFulcrum(MEGA('fulcrum-static-sample.lua'), { timeoutMs: 60_000 });
  assert.equal(r.ok, true, `static lift ok (${r.error || ''})`);
  assert.ok(r.code && r.code.length > 100, 'candidate delivered');
  assert.match(r.code, /PARTIAL Fulcrum structured candidate/, 'honest partial header kept');
  assert.match(r.code, /"hello" \.\. "-" \.\. "fulcrum" \.\. 5 \.\. 6/, 'pool reads + arithmetic folded into literals');
  const v = verifyCode(r.code.replace(/^-- PARTIAL[^\n]*\n/, ''), { lang: 'lua', filename: 'x.luau' });
  assert.equal(v.status, 'verified', `candidate parses (${v.detail})`);
});

test('fulcrum is banner-gated: bare mention does not route', async () => {
  const r = await deobfuscateFulcrum('print("fulcrum")\n', { timeoutMs: 10_000 });
  assert.equal(r.ok, false);
  assert.match(r.error, /banner/, 'honest banner-gate miss');
});
