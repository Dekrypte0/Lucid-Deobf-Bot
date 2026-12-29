/**
 * aero-lanes suite (v2.43.0) — vendored Aero engines wired through
 * src/aero-lanes.js (offline Python runtimes under vendor/aero):
 *
 *   · Luraph-Logger V2 (lphx.py): `SUCCESS (full)` is a complete lift;
 *     `PARTIAL (fast)` is a behaviour-trace reconstruction of executed
 *     statements only and is labelled as such, never as full source;
 *   · Luraph v15.1 compat engine: ONLY rubric `gate 1: complete lift` with
 *     `main result: devirtualized output` and substantive code is accepted.
 *     The known single-`print("literal")` mis-lift on hybrid v15.1 builds and
 *     gate-2 runtime-junk lifts are rejected honestly;
 *   · Fulcrum Python engine fallback: banner-gated, folds scalar arithmetic,
 *     delivers an honest PARTIAL candidate (sourceRecovered:false).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  hasAeroLuraphLogger, deobfuscateAeroLuraphLogger,
  hasAeroLuraphCompat, deobfuscateAeroLuraphCompat,
  hasAeroFulcrum, deobfuscateAeroFulcrum,
  isTrivialPrintOnly, hasLuaCode,
} from '../src/aero-lanes.js';
import { verifyCode } from '../src/validate.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIX = (n) => fs.readFileSync(path.join(here, 'fixtures', n), 'utf8');
const MEGA = (n) => fs.readFileSync(path.join(here, 'fixtures', 'mega', n), 'utf8');

const HAS_LOGGER = hasAeroLuraphLogger();
const HAS_COMPAT = hasAeroLuraphCompat();
const HAS_FULCRUM = hasAeroFulcrum();

test('aero helpers: comments are not code; single-print literal is detected', () => {
  assert.equal(hasLuaCode('-- just a comment\n\n'), false);
  assert.equal(hasLuaCode('-- header\nprint("x")\n'), true);
  assert.equal(isTrivialPrintOnly('-- header\nprint("blah blah")\n'), true);
  assert.equal(isTrivialPrintOnly('print("a")\nprint("b")\n'), false);
  assert.equal(isTrivialPrintOnly('local x = 1\nprint("a")\n'), false);
});

test('aero engines present (lphx, compat v15.1, fulcrum)', { timeout: 180_000 }, () => {
  assert.equal(HAS_LOGGER, true, 'vendor/aero/lphx.py + vendor/bin luau runtimes + python');
  assert.equal(HAS_COMPAT, true, 'vendor/aero/deobf/compat/luraph_v15_1/deob.py + local runtimes + python');
  assert.equal(HAS_FULCRUM, true, 'vendor/aero/fulcrum/fulcrum_cli.py + python');
});

test('lphx full devirt on v15.0 → SUCCESS (full), verified source', {
  timeout: 180_000,
  skip: !HAS_LOGGER && 'aero logger unavailable',
}, async () => {
  const r = await deobfuscateAeroLuraphLogger(FIX('luraph-v15.0-sample.lua'), {
    filename: 'luraph-v15.0-sample.lua', timeoutMs: 90_000,
  });
  assert.equal(r.ok, true, `lphx run ok (${r.error || ''})`);
  assert.equal(r.meta.mode, 'full', 'complete devirtualization mode');
  assert.equal(r.meta.partial, false, 'not a partial trace');
  assert.match(r.code, /handlers\s*=/, 'lift carries real structure');
  assert.equal(verifyCode(r.code, { lang: 'lua', filename: 'x.luau' }).status, 'verified');
});

test('lphx fast partial is labelled as partial trace reconstruction, never full source', {
  timeout: 180_000,
  skip: !HAS_LOGGER && 'aero logger unavailable',
}, async () => {
  const r = await deobfuscateAeroLuraphLogger(FIX('luraph-v15.1-real-sample.lua'), {
    filename: 'luraph-v15.1-real-sample.lua', timeoutMs: 90_000,
  });
  assert.equal(r.ok, true, `lphx run ok (${r.error || ''})`);
  assert.equal(r.meta.mode, 'partial-fast', 'fast worker mode');
  assert.equal(r.meta.partial, true, 'marked partial');
  assert.equal(r.meta.truncated, true, 'run stopped early');
  assert.match(r.how, /partial trace reconstruction/i);
  assert.doesNotMatch(r.how, /full devirtualization/i);
  assert.match(r.meta.partialNote, /not a complete devirtualization/i);
  assert.match(r.code, /Instance\.new\("ScreenGui"\)/, 'executed preamble statements present');
  assert.notEqual(verifyCode(r.code, { lang: 'lua', filename: 'x.luau' }).status, 'failed');
});

test('compat v15.1 gate-1 complete lift recovers the checksum program', {
  timeout: 180_000,
  skip: !HAS_COMPAT && 'aero compat engine unavailable',
}, async () => {
  const r = await deobfuscateAeroLuraphCompat(MEGA('luraph-v15.1-checksum-groundtruth-input.lua'), {
    filename: 'checksum.lua', timeoutMs: 120_000,
  });
  assert.equal(r.ok, true, `compat run ok (${r.error || ''})`);
  assert.equal(r.meta.engine, 'aero-luraph-compat');
  assert.match(r.meta.gate, /gate 1: complete lift/i);
  assert.ok(r.code.includes('159623128'), 'banner literal recovered');
  assert.ok(r.code.includes('2147483647'), 'modulus literal recovered');
  assert.ok(r.code.includes('bit32.bxor'), 'xor operations recovered');
  assert.equal(verifyCode(r.code, { lang: 'lua', filename: 'x.luau' }).status, 'verified');
});

test('compat v15.1 rejects the single-print mis-lift on a hybrid build', {
  timeout: 180_000,
  skip: !HAS_COMPAT && 'aero compat engine unavailable',
}, async () => {
  const r = await deobfuscateAeroLuraphCompat(FIX('luraph-v15.1-real-sample.lua'), {
    filename: 'luraph-v15.1-real-sample.lua', timeoutMs: 120_000,
  });
  assert.equal(r.ok, false, 'single-print complete-lift claim must be rejected');
  assert.match(r.error, /single print literal/i);
});

test('compat v15.1 rejects gate-2 runtime junk (6a35)', {
  timeout: 300_000,
  skip: !HAS_COMPAT && 'aero compat engine unavailable',
}, async () => {
  const r = await deobfuscateAeroLuraphCompat(FIX('luraph-v15.1-6a35e90516a17661.lua'), {
    filename: 'luraph-v15.1-6a35e90516a17661.lua', timeoutMs: 120_000,
  });
  assert.equal(r.ok, false, 'failed run must not deliver gate-2 output');
  assert.match(r.error, /gate 2/i);
});

test('aero fulcrum fallback folds constants into an honest PARTIAL candidate', {
  timeout: 180_000,
  skip: !HAS_FULCRUM && 'aero fulcrum unavailable',
}, async () => {
  const r = await deobfuscateAeroFulcrum(MEGA('fulcrum-static-sample.lua'), {
    filename: 'fulcrum-static-sample.lua', timeoutMs: 60_000,
  });
  assert.equal(r.ok, true, `aero fulcrum run ok (${r.error || ''})`);
  assert.ok(r.code.includes('"hello"'), 'pool literal kept');
  assert.ok(r.code.includes('5 .. 6'), 'scalar arithmetic folded');
  assert.equal(r.verification.status, 'partial');
  assert.equal(r.verification.sourceRecovered, false);
  assert.equal(r.verification.equivalenceVerified, false);
  assert.notEqual(verifyCode(r.code, { lang: 'lua', filename: 'x.luau' }).status, 'failed');
});
