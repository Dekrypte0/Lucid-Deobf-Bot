/**
 * container-upgrades suite (v2.39.0) — native runtimes, the native Lua 5.3
 * jail, bytecode disassembly, dual-grammar deep verify and the family
 * adapters' graceful-absence contracts.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const RUNTIMES = path.join(here, '..', 'vendor', 'runtimes');

test('native runtimes present (5.3 / 5.4 / luajit)', () => {
  for (const [sub, bin] of [['lua5.3', 'lua'], ['lua5.4', 'lua'], ['luajit', 'luajit']]) {
    const p = path.join(RUNTIMES, sub, bin);
    assert.ok(fs.existsSync(p) && fs.statSync(p).size > 100_000, `${sub}/${bin} built`);
  }
});

test('native Lua 5.3 jail captures load() chunks (64-bit semantics)', { timeout: 60_000 }, async () => {
  const { hasLua53, runLua53Jailed } = await import('../src/lua53-runner.js');
  assert.equal(hasLua53(), true);
  const sample = [
    'local src = "return 18446744073709551615 + 0 -- 64-bit int"',
    'local f = loadstring(src)',
    'print("captured chunk", f())',
  ].join('\n');
  const tmp = path.join(RUNTIMES, `.jail-test-${process.pid}.lua`);
  fs.writeFileSync(tmp, sample);
  try {
    const r = await runLua53Jailed(tmp, { timeoutMs: 30_000 });
    assert.equal(r.ok, true, `jail runs (${r.error || ''})`);
    assert.ok((r.chunks || []).length >= 1, 'loadstring chunk captured');
    assert.match(r.chunks[0].prefix, /18446744073709551615/);
  } finally {
    try { fs.unlinkSync(tmp); } catch { /* best-effort */ }
  }
});

test('bytecode disassembly: luac 5.3 listing from compiled chunk', { timeout: 60_000 }, async () => {
  const { decompileLuaBytecode } = await import('../src/bytecode-decompile.js');
  const luac = path.join(RUNTIMES, 'lua5.3', 'luac');
  const src = path.join(RUNTIMES, `.bc-src-${process.pid}.lua`);
  const out = `${src}.out`;
  fs.writeFileSync(src, 'local a = 40 local b = 2 print(a + b)\n');
  const { spawnSync } = await import('node:child_process');
  const c = spawnSync(luac, ['-o', out, src]);
  assert.equal(c.status, 0, 'luac compiles');
  const buf = fs.readFileSync(out);
  const r = await decompileLuaBytecode(buf, { filename: 'test.luac' });
  assert.equal(r?.ok, true, `disasm ok (${r?.error || ''})`);
  assert.match(r.code, /disassembly|LOADK|ADD|move/i);
  try { fs.unlinkSync(src); fs.unlinkSync(out); } catch { /* best-effort */ }
});

test('dual-grammar deep verify: lua5.4 native compile gate', { timeout: 60_000 }, async () => {
  const { verifyCodeDeep } = await import('../src/validate.js');
  const ok = await verifyCodeDeep('local a = 1 return a', { lang: 'lua', filename: 'x.lua' });
  assert.equal(ok.status, 'verified');
  assert.equal(ok.deep?.ok, true, `native lua5.4 compile passes (${JSON.stringify(ok.deep)})`);
  const bad = await verifyCodeDeep('local a = ) (', { lang: 'lua', filename: 'x.lua' });
  assert.equal(bad.status, 'failed');
});

test('family adapters keep the graceful-absence contract', async () => {
  const mods = ['fulcrum', 'centurion', 'voltdeob', 'luast', 'luaq', 'ironbrew1', 'luraph143'];
  for (const m of mods) {
    const mod = await import(`../src/${m}.js`);
    const has = mod[`has${m.charAt(0).toUpperCase()}${m.slice(1).replace('143', '')}`] ?? null;
    // whatever the vendor state, calling the has* probe must never throw
    if (typeof has === 'function') assert.equal(typeof has(), 'boolean');
  }
  const deob = await import('../src/flowauth.js');
  assert.equal(deob.isFlowAuthUrl('https://flowauth.gg/s/x'), true);
  assert.equal(deob.hasFlowAuth(), false);
});
