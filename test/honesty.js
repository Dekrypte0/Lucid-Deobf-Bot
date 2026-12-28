/**
 * v2.28.0 honesty + accuracy gates regression suite.
 *
 * Locks down the rules that stopped false "Full Recovery" cards:
 *   • near-passthrough engine rewrites (`\13` vs `\013`, CRLF/LF, whitespace)
 *     are canonical echoes, not peels;
 *   • syntax-failed, unverified, and still-obfuscated candidates are rejected
 *     before they can be picked as recovered source;
 *   • replies reserve "Complete"/"Full Recovery" for clean, verified,
 *     non-fallback source — trace/constant-harvest notes, static peels, binary
 *     artifacts and failed syntax checks all downgrade honestly;
 *   • the Luraph v15 ext probe reports real Python 3.10+ availability and
 *     honours PYTHON_BIN with cache reset semantics.
 *
 * Run: node test/honesty.js
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { echoCanonical, evaluateEngineCandidate } from '../src/pipeline.js';
import { successReply } from '../src/replies.js';
import { residualObfuscation } from '../src/layers.js';
import { probeExtEngine, resetExtProbe, resolvePython } from '../src/luraph15-ext.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');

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

const detected = {
  id: 'luraph', name: 'Luraph', version: 'v15.0', confidence: 95, tier: 'full',
};

function baseResult(overrides = {}) {
  return {
    detected,
    stages: [{ name: 'detect' }, { name: 'verify' }],
    durationMs: 12,
    originalSize: 252_659,
    recoveredSize: 9_284,
    code: 'local answer = 42\nprint(answer)\n',
    codeName: 'recovered.lua',
    verification: { status: 'verified', lang: 'lua', detail: 'Lua syntax OK (fengari parse)' },
    how: 'Luraph v15 devirtualization (offline CFG+SSA lift)',
    readability: { score: 88, grade: 'clean' },
    ...overrides,
  };
}

function replyJson(payload) {
  return JSON.stringify(payload.components.map((c) => (typeof c.toJSON === 'function' ? c.toJSON() : c)));
}

/**
 * Realistic still-obfuscated Luraph wrapper: family banner, escape flood,
 * numeric VM array and dispatcher comparisons. Syntactically valid Lua so the
 * only reason to reject it is residual obfuscation (not a parse failure).
 */
function syntheticObfuscatedLua() {
  const nums = Array.from({ length: 520 }, (_, i) => String(10 + (i % 90))).join(', ');
  const escapes = Array.from({ length: 160 }, (_, i) => `\\${String(97 + (i % 26)).padStart(3, '0')}`).join('');
  return [
    '-- This file was protected using Luraph Obfuscator v15.0 [https://lura.ph/]',
    'local function _0x1a2b3c(_0x4d5e6f)',
    `  local _0x7a8b9c = {${nums}}`,
    `  local _0xabc123 = "${escapes}"`,
    '  local _0xkeep = 0',
    '  while true do',
    '    if _0xkeep == 101 then',
    '      _0xkeep = _0xkeep + 1',
    '    elseif _0xkeep >= 102 then',
    '      _0xkeep = bit32.bxor(_0xkeep, 103)',
    '    elseif _0xkeep <= 104 then',
    '      _0xkeep = bit32.band(_0xkeep, 105)',
    '    elseif _0xkeep < 106 then',
    '      _0xkeep = bit32.bor(_0xkeep, 107)',
    '    else',
    '      break',
    '    end',
    '  end',
    '  return _0x7a8b9c[_0xkeep], _0xabc123',
    'end',
    'return _0x1a2b3c',
    '',
  ].join('\n');
}

console.log('honesty + accuracy gates:');

ok('echoCanonical equates decimal-escape padding, CRLF/LF and whitespace rewrites', () => {
  const input = Buffer.from('local s = "\\13\\10"\r\nprint(s)\r\n');
  const rewrite = Buffer.from('local s = "\\013\\010"\n  print(s)\n');
  assert.equal(echoCanonical(input), echoCanonical(rewrite));
  const shimLine = '-- shim banner\n';
  assert.equal(
    echoCanonical(Buffer.concat([Buffer.from(shimLine), rewrite]), shimLine),
    echoCanonical(input),
  );
  // A genuinely different program is not collapsed into the echo class.
  assert.notEqual(echoCanonical(Buffer.from('print("other")\n')), echoCanonical(Buffer.from('print("hello")\n')));
});

ok('near-passthrough engine rewrite is rejected as an echo, even with valid Lua', () => {
  const working = Buffer.from('local s = "\\13\\10"\r\nprint(s)\r\n');
  const raw = Buffer.from('local s = "\\013\\010"\n  print(s)\n');
  const r = evaluateEngineCandidate(raw, {
    working,
    verifyLang: 'lua',
    inputLength: working.length,
    fileName: 'recovered.lua',
  });
  assert.equal(r.accept, false);
  assert.equal(r.kind, 'echo');
  assert.match(r.reason, /passthrough echo/i);
});

ok('verbatim passthrough is rejected as an echo', () => {
  const working = Buffer.from('print("same")\n');
  const r = evaluateEngineCandidate(Buffer.from(working), {
    working,
    verifyLang: 'lua',
    inputLength: working.length,
    fileName: 'recovered.lua',
  });
  assert.equal(r.accept, false);
  assert.equal(r.kind, 'echo');
});

ok('syntax-failed candidate is rejected as invalid (never delivered as source)', () => {
  const working = Buffer.from('print("original")\n');
  const raw = Buffer.from('local x = = 1\nprint(x)\n');
  const r = evaluateEngineCandidate(raw, {
    working,
    verifyLang: 'lua',
    inputLength: working.length,
    fileName: 'recovered.lua',
  });
  assert.equal(r.accept, false);
  assert.equal(r.kind, 'invalid');
  assert.equal(r.verification.status, 'failed');
  assert.match(r.reason, /syntax check failed/i);
});

ok('unverified/empty candidate is rejected as unverified', () => {
  const working = Buffer.from('print("original")\n');
  const r = evaluateEngineCandidate(Buffer.alloc(0), {
    working,
    verifyLang: 'lua',
    inputLength: working.length,
    fileName: 'recovered.lua',
  });
  assert.equal(r.accept, false);
  // Empty output hits the unverifiable branch (no parser failure, no success).
  assert.ok(r.kind === 'unverified' || r.kind === 'invalid', `unexpected kind: ${r.kind}`);
  assert.notEqual(r.verification.status, 'verified');
});

ok('still-obfuscated wrapper at ≥90% input size is rejected as obfuscated', () => {
  const raw = Buffer.from(syntheticObfuscatedLua(), 'utf8');
  // Use a distinct working buffer so the echo guard cannot be what rejects it.
  const distinctWorking = Buffer.from(raw.toString('utf8').replace('_0x1a2b3c', '_0x1a2b3d'));
  const r = evaluateEngineCandidate(raw, {
    working: distinctWorking,
    verifyLang: 'lua',
    inputLength: raw.length,
    fileName: 'recovered.lua',
  });
  assert.ok(r.post.data.length > 0, 'expected post-processed output');
  const residual = residualObfuscation(r.post.data.toString('utf8'), 'lua');
  assert.equal(residual.obfuscated, true, `fixture must still read obfuscated: ${JSON.stringify(residual.signals)}`);
  assert.ok(residual.confidence >= 60, `fixture residual ${residual.confidence} < 60: ${JSON.stringify(residual.signals)}`);
  assert.ok(r.post.data.length >= raw.length * 0.9, `post length ${r.post.data.length} < 90% of ${raw.length}`);
  assert.equal(r.accept, false);
  assert.equal(r.kind, 'obfuscated');
  assert.match(r.reason, /obfuscated/i);
});

ok('clean verified candidate is accepted when it is smaller than the input', () => {
  const working = Buffer.from(syntheticObfuscatedLua(), 'utf8');
  const raw = Buffer.from('local answer = 42\nprint(answer)\n', 'utf8');
  const r = evaluateEngineCandidate(raw, {
    working,
    verifyLang: 'lua',
    inputLength: working.length,
    fileName: 'recovered.lua',
  });
  assert.equal(r.accept, true);
  assert.equal(r.binaryOutput, false);
  assert.equal(r.verification.status, 'verified');
  assert.match(r.post.data.toString('utf8'), /print\(answer\)/);
});

ok('reply: failed syntax check is Partial, never Complete/Full Recovery', () => {
  const json = replyJson(successReply(baseResult({
    code: 'local x = = 1\n',
    verification: { status: 'failed', lang: 'lua', detail: 'unexpected symbol near =' },
  }), null, 'Loader.lua'));
  assert.doesNotMatch(json, /Deobfuscation Complete/);
  assert.doesNotMatch(json, /Full Recovery/);
  assert.match(json, /Recovery Unverified \(Partial\)/);
  assert.match(json, /syntax check failed/);
  assert.match(json, /failed syntax verification/);
});

ok('reply: still-obfuscated output is Partial with residual percentage', () => {
  const code = syntheticObfuscatedLua();
  const json = replyJson(successReply(baseResult({
    code,
    recoveredSize: code.length,
    how: 'lua peel (luraph)',
  }), null, 'Loader.lua'));
  assert.doesNotMatch(json, /Deobfuscation Complete/);
  assert.doesNotMatch(json, /Full Recovery/);
  assert.match(json, /Partial Recovery/);
  assert.match(json, /obfuscated residual/);
  assert.match(json, /% obfuscated/);
});

ok('reply: dynamic constant harvest is Partial even when syntax-verified', () => {
  const json = replyJson(successReply(baseResult({
    how: 'dynamic constant harvest (sandboxed VM)',
    code: 'local STRINGS = { "alpha", "beta" }\nreturn STRINGS\n',
    partialNote: 'Dynamic constant harvest only — string pool extracted; control flow not restored.',
  }), null, 'Loader.lua'));
  assert.doesNotMatch(json, /Deobfuscation Complete/);
  assert.doesNotMatch(json, /Full Recovery/);
  assert.match(json, /Partial Recovery/);
  assert.match(json, /partial extraction \(constants\/trace\)/);
});

ok('reply: static peel keeps exact "Fallback Extraction (Partial)" label', () => {
  const json = replyJson(successReply(baseResult({
    isFallback: true,
    how: 'static peel (Lua strings + payloads + structure)',
    code: 'local STRINGS = {}\n',
    partialNote: 'Best-effort static peel: constant inventory only.',
  }), null, 'Loader.lua'));
  assert.match(json, /◐ Fallback Extraction \(Partial\)/);
  assert.doesNotMatch(json, /Deobfuscation Complete/);
  assert.doesNotMatch(json, /Full Recovery/);
  assert.match(json, /static peel fallback/);
});

ok('reply: binary artifact is Partial, never Complete/Full Recovery', () => {
  const json = replyJson(successReply(baseResult({
    binaryOutput: true,
    outputBuffer: Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]),
    code: '',
    codeName: 'unpacked.exe',
    verification: { status: 'unverifiable', lang: 'binary', detail: 'binary output — no source parser' },
    how: 'upx unpack',
  }), null, 'packed.exe'));
  assert.doesNotMatch(json, /Deobfuscation Complete/);
  assert.doesNotMatch(json, /Full Recovery/);
  assert.match(json, /Partial Recovery \(Binary Artifact\)/);
  assert.match(json, /Binary artifact only/);
});

ok('reply: clean verified full recovery still says Complete + Full Recovery', () => {
  const json = replyJson(successReply(baseResult(), null, 'Loader.lua'));
  assert.match(json, /✓ Deobfuscation Complete/);
  assert.match(json, /✓ Full Recovery/);
  assert.doesNotMatch(json, /Partial Recovery/);
  assert.doesNotMatch(json, /obfuscated residual/);
});

await okAsync('resolvePython honours a valid absolute PYTHON_BIN override', async () => {
  const previous = process.env.PYTHON_BIN;
  try {
    const py = resolvePython({ refresh: true });
    assert.equal(py.ok, true, py.error);
    assert.match(py.version, /^\d+\.\d+\.\d+$/);
    const exe = spawnSync(py.bin, ['-c', 'import sys; sys.stdout.write(sys.executable)'], { encoding: 'utf8', timeout: 8000 });
    assert.equal(exe.status, 0, exe.error?.message || exe.stderr);
    const abs = path.resolve(exe.stdout.trim());
    assert.ok(path.isAbsolute(abs) && fs.existsSync(abs), `unexpected python executable: ${abs}`);

    process.env.PYTHON_BIN = abs;
    const overridden = resolvePython({ refresh: true });
    assert.equal(overridden.ok, true, overridden.error);
    assert.equal(overridden.bin, abs);
    assert.equal(overridden.version, py.version);
  } finally {
    if (previous === undefined) delete process.env.PYTHON_BIN;
    else process.env.PYTHON_BIN = previous;
    resetExtProbe();
  }
});

await okAsync('invalid PYTHON_BIN is not returned blindly (falls through or fails honestly)', async () => {
  const previous = process.env.PYTHON_BIN;
  const missing = path.join(os.tmpdir(), `lucid-missing-python-${process.pid}-${Date.now()}.exe`);
  try {
    process.env.PYTHON_BIN = missing;
    const py = resolvePython({ refresh: true });
    assert.notEqual(py.bin, missing);
    if (!py.ok) assert.match(String(py.error), /python/i);
    else assert.notEqual(missing, py.bin);
  } finally {
    if (previous === undefined) delete process.env.PYTHON_BIN;
    else process.env.PYTHON_BIN = previous;
    resetExtProbe();
  }
});

await okAsync('probeExtEngine is available with valid python + reports version and binaries', async () => {
  const previous = process.env.PYTHON_BIN;
  try {
    const py = resolvePython({ refresh: true });
    assert.equal(py.ok, true, py.error);
    const exe = spawnSync(py.bin, ['-c', 'import sys; sys.stdout.write(sys.executable)'], { encoding: 'utf8', timeout: 8000 });
    assert.equal(exe.status, 0, exe.error?.message || exe.stderr);
    const abs = path.resolve(exe.stdout.trim());
    process.env.PYTHON_BIN = abs;
    resetExtProbe();
    const p = probeExtEngine({ refresh: true });
    assert.equal(p.available, true, `ext probe unavailable: ${p.reason}`);
    assert.equal(p.reason, 'ok');
    assert.equal(p.python, abs);
    assert.equal(p.pythonVersion, py.version);
    assert.match(String(p.luau), /luau(?:\.exe)?$/i);
    assert.match(String(p.luauAst), /luau-ast(?:\.exe)?$/i);
  } finally {
    if (previous === undefined) delete process.env.PYTHON_BIN;
    else process.env.PYTHON_BIN = previous;
    resetExtProbe();
  }
});

await okAsync('resetExtProbe drops stale PYTHON_BIN probe cache', async () => {
  const previous = process.env.PYTHON_BIN;
  try {
    const py = resolvePython({ refresh: true });
    assert.equal(py.ok, true, py.error);
    const exe = spawnSync(py.bin, ['-c', 'import sys; sys.stdout.write(sys.executable)'], { encoding: 'utf8', timeout: 8000 });
    assert.equal(exe.status, 0, exe.error?.message || exe.stderr);
    const abs = path.resolve(exe.stdout.trim());

    process.env.PYTHON_BIN = abs;
    resetExtProbe();
    const first = probeExtEngine({ refresh: true });
    assert.equal(first.available, true, first.reason);
    assert.equal(first.python, abs);

    process.env.PYTHON_BIN = path.join(os.tmpdir(), `lucid-missing-python-${process.pid}.exe`);
    // Without reset the cached probe still reports the old interpreter.
    assert.equal(probeExtEngine().python, abs);
    resetExtProbe();
    const second = probeExtEngine({ refresh: true });
    assert.notEqual(second.python, abs);
    if (!second.available) assert.match(second.reason, /python/i);
  } finally {
    if (previous === undefined) delete process.env.PYTHON_BIN;
    else process.env.PYTHON_BIN = previous;
    resetExtProbe();
  }
});

if (process.platform === 'win32') {
  await okAsync('probeExtEngine reports missing Python 3.10+ reason under stripped PATH (Windows)', async () => {
    const missing = path.join(os.tmpdir(), `lucid-missing-python-${process.pid}.exe`);
    const script = [
      "import { probeExtEngine } from './src/luraph15-ext.js';",
      'process.stdout.write(JSON.stringify(probeExtEngine({ refresh: true })));',
    ].join(' ');
    const env = { ...process.env, PATH: '', PYTHON_BIN: missing };
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: root, env, encoding: 'utf8', timeout: 30_000,
    });
    assert.equal(r.status, 0, `child failed: ${r.error?.message || r.stderr || r.stdout}`);
    const lines = String(r.stdout || '').trim().split(/\r?\n/);
    const payload = JSON.parse(lines[lines.length - 1]);
    assert.equal(payload.available, false);
    assert.equal(payload.python, null);
    assert.match(payload.reason, /python/i);
  });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
