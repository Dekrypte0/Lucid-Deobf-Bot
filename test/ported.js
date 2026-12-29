/**
 * ported suite (v2.24.0 contract, rebuilt v2.39.0) — OmniDBF bridge.
 * Without the vendor tree: honest absence (empty PORTED_FIRST, null families,
 * runPorted miss). With the tree restored the same contract serves lifters.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { PORTED_FIRST, portedFamilyFor, runPorted } from '../src/ported.js';

test('PORTED_FIRST is a Set and empty without the vendor tree', () => {
  assert.ok(PORTED_FIRST instanceof Set);
  assert.equal(PORTED_FIRST.size, 0);
});

test('portedFamilyFor answers null (or a family with .how when vendored)', () => {
  const fam = portedFamilyFor('moonveil');
  if (fam) assert.ok(fam.how && typeof fam.how === 'string');
  else assert.equal(fam, null);
  assert.equal(portedFamilyFor('nonexistent-family'), null);
});

test('runPorted reports an honest miss (never throws, never fabricates)', { timeout: 30_000 }, async () => {
  const r = await runPorted('moonveil', '/nonexistent/input.lua', { timeoutMs: 10_000 });
  assert.equal(r.ok, false);
  assert.ok(String(r.error || '').length > 0, 'miss carries a reason');
});
