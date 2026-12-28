/**
 * Vendored Luraph v15 full-source devirtualizer suite.
 *
 * Exercises the vendored MIT engine (vendor/luraph-v15, caomod2077/
 * Deobfuscator-Luraph-V15) through the bot's own hardened runner:
 *   • availability probe
 *   • full-source recovery on a real closure-maker-layout v15 sample
 *     (170 KB obfuscated → `print("hello")`) through the CFG+SSA lift
 *   • hybrid v15.1 layouts have no closure makers: the lift is unavailable and
 *     the emulator only executes Luraph's injected anti-analysis probe suite
 *     (Folder/ScreenGui/Path2D), so the trace is rejected as probe-only rather
 *     than delivered as recovered source
 *   • a build whose emulator actually reaches user code returns the behaviour
 *     trace labelled honestly (never advertised as a CFG+SSA devirtualization)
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
const replicaTrace = path.join(root, 'test', 'fixtures', 'luraph-v15.1-replica-trace-sample.lua');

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

test('runExtDeobf: hybrid v15.1 fixture yields only Luraph probe suite → rejected', async () => {
  if (!fs.existsSync(hybrid)) this.skip();
  const { runExtDeobf } = await import(pathToFileURL(path.join(root, 'src', 'luraph15-ext.js')).href);
  const text = fs.readFileSync(hybrid, 'utf8');
  const t0 = Date.now();
  const r = await runExtDeobf(text, { timeoutMs: 60_000, version: 'v15.1' });
  const secs = (Date.now() - t0) / 1000;
  // The emulator aborts inside Luraph's injected anti-analysis probe suite
  // (throwaway Folder/ScreenGui/Frame/Path2D tree), so the only statements it
  // can record are probe code, never the payload (print("blah blah")). The
  // ext lane must reject that trace instead of advertising it as source.
  assert.equal(r, null, `probe-only trace must be rejected, got: ${r && r.code.slice(0, 200)}`);
  assert.ok(secs < 70, `probe rejection took too long: ${secs}s`);
}, 90_000);

test('full bot pipeline: v15.1 fixture prefers pes full lift over ext probe trace', async () => {
  if (!fs.existsSync(hybrid)) this.skip();
  const { deobfuscate } = await import(pathToFileURL(path.join(root, 'src', 'pipeline.js')).href);
  const buffer = fs.readFileSync(hybrid);
  const result = await deobfuscate({ buffer, filename: path.basename(hybrid) });
  assert.equal(result.ok, true);
  assert.equal(result.verification.status, 'verified');
  // On v15.1 the older ext engine only executes the injected anti-analysis
  // probe suite (throwaway Folder/ScreenGui/Path2D objects) before the
  // emulator aborts. pes-151 statically lifts the real payload instead.
  assert.ok(result.stages.some((s) => s.name === 'luraph15:pes-hit'), `expected pes full lift, got stages: ${result.stages.map((s) => s.name).join(', ')}`);
  assert.ok(!result.stages.some((s) => s.name === 'vm-lift'), 'should avoid generic VM lift on this known v15 layout');
  assert.match(result.code, /print\("blah blah"\)/);
  assert.doesNotMatch(result.code, /Instance\.new\("Folder"\)/, 'must not deliver the Luraph anti-analysis probe suite as recovered source');
  assert.match(result.partialNote || '', /devirtuali[sz](?:ation|er)/i, 'devirt caveat must be recorded');
}, 90_000);

test('full bot pipeline: unsupported v15 layout attempts jailed recovery then still returns output', async () => {
  const { deobfuscate } = await import(pathToFileURL(path.join(root, 'src', 'pipeline.js')).href);
  const source = Buffer.from('-- This file was protected using Luraph Obfuscator v15.1\nlocal k=123\nreturn function(x) return x+k end\n');
  const result = await deobfuscate({ buffer: source, filename: 'unsupported-v15.lua' });
  assert.equal(result.ok, true);
  assert.ok(result.code.length > 0, 'must return a nonempty fallback artifact');
  assert.ok(result.stages.some((s) => s.name === 'vm-lift'), 'unknown v15 layouts should still get a jailed VM recovery attempt');
  assert.ok(result.stages.some((s) => s.name === 'static-peel:hit'), 'a fallback artifact must still be sent when dynamic recovery misses');
  // The priority v15 lane already ran (and missed) the offline ext engine;
  // the generic harvest tier must not spawn it a second time.
  const extAttempts = result.stages.filter((s) => s.name === 'luraph15:ext-attempt').length;
  assert.equal(extAttempts, 1, `priority ext miss must not be retried by harvest (saw ${extAttempts} attempts)`);
}, 30_000);

test('linked terrorlua cf96 sample: full pipeline prefers pes lift over probe-suite trace', async () => {
  if (!fs.existsSync(linkedSample)) this.skip();
  const { deobfuscate } = await import(pathToFileURL(path.join(root, 'src', 'pipeline.js')).href);
  const buffer = fs.readFileSync(linkedSample);
  const result = await deobfuscate({ buffer, filename: path.basename(linkedSample) });
  assert.equal(result.ok, true);
  assert.equal(result.isFallback, undefined, 'must not return static inventory fallback');
  assert.equal(result.verification.status, 'verified');
  // The ext emulator trace only reaches Luraph's injected probe suite here
  // (Folder/ScreenGui/Path2D) and aborts; pes-151 lifts the real checksum
  // payload statically, so the pipeline must prefer that full lift.
  assert.ok(result.stages.some((s) => s.name === 'luraph15:pes-hit'), `expected pes full lift, got stages: ${result.stages.map((s) => s.name).join(', ')}`);
  assert.ok(!result.stages.some((s) => s.name === 'vm-lift'), 'should avoid generic VM lift on this known v15 layout');
  assert.ok(result.code.length < buffer.length / 10, 'recovered source should be substantially smaller than wrapper');
  assert.match(result.code, /local flag = type\(54179540\) == "vector"/);
  assert.match(result.code, /CHECKSUM/);
  assert.doesNotMatch(result.code, /ScreenGui|Path2D|Instance\.new\("Folder"\)/, 'must not deliver the Luraph anti-analysis probe suite as recovered source');
  assert.match(result.how || '', /devirtuali[sz]ation/i, 'devirt hit must say so');
  assert.match(result.partialNote || '', /devirtuali[sz](?:ation|er)/i, 'devirt caveat must be recorded');
}, 60_000);

test('ext lane labels a genuine behaviour trace honestly, never as a CFG+SSA devirtualization', async () => {
  if (!fs.existsSync(replicaTrace) || !fs.existsSync(sample)) this.skip();
  const { runExtDeobf } = await import(pathToFileURL(path.join(root, 'src', 'luraph15-ext.js')).href);
  // Known ground truth: test/fixtures/luraph-v15.1-replica-trace-sample.lua is
  // the replica obfuscator's output for a payload that prints
  // "Hello, world" and the sum 1..10 (55). The ext emulator reaches the real
  // payload here (no probe-only abort), so the trace is delivered and must be
  // labelled as a behaviour trace, not a devirtualization.
  const r = await runExtDeobf(fs.readFileSync(replicaTrace, 'utf8'), { timeoutMs: 60_000, version: 'v15.1' });
  assert.ok(r, 'replica sample should yield a genuine behaviour trace');
  assert.equal(r.phase, 'trace');
  assert.equal(r.complete, /^finished\b/i.test(r.runStatus || ''), 'trace completeness must follow the emulator run status');
  assert.match(r.code, /print\("Hello, world", 55\)/, `ground-truth statement missing: ${r.code.slice(0, 200)}`);
  assert.match(r.how, /behaviour-trace recovery/i);
  assert.ok(!/CFG\+SSA lift/.test(r.how), 'a trace must not be described as a CFG+SSA lift');
  assert.equal(r.verification.status, 'verified');
  if (!r.complete) {
    assert.match(r.how, /PARTIAL/, 'an aborted trace must be marked PARTIAL in its how');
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

test('probe-only Luraph anti-analysis traces are detected; real payload code is not', async () => {
  const { isProbeOnlyTrace } = await import(pathToFileURL(path.join(root, 'src', 'validate.js')).href);
  const probe = [
    '-- run status: finished',
    'Instance.new("Folder")',
    'local ScreenGui = Instance.new("ScreenGui")',
    'local Frame = Instance.new("Frame")',
    'local Path2D = Instance.new("Path2D")',
    'Frame.Parent = ScreenGui',
    'Path2D.Parent = Frame',
    'Frame.Size = UDim2.new(0, 357, 0, 360)',
    'Path2D:GetLength()',
    'Path2D:SetControlPoints({ Path2DControlPoint.new(UDim2.new(0.25, -3, 0, -5)) })',
    'ScreenGui:Destroy()',
    'task.spawn(function(...)',
    '  task.wait(0)',
    'end)',
    'local connection = game.DescendantAdded:Connect(function(descendant)',
    '  -- [envlog] observed callback effects are recorded at the event\'s firing point',
    'end)',
    'connection:Disconnect()',
    'game.AttributeChanged:Wait()',
    'local HttpService = game:GetService("HttpService")',
    'HttpService.AttributeChanged:Wait()',
  ].join('\n');
  assert.equal(isProbeOnlyTrace(probe), true, 'pure probe suite must be recognised');
  assert.equal(isProbeOnlyTrace('print("Hello, world", 55)\n'), false);
  // A probe tree plus one genuine statement is not probe-only; keep it.
  assert.equal(isProbeOnlyTrace(probe + '\nprint("real payload")\n'), false);
  // Ordinary GUI code that creates a Frame is not a probe-only trace.
  assert.equal(isProbeOnlyTrace([
    'local frame = Instance.new("Frame")',
    'frame.Size = UDim2.new(0, 100, 0, 100)',
    'frame.Parent = game:GetService("Players").LocalPlayer.PlayerGui',
    'frame.MouseButton1Click:Connect(function() print("clicked") end)',
  ].join('\n')), false);
  // Obfuscated input (never a trace) is never classified as probe-only.
  assert.equal(isProbeOnlyTrace(fs.readFileSync(hybrid, 'utf8')), false);
  // The legacy "groundtruth" fixture is itself the probe suite.
  const probeFixture = path.join(root, 'test', 'fixtures', 'luraph-v15.1-real-groundtruth.lua');
  if (fs.existsSync(probeFixture)) assert.equal(isProbeOnlyTrace(fs.readFileSync(probeFixture, 'utf8')), true);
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
