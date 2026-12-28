/**
 * v2.29.0 speed + honesty regression suite.
 *
 * Locks down the "insanely better" pass:
 *   • clean-input fast path — already-readable, syntax-verified Lua/JS with
 *     zero family/residual evidence is returned verbatim as "No Obfuscation
 *     Detected" (banned markers still force the normal lanes; the vm-ifchain
 *     fixture must still be devirtualized, not swallowed);
 *   • content-addressed result cache — cache hits with clone isolation,
 *     in-flight dedupe of identical concurrent uploads, cache-key isolation
 *     (filename / hintId / forced family / budget) and expired-budget bypass;
 *   • legacy 0.1.0 engine — the 14-family sweep is skipped (no 14 duplicate
 *     spawns) and fallback static-peel results are terminal (single peel pass);
 *   • honest reply label for clean input (never "Deobfuscation Complete").
 *
 * Run: node test/v2.29.js
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

// Mirror test/engine-legacy.js: use a local debug/release engine build when
// present and ENGINE_PATH is not explicitly configured.
if (!process.env.ENGINE_PATH) {
  const candidates = [
    path.join(root, 'engine', 'target', 'debug', 'bypassx-deobf.exe'),
    path.join(root, 'engine', 'target', 'release', 'bypassx-deobf.exe'),
    path.join(root, 'engine', 'target', 'debug', 'bypassx-deobf'),
    path.join(root, 'engine', 'target', 'release', 'bypassx-deobf'),
  ];
  const local = candidates.find((p) => fs.existsSync(p));
  if (local) process.env.ENGINE_PATH = local;
}

const { CONFIG } = await import('../src/config.js');
const { deobfuscate } = await import('../src/pipeline.js');
const engine = await import('../src/engine.js');
const { isCleanSource } = await import('../src/clean-input.js');
const { successReply } = await import('../src/replies.js');
const {
  cacheKeyFor, cacheGet, cacheSet, clearResultCache, resultCacheStats,
  cacheInflightGet, cacheInflightSet, cacheInflightDelete, cloneResult,
} = await import('../src/result-cache.js');

let pass = 0;
let fail = 0;
function ok(name, fn) {
  try {
    fn();
    console.log(`  ✓ ${name}`);
    pass += 1;
  } catch (e) {
    console.error(`  ✗ ${name}\n    ${e?.stack || e}`);
    fail += 1;
  }
}
async function okAsync(name, fn) {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
    pass += 1;
  } catch (e) {
    console.error(`  ✗ ${name}\n    ${e?.stack || e}`);
    fail += 1;
  }
}

const PLAIN_LUA = Buffer.from(
  'local greeting = "hello"\n'
  + 'local function shout(s)\n'
  + '  return string.upper(s) .. "!"\n'
  + 'end\n'
  + 'print(shout(greeting))\n',
  'utf8',
);
const PLAIN_JS = Buffer.from(
  'const add = (a, b) => a + b;\n'
  + 'console.log(add(2, 3));\n',
  'utf8',
);
const LUARMOR = fs.readFileSync(path.join(root, 'test', 'fixtures', 'thirdparty', 'luarmor-obf.lua'));

console.log('v2.29.0 speed + honesty:');

// ---- clean-input fast path ---------------------------------------------------

ok('isCleanSource accepts verified plain Lua and JS with zero signals', () => {
  const lua = isCleanSource(PLAIN_LUA, { lang: 'lua', filename: 'plain.lua' });
  assert.ok(lua, 'plain Lua must qualify');
  assert.equal(lua.lang, 'lua');
  assert.equal(lua.verification.status, 'verified');
  const js = isCleanSource(PLAIN_JS, { lang: 'js', filename: 'plain.js' });
  assert.ok(js, 'plain JS must qualify');
  assert.equal(js.lang, 'js');
  assert.equal(js.verification.status, 'verified');
  assert.ok(isCleanSource(Buffer.from('print("hi")\n'), { lang: 'lua' }), 'one-liner Lua must qualify');
});

ok('isCleanSource rejects obfuscation markers, detection hits, binary and unknown language', () => {
  const rejected = [
    ['loadstring("x")()', { lang: 'lua' }],
    ['while true do end', { lang: 'lua' }],
    ['local x = bit32.bxor(1, 2)', { lang: 'lua' }],
    ['local x = string.char(104, 105)', { lang: 'lua' }],
    ['-- This file was protected using Luraph Obfuscator', { lang: 'lua' }],
    ['local _0xabc123 = 1', { lang: 'lua' }],
    ['eval("2 + 2")', { lang: 'js' }],
    ['local x = 1\n', { lang: 'unknown' }],
    ['print("hi")\n', { lang: 'lua', detection: { best: { confidence: 60 }, candidates: [{ confidence: 60 }] } }],
  ];
  for (const [src, opts] of rejected) {
    assert.equal(
      isCleanSource(Buffer.from(src, 'utf8'), { filename: 'x.lua', ...opts }),
      null,
      `must reject: ${JSON.stringify(src)}`,
    );
  }
  assert.equal(isCleanSource(Buffer.from('\x1bLua\x53\x00', 'latin1'), { lang: 'lua' }), null, 'binary chunk must reject');
  assert.equal(isCleanSource(Buffer.alloc(0), { lang: 'lua' }), null, 'empty buffer must reject');
});

ok('isCleanSource does not swallow the vm-ifchain VM fixture', () => {
  const vm = fs.readFileSync(path.join(root, 'test', 'fixtures', 'vm-ifchain.lua'));
  assert.equal(isCleanSource(vm, { lang: 'lua', filename: 'vm-ifchain.lua' }), null);
});

await okAsync('plain Lua returns verbatim as No Obfuscation Detected via the clean-input stage', async () => {
  clearResultCache();
  const stages = [];
  const r = await deobfuscate({
    buffer: PLAIN_LUA,
    filename: 'v29-plain-lua.lua',
    onStage: (name, detail) => stages.push({ name, detail }),
  });
  assert.equal(r.ok, true);
  assert.equal(r.cleanInput, true);
  assert.equal(r.verification.status, 'verified');
  assert.ok(r.code.includes('local greeting = "hello"'), 'source must be returned verbatim');
  assert.ok(stages.some((s) => s.name === 'clean-input'), 'clean-input stage missing');
  const names = stages.map((s) => s.name);
  for (const forbidden of ['auto', 'sweep', 'vm-lift', 'lua-peel']) {
    assert.ok(!names.includes(forbidden), `clean input must not spawn ${forbidden}`);
  }
  assert.equal((r.layers || []).length, 1);
  assert.equal(r.isFallback, undefined);
});

await okAsync('plain JavaScript returns verbatim as clean input', async () => {
  const r = await deobfuscate({ buffer: PLAIN_JS, filename: 'v29-plain-js.js' });
  assert.equal(r.ok, true);
  assert.equal(r.cleanInput, true);
  assert.equal(r.lang, 'js');
  assert.equal(r.verification.status, 'verified');
  assert.ok(r.code.includes('const add = (a, b) => a + b;'));
});

await okAsync('clean-input reply is labelled No Obfuscation Detected, never Complete', async () => {
  const r = await deobfuscate({ buffer: PLAIN_LUA, filename: 'v29-plain-reply.lua' });
  const payload = successReply(r, null, 'v29-plain-reply.lua');
  const json = JSON.stringify(payload.components.map((c) => (typeof c.toJSON === 'function' ? c.toJSON() : c)));
  assert.ok(json.includes('No Obfuscation Detected'), 'clean title missing');
  assert.ok(json.includes('Clean Source'), 'clean tier label missing');
  assert.ok(!json.includes('Deobfuscation Complete'), 'clean input must not claim full deobfuscation');
});

await okAsync('real VM fixture still devirtualizes through vm-lift (clean path guard)', async () => {
  clearResultCache();
  const vm = fs.readFileSync(path.join(root, 'test', 'fixtures', 'vm-ifchain.lua'));
  const r = await deobfuscate({ buffer: vm, filename: 'v29-vm-ifchain-guard.lua' });
  assert.equal(r.ok, true);
  assert.ok(!r.cleanInput, 'VM fixture must not take the clean-input path');
  const names = (r.stages || []).map((s) => s.name);
  assert.ok(names.includes('vm-lift:hit'), `vm-lift must hit; got ${JSON.stringify(names)}`);
  assert.ok(/Hello from the if-chain VM/.test(r.code || ''), 'devirtualized output missing fixture string');
});

// ---- result cache ------------------------------------------------------------

ok('cacheKeyFor isolates filename / hintId / forced / timeout and rejects uncacheable input', () => {
  const buf = Buffer.from('local x = 1\nprint(x)\n');
  const base = cacheKeyFor({ buffer: buf, filename: 'a.lua' });
  assert.ok(base);
  assert.equal(cacheKeyFor({ buffer: Buffer.from('local x = 1\nprint(x)\n'), filename: 'a.lua' }), base, 'identical request = identical key');
  assert.notEqual(cacheKeyFor({ buffer: buf, filename: 'b.lua' }), base, 'filename must be part of the key');
  assert.notEqual(cacheKeyFor({ buffer: buf, filename: 'a.lua', hintId: 'luraph' }), base, 'hintId must be part of the key');
  assert.notEqual(
    cacheKeyFor({ buffer: buf, filename: 'a.lua', forced: { id: 'luraph', tag: 'lua' } }),
    base,
    'forced family must be part of the key',
  );
  assert.notEqual(
    cacheKeyFor({ buffer: buf, filename: 'a.lua', forced: { id: 'luraph', tag: 'lua' } }),
    cacheKeyFor({ buffer: buf, filename: 'a.lua', forced: { id: 'moonsec_v3', tag: 'ms3' } }),
    'distinct forced families must not collide',
  );
  assert.notEqual(cacheKeyFor({ buffer: buf, filename: 'a.lua', timeoutMs: 180000 }), cacheKeyFor({ buffer: buf, filename: 'a.lua', timeoutMs: 60000 }), 'budget must be part of the key');
  assert.equal(cacheKeyFor({ buffer: buf, filename: 'a.lua', timeoutMs: 0 }), null, 'zero budget must bypass the cache');
  assert.equal(cacheKeyFor({ buffer: Buffer.alloc(0), filename: 'a.lua' }), null, 'empty buffer not cacheable');
  assert.equal(cacheKeyFor({ buffer: 'not a buffer', filename: 'a.lua' }), null, 'non-buffer not cacheable');
  assert.equal(cacheKeyFor({ buffer: Buffer.alloc(4 * 1024 * 1024 + 1), filename: 'a.lua' }), null, 'oversize buffer not cacheable');
});

ok('cache stores, hits, evicts (bounded) and cloneResult isolates nested objects', () => {
  clearResultCache();
  const mk = (i) => ({
    ok: true,
    code: `print(${i})`,
    recoveredSize: 10,
    stages: [{ name: 'detect', detail: 'x' }],
    verification: { status: 'verified' },
    detected: { id: 'unknown', evidence: ['e'], candidates: [{ id: 'a', evidence: ['c'] }] },
    outputBuffer: Buffer.from([1, 2, 3]),
    residual: { confidence: 0, signals: ['s'] },
  });
  cacheSet('k1', mk(1));
  const hit = cacheGet('k1');
  assert.ok(hit, 'stored entry must be retrievable');
  const copy = cloneResult(hit);
  copy.stages[0].name = 'mutated';
  copy.verification.status = 'failed';
  copy.detected.evidence.push('mutated');
  copy.detected.candidates[0].evidence.push('mutated');
  copy.outputBuffer[0] = 99;
  copy.residual.signals.push('mutated');
  assert.equal(hit.stages[0].name, 'detect', 'stage mutation leaked into cache');
  assert.equal(hit.verification.status, 'verified', 'verification mutation leaked into cache');
  assert.deepEqual(hit.detected.evidence, ['e'], 'detected.evidence mutation leaked');
  assert.deepEqual(hit.detected.candidates[0].evidence, ['c'], 'candidate evidence mutation leaked');
  assert.equal(hit.outputBuffer[0], 1, 'outputBuffer mutation leaked');
  assert.deepEqual(hit.residual.signals, ['s'], 'residual signals mutation leaked');

  // bounded LRU: 64 max entries — inserting 70 evicts the oldest keys.
  for (let i = 0; i < 70; i += 1) cacheSet(`lru-${i}`, mk(i));
  assert.ok(resultCacheStats().entries <= 64, `cache grew past bound: ${resultCacheStats().entries}`);
  assert.equal(cacheGet('lru-0'), null, 'oldest entries must be evicted');
  assert.ok(cacheGet('lru-69'), 'newest entry must survive');
  assert.ok(resultCacheStats().evictions > 0, 'eviction counter must advance');

  // inflight bookkeeping
  const p = Promise.resolve({ ok: true });
  cacheInflightSet('if-1', p);
  assert.equal(cacheInflightGet('if-1'), p, 'inflight lookup must return the stored promise');
  assert.ok(resultCacheStats().deduped >= 1, 'joining inflight must count as deduped');
  cacheInflightDelete('if-1');
  assert.equal(cacheInflightGet('if-1'), null, 'inflight entry must clear');
});

await okAsync('pipeline serves a repeat upload from cache with a cache-hit stage and stable result', async () => {
  clearResultCache();
  const firstStages = [];
  const first = await deobfuscate({
    buffer: LUARMOR,
    filename: 'v29-cache-luarmor.lua',
    onStage: (name) => firstStages.push(name),
  });
  assert.equal(first.ok, true);
  assert.ok(!first.cacheHit, 'first run is not a cache hit');
  assert.ok(!firstStages.includes('cache-hit'));

  const secondStages = [];
  const t0 = Date.now();
  const second = await deobfuscate({
    buffer: LUARMOR,
    filename: 'v29-cache-luarmor.lua',
    onStage: (name) => secondStages.push(name),
  });
  assert.equal(second.cacheHit, true, 'second identical upload must hit the cache');
  assert.deepEqual(secondStages, ['cache-hit'], 'cache hit must notify the stage observer');
  assert.equal(second.code, first.code);
  assert.equal(second.how, first.how);
  assert.equal(second.durationMs, first.durationMs);
  assert.ok(Date.now() - t0 < 500, 'cache hit should be near-instant');

  // Mutating the served copy must not corrupt the cached entry.
  second.stages[0].name = 'tampered';
  second.verification = { status: 'failed', detail: 'tampered' };
  const third = await deobfuscate({ buffer: LUARMOR, filename: 'v29-cache-luarmor.lua' });
  assert.equal(third.cacheHit, true);
  assert.notEqual(third.stages[0].name, 'tampered', 'cached stages were mutated through a returned clone');
  assert.equal(third.verification.status, first.verification.status, 'cached verification was mutated through a returned clone');
});

await okAsync('concurrent identical uploads dedupe onto one execution', async () => {
  clearResultCache();
  const args = { buffer: LUARMOR, filename: 'v29-dedupe-luarmor.lua' };
  const [a, b] = await Promise.all([deobfuscate(args), deobfuscate(args)]);
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.equal(a.code, b.code);
  const hits = [a, b].filter((r) => r.cacheHit);
  assert.equal(hits.length, 1, 'exactly the joined caller should be marked cacheHit');
  assert.ok(resultCacheStats().deduped >= 1, 'dedupe counter must advance');
  // After completion the entry is stored, so a third call is a plain cache hit.
  const c = await deobfuscate(args);
  assert.equal(c.cacheHit, true);
});

await okAsync('pinned hintId never reuses the clean-input cache entry', async () => {
  clearResultCache();
  const clean = await deobfuscate({ buffer: PLAIN_LUA, filename: 'v29-pin-luraph.lua' });
  assert.equal(clean.cleanInput, true);
  const pinned = await deobfuscate({ buffer: PLAIN_LUA, filename: 'v29-pin-luraph.lua', hintId: 'luraph' });
  assert.equal(pinned.ok, true);
  assert.ok(!pinned.cleanInput, 'pinned request must not take the clean-input fast path');
  assert.notEqual(pinned.code, clean.code);
});

// ---- static Luraph v14 wire fast lane ----------------------------------------

const BLOX = fs.readFileSync(path.join(root, 'test', 'fixtures', 'thirdparty', 'bloxfruits-luraph14-obf.lua'));

await okAsync('v14 wire loader unwraps statically in seconds and is labelled partial', async () => {
  clearResultCache();
  const t0 = Date.now();
  const r = await deobfuscate({ buffer: BLOX, filename: 'v29-wire-blox.lua' });
  const ms = Date.now() - t0;
  assert.equal(r.ok, true);
  const names = (r.stages || []).map((s) => s.name);
  assert.ok(names.includes('luraph14-wire:hit'), `wire lane must hit: ${JSON.stringify(names)}`);
  assert.ok(!names.includes('luraph14x:attempt'), 'wire fast lane must bypass the Python v14x lane');
  assert.ok(ms < 5000, `wire lane took ${ms}ms (expected < 5s)`);
  assert.equal(r.isPartial, true, 'VM interpreter chunk must be labelled partial, never full source');
  assert.equal(r.verification.status, 'verified', 'delivered chunk must be syntax-verified');
  assert.ok(/wire unwrapped statically/.test(r.how || ''), `unexpected how: ${r.how}`);
  assert.equal((r.layers || []).length, 1, 'wire result must be terminal (no L2 re-peel)');
  assert.ok(!names.some((n) => n.startsWith('L2:')), 'no second peel pass may run on a wire result');
  assert.ok(/local\s+t\s*=\s*\.\.\./.test(r.code || ''), 'recovered VM chunk head missing');
});

await okAsync('v14 wire result reply is Partial Recovery, never Complete', async () => {
  const r = await deobfuscate({ buffer: BLOX, filename: 'v29-wire-blox.lua' });
  const payload = successReply(r, null, 'v29-wire-blox.lua');
  const json = JSON.stringify(payload.components.map((c) => (typeof c.toJSON === 'function' ? c.toJSON() : c)));
  assert.ok(json.includes('Partial Recovery'), 'wire result must be presented as partial');
  assert.ok(!json.includes('Deobfuscation Complete'), 'wire result must not claim full deobfuscation');
});

// ---- legacy engine sweep skip + terminal fallback peel -----------------------

const probe = await engine.probe();
if (probe.available && probe.legacy) {
  await okAsync('legacy engine: family sweep is skipped and fallback static-peel is terminal', async () => {
    clearResultCache();
    const r = await deobfuscate({ buffer: LUARMOR, filename: 'v29-legacy-sweep.lua' });
    assert.equal(r.ok, true);
    const names = (r.stages || []).map((s) => s.name);
    assert.ok(names.includes('auto'), `engine auto lane should have run: ${JSON.stringify(names)}`);
    assert.ok(!names.some((n) => /^sweep/.test(n)), `legacy engine must not spawn the 14-family sweep: ${JSON.stringify(names)}`);
    assert.equal(r.isFallback, true, 'luarmor on legacy engine must land on the static-peel fallback');
    assert.equal((r.layers || []).length, 1, 'fallback peel must be terminal (single pass)');
    assert.ok(!names.some((n) => n.startsWith('L2:')), 'no second peel pass may run on a fallback result');
  });
} else {
  console.log('  • legacy 0.1.0 engine not available — sweep/fallback e2e checks skipped');
}

console.log(`\nv2.29: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
