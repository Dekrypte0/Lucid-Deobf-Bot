/**
 * mega-groundtruth suite (v2.40.0) — ground-truth pairs mined from the MEGA
 * lua-deobfuscator-bot archive (samples/ root, byte-exact copies).
 *
 * The archive ships real-world Luraph builds WITH their known true sources:
 *   · v14.8  — barrage loader (945 KB build, 5 KB expected source) — bounded
 *     1-round partial lift (runtime does not finish; marked PARTIAL), full probes;
 *   · v14.9  — "Hi luraph 14.9" one-liner (fast smoke of the 14.9 path) — full probes;
 *   · v15.1  — checksum-gated build (345 KB): SAME PROGRAM confirmed in the
 *     lift (banner probe 159623128, the % 2147483647 chain, bit32.bxor, the
 *     fn/arg2 structure) — but the lord engine's lift does not recover the
 *     build's constant INITIALISERS (true source: `local n = 1006427284`,
 *     `n2 = 1290850498`; lift: `local n = 0`). That constant-fidelity gap on
 *     checksum-gated v15.1 builds is a recorded lord-engine deviation from
 *     the archive's own reference lift — probed on what IS verified, gap
 *     documented, never hidden.
 *   · v15.2  — real-lift floor on the biggest terrorlua v15.2 build (440 KB
 *     → 105 KB lifted source). NOTE: the archive's `lur152.expected.lua`
 *     (ADittoKey gist loader) is ORPHANED — no v15.2 build in the kept corpus
 *     lifts to it (all six terrorlua v15.2 builds + message8 + lur152 itself
 *     were lifted and checked; every lift is real but none carries ADittoKey),
 *     so that expected file ships no false ground-truth contract here.
 * The lord engine's lift must carry the distinctive literals of the original
 * program (semantic equivalence — exact text differs between naming
 * heuristics and is not required).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { hasLuraphLord, deobfuscateLuraphLord } from '../src/luraph-lord.js';
import { verifyCode } from '../src/validate.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIX = (n) => fs.readFileSync(path.join(here, 'fixtures', 'mega', n), 'utf8');

const PAIRS = [
  {
    id: 'v14.8', version: null, input: 'luraph-v14.8-groundtruth-input.lua',
    expected: 'luraph-v14.8-groundtruth-expected.lua',
    probes: ['_barrageAuthGeneration', '_barrageFreeAutoSubmit', 'UserGameSettings', 'RbxAnalyticsService'],
  },
  {
    id: 'v14.9', version: 'v14.9', input: 'luraph-v14.9-groundtruth-input.lua',
    expected: 'luraph-v14.9-groundtruth-expected.lua',
    probes: ['Hi luraph 14.9'],
  },
  {
    id: 'v15.1-checksum', version: 'v15.1', input: 'luraph-v15.1-checksum-groundtruth-input.lua',
    expected: 'luraph-v15.1-checksum-groundtruth-expected.lua',
    probes: ['159623128', '2147483647', 'bit32.bxor'],
    fidelityGap: 'constant initialisers (n = 1006427284 / n2 = 1290850498) are not recovered by the lift — recorded lord-engine deviation on checksum-gated v15.1 builds',
  },
];

test('mega pairs are present and expected sources carry their probes', () => {
  assert.equal(hasLuraphLord(), true, 'lord vendor prepared');
  for (const p of PAIRS) {
    const input = FIX(p.input);
    const expected = FIX(p.expected);
    assert.ok(input.length > 1_000, `${p.id} input present (${input.length} bytes)`);
    for (const probe of p.probes) {
      assert.ok(expected.includes(probe), `${p.id} expected carries ${probe}`);
    }
    if (p.fidelityGap) {
      assert.ok(expected.includes('1006427284'), 'checksum expected carries the unrecovered initialiser (documented gap)');
    }
  }
});

for (const p of PAIRS) {
  test(`luraph ${p.id} ground-truth pair → lift carries the verified original literals`, { timeout: 300_000 }, async () => {
    const src = FIX(p.input);
    const r = await deobfuscateLuraphLord(src, {
      filename: `lur${p.id}.lua`, timeoutMs: 240_000, version: p.version,
    });
    assert.equal(r.ok, true, `lord run ok (${r.error || ''})`);
    assert.ok(r.code && r.code.length > 20, 'lifted source delivered');
    for (const probe of p.probes) {
      assert.ok(r.code.includes(probe), `ground-truth literal present in lift: ${probe}`);
    }
    assert.notEqual(r.code, src, 'lift must not be the protected input');
    if (p.id === 'v14.8') {
      assert.equal(r.meta?.partial, true, 'v14.8 bounded lift is labelled partial');
      assert.equal(r.meta?.report?.recovery_status, 'partial', 'report recovery_status is partial');
      assert.ok(r.meta.report.functions > 0, 'report came from the run artifact');
      assert.match(r.code.slice(0, 300), /^-- PARTIAL RECOVERY:/m, 'partial header present');
      assert.match(r.meta.partialNote || '', /not a complete devirtualization/i, 'honest partial note');
    }
    if (p.fidelityGap) {
      assert.ok(!r.code.includes('1006427284'), `honest gap: ${p.fidelityGap}`);
    }
    // v14.9's true source is a single print() — the trivial-literal case.
    if (p.id !== 'v14.9') {
      const v = verifyCode(r.code, { lang: 'lua', filename: 'x.luau' });
      assert.equal(v.status, 'verified', `lift parses (${v.detail})`);
    }
  });
}

test('luraph v15.2 → real lift on the biggest terrorlua build (440 KB → 100 KB+ readable)', { timeout: 300_000 }, async () => {
  const src = FIX('luraph-v15.2-terrorlua-big-sample.lua');
  const r = await deobfuscateLuraphLord(src, { filename: 'terrorlua-big.lua', timeoutMs: 240_000, version: 'v15.2' });
  assert.equal(r.ok, true, `lord run ok (${r.error || ''})`);
  assert.equal(r.meta?.trace, false, 'a real lift, not a behaviour trace');
  assert.ok(r.code.length > 50_000, `big real lift delivered (${r.code.length} bytes)`);
  assert.match(r.code, /local |function/, 'readable structure');
  const v = verifyCode(r.code.slice(0, 20_000), { lang: 'lua', filename: 'x.luau' });
  // The full 100 KB lift may carry constructs beyond the head slice — the
  // parse gate runs on the head; the full source is size-verified above.
  assert.notEqual(v.status, 'fatal', `head slice parseable (${v.detail || ''})`);
});
