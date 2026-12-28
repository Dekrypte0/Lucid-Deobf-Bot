/**
 * Vendored Luraph v15 full-source devirtualizer suite.
 *
 * Exercises the vendored MIT engine (vendor/luraph-v15, caomod2077/
 * Deobfuscator-Luraph-V15) through the bot's own hardened runner:
 *   • availability probe
 *   • full-source recovery on a real closure-maker-layout v15 sample
 *     (170 KB obfuscated → `print("hello")`) through the CFG+SSA lift
 *   • hybrid v15.1 layouts have no closure makers: the lift is unavailable and
 *     the behaviour-trace fallback is returned, labelled partial when the
 *     emulator run aborts (never advertised as a devirtualization)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const sample = path.join(root, 'test', 'fixtures', 'luraph-v15-closure-maker-sample.lua');
const hybrid = path.join(root, 'test', 'fixtures', 'luraph-v15.1-real-sample.lua');
const linkedSample = path.join(root, 'test', 'fixtures', 'luraph-v15.1-cf96f658de290478.lua');

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('probeExtEngine: vendor tree + binaries + python3', async () => {
  const { probeExtEngine } = await import(pathToFileURL(path.join(root, 'src', 'luraph15-ext.js')).href);
  const p = probeExtEngine();
  assert.equal(p.available, true, `engine unavailable: ${p.reason}`);
  assert.ok(fs.existsSync(path.join(root, 'vendor', 'luraph-v15', 'LICENSE')), 'vendor LICENSE missing');
});

test('runExtDeobf: closure-maker v15 sample → full source', async () => {
  if (!fs.existsSync(sample)) this.skip();
  const { runExtDeobf } = await import(pathToFileURL(path.join(root, 'src', 'luraph15-ext.js')).href);
  const text = fs.readFileSync(sample, 'utf8');
  const r = await runExtDeobf(text, { timeoutMs: 150_000, version: 'v15' });
  assert.ok(r, 'ext engine returned null on a known-good sample');
  assert.match(r.code, /print\("hello"\)/, `output missing ground truth: ${r.code.slice(0, 200)}`);
  assert.equal(r.verification.status, 'verified');
  fs.writeFileSync(path.join(root, 'var', 'test-ext-output.lua'), r.code);
}, 200_000);

test('runExtDeobf: hybrid v15.1 fixture → verified payload source (devirt or trace)', async () => {
  if (!fs.existsSync(hybrid)) this.skip();
  const { runExtDeobf } = await import(pathToFileURL(path.join(root, 'src', 'luraph15-ext.js')).href);
  const text = fs.readFileSync(hybrid, 'utf8');
  const t0 = Date.now();
  const r = await runExtDeobf(text, { timeoutMs: 60_000, version: 'v15.1' });
  const secs = (Date.now() - t0) / 1000;
  // With a runnable Luau runtime (2zvh build on this host) the vendored
  // engine's CFG+SSA lift recovers the payload directly; the behaviour-trace
  // phase remains the fallback when the lift cannot read a layout.
  assert.ok(r, 'engine should recover the payload source');
  assert.ok(r.phase === 'devirt' || r.phase === 'trace', `unexpected phase: ${r.phase}`);
  assert.equal(r.verification.status, 'verified');
  assert.match(r.code, /Instance\.new\("Folder"\)/, `output missing recovered payload: ${r.code.slice(0, 200)}`);
  assert.match(r.code, /ScreenGui/);
  assert.match(r.code, /Path2D/);
  assert.ok(r.code.length < text.length / 10, 'recovered source should be far smaller than the obfuscated input');
  assert.ok(secs < 70, `recovery took too long: ${secs}s`);
  fs.writeFileSync(path.join(root, 'var', 'test-ext-trace-output.lua'), r.code);
}, 90_000);

test('full bot pipeline: v15.1 fixture uses dedicated recovery before generic VM lift', async () => {
  if (!fs.existsSync(hybrid)) this.skip();
  const { deobfuscate } = await import(pathToFileURL(path.join(root, 'src', 'pipeline.js')).href);
  const buffer = fs.readFileSync(hybrid);
  const result = await deobfuscate({ buffer, filename: path.basename(hybrid) });
  assert.equal(result.ok, true);
  assert.equal(result.verification.status, 'verified');
  assert.ok(result.stages.some((s) => s.name === 'luraph15:ext-hit'), 'dedicated v15 recovery should produce output');
  assert.ok(!result.stages.some((s) => s.name === 'vm-lift'), 'should avoid generic VM lift on this known v15 layout');
  assert.match(result.code, /Instance\.new\("Folder"\)/);
}, 90_000);

test('full bot pipeline: unsupported v15 layout attempts jailed recovery then still returns output', async () => {
  const { deobfuscate } = await import(pathToFileURL(path.join(root, 'src', 'pipeline.js')).href);
  const source = Buffer.from('-- This file was protected using Luraph Obfuscator v15.1\nlocal k=123\nreturn function(x) return x+k end\n');
  const result = await deobfuscate({ buffer: source, filename: 'unsupported-v15.lua' });
  assert.equal(result.ok, true);
  assert.ok(result.code.length > 0, 'must return a nonempty fallback artifact');
  assert.ok(result.stages.some((s) => s.name === 'vm-lift'), 'unknown v15 layouts should still get a jailed VM recovery attempt');
  assert.ok(result.stages.some((s) => s.name === 'static-peel:hit'), 'a fallback artifact must still be sent when dynamic recovery misses');
}, 30_000);

test('linked terrorlua cf96 sample: verified payload source, trace-abort still labelled partial', async () => {
  if (!fs.existsSync(linkedSample)) this.skip();
  const { deobfuscate } = await import(pathToFileURL(path.join(root, 'src', 'pipeline.js')).href);
  const buffer = fs.readFileSync(linkedSample);
  const result = await deobfuscate({ buffer, filename: path.basename(linkedSample) });
  assert.equal(result.ok, true);
  assert.equal(result.isFallback, undefined, 'must not return static inventory fallback');
  assert.equal(result.verification.status, 'verified');
  assert.ok(result.stages.some((s) => s.name === 'luraph15:ext-hit'));
  assert.ok(result.code.length < buffer.length / 10, 'recovered source should be substantially smaller than wrapper');
  assert.match(result.code, /Instance\.new\("Folder"\)/);
  assert.match(result.code, /ScreenGui/);
  assert.match(result.code, /Path2D/);
  if (/partial behaviour trace/i.test(result.how || '')) {
    assert.match(result.partialNote || '', /Run status: aborted/i,
      'an emulator-aborted trace must be identified as partial, never advertised as full source');
  } else {
    assert.match(result.how || '', /devirtuali[sz]ation/i, 'devirt hit must say so');
    assert.match(result.partialNote || '', /devirtualization/i, 'devirt caveat must be recorded');
  }
}, 60_000);

test('ext lane labels a trace fallback honestly, never as a CFG+SSA devirtualization', async () => {
  if (!fs.existsSync(hybrid) || !fs.existsSync(sample)) this.skip();
  const { runExtDeobf } = await import(pathToFileURL(path.join(root, 'src', 'luraph15-ext.js')).href);
  const r = await runExtDeobf(fs.readFileSync(hybrid, 'utf8'), { timeoutMs: 60_000, version: 'v15.1' });
  assert.ok(r, 'hybrid fixture should yield a verified result or trace');
  if (r.phase === 'trace') {
    assert.equal(r.complete, /^finished\b/i.test(r.runStatus || ''), 'trace completeness must follow the emulator run status');
    if (!r.complete) {
      assert.match(r.how, /PARTIAL/, 'an aborted trace must be marked PARTIAL in its how');
      assert.ok(!/CFG\+SSA lift/.test(r.how), 'a trace must not be described as a CFG+SSA lift');
    }
  } else {
    assert.equal(r.phase, 'devirt');
    assert.match(r.how, /CFG\+SSA lift/);
  }
  // The closure-maker sample is a real lift: tiny ground-truth output and a
  // reported function/unlifted count from the devirt diagnostics.
  const dev = await runExtDeobf(fs.readFileSync(sample, 'utf8'), { timeoutMs: 90_000, version: 'v15' });
  assert.ok(dev, 'closure-maker sample must lift');
  assert.equal(dev.phase, 'devirt');
  assert.equal(dev.complete, true);
  assert.match(dev.code, /print\("hello"\)/);
  assert.ok(dev.functions >= 1, `expected lifted function count, got ${dev.functions}`);
  assert.equal(typeof dev.unlifted, 'number', 'expected unlifted-block count from diagnostics');
}, 180_000);

test('comment-only devirtualizer diagnostics are rejected, not delivered as a hit', async () => {
  // A v15.2 build whose emulator errored produced a 337-byte block of
  // comment-only stack frames from the vendored engine's devirt path. It
  // passed syntax verification and was advertised as a CFG+SSA lift before
  // hasSubstantiveLua() gated the ext lane; the lane must now fall through.
  const { hasSubstantiveLua } = await import(pathToFileURL(path.join(root, 'src', 'validate.js')).href);
  const diagnostic = [
    '  --   Script:3 function mT',
    '    --   Script:3',
    '    --   C:<host>/AppData/Local/Temp/deobf_node_ttV6JD/input.deobf.luau.harness.luau:5482',
    '    --',
  ].join('\n') + '\n\n';
  assert.equal(hasSubstantiveLua(diagnostic), false, 'comment-only diagnostics must not count as recovered source');
  const extSrc = fs.readFileSync(path.join(root, 'src', 'luraph15-ext.js'), 'utf8');
  assert.match(extSrc, /hasSubstantiveLua\(code\)/, 'ext devirt path must gate on hasSubstantiveLua');
}, 10_000);

test('opaque Lua VM heuristic: large numeric dispatcher candidate is selected, ordinary code is not', async () => {
  const { isOpaqueLuaVmCandidate } = await import(pathToFileURL(path.join(root, 'src', 'pipeline.js')).href);
  assert.equal(isOpaqueLuaVmCandidate(Buffer.from('local x=1; return x')), false);
  const lines = ['while true do'];
  for (let i = 0; i < 7000; i += 1) lines.push(`local a=${1234567 + i}; a=a+1;`);
  lines.push('end');
  assert.equal(isOpaqueLuaVmCandidate(Buffer.from(lines.join('\\n'))), true);
}, 10_000);

let failed = 0;
for (const t of tests) {
  try {
    await t.fn.call(t);
    console.log(`  PASS ${t.name}`);
  } catch (e) {
    failed += 1;
    console.error(`  FAIL ${t.name}`);
    console.error(`    ${String(e && e.message || e).split('\n').slice(0, 6).join('\n    ')}`);
  }
}
if (failed) {
  console.error(`\n${failed} test(s) FAILED`);
  process.exit(1);
}
console.log(`\n${tests.length} passed, 0 failed`);
