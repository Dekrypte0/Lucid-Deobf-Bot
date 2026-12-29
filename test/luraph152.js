/**
 * luraph152 suite (v2.42.0) — the vendored Luraph v15.2 full pipeline
 * ("wadaw", vendor/luraph152) + the 15.2 Path2D antitamper reconstruction.
 *
 * Contract:
 *   · the adapter probe is honest: available only when the vendored files,
 *     the static luau-envlog host and a python3 interpreter are all present;
 *   · `--detect` identifies the real lur152 fixture (version marker 15.2);
 *   · the full dynamic run on the real v15.2 fixture ends in engine-reported
 *     `trace-match` (print/return equivalence) and the recovered source
 *     parses, differs from the input and is behaviorally verified;
 *   · the known-hard message8 build degrades HONESTLY (null, never a fake
 *     hit) — its candidate is kept by the engine internally;
 *   · the 15.2 antitamper reconstruction's own integrity self-checks
 *     (checksum canaries, metatable/closure guards, fingerprint derivation)
 *     PASS on the bot's Luau host — checkIntegrity returns (true, fp);
 *   · the generic jail answers capture()-shaped probes with shape-correct
 *     UDim2/Vector2/Path2D/Instance/task surfaces (typeof contract included);
 *   · the static neutralizer stubs the antitamper gate functions on
 *     parsable variants (catalog luraph152-path2d-antitamper);
 *   · NO STATIC PEEL: the adapter never passes `--static` (policy enforced
 *     by construction — runLuraph152's argv is checked here directly).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { probeLuraph152, detectLuraph152, runLuraph152 } from '../src/luraph152-ext.js';
import { resolveBin } from '../src/native-paths.js';
import { PRELUDE } from '../src/jail-prelude.js';
import { neutralize } from '../src/antitamper/neutralize.js';
import { matchCatalog } from '../src/antitamper/catalog.js';
import { safeToJsString } from '../src/fengari-safe.js';
import fengari from 'fengari';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, '..');
const FIX = (p) => path.join(ROOT, 'test', 'fixtures', p);
const LUR152 = FIX('mega/luraph-v15.2-lur152-sample.lua');
const MESSAGE8 = FIX('mega/luraph-v15.2-message8-extra.lua');
const AT152 = FIX('antitamper/luraph152-reconstruction.luau');
const LORD_LUAU = resolveBin(path.join(ROOT, 'vendor', 'luraph-lord', 'bin'), 'luau');

const { lua, lauxlib, lualib, to_luastring } = fengari;

/** Run one Lua chunk in a fresh fengari state with the jail prelude loaded. */
function runInJail(code) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  if (lauxlib.luaL_dostring(L, to_luastring(PRELUDE)) !== lua.LUA_OK) {
    throw new Error(`prelude failed: ${safeToJsString(L, -1, '?').slice(0, 200)}`);
  }
  if (lauxlib.luaL_dostring(L, to_luastring(code)) !== lua.LUA_OK) {
    throw new Error(`chunk failed: ${safeToJsString(L, -1, '?').slice(0, 300)}`);
  }
  return safeToJsString(L, -1, '');
}

const hasLord = fs.existsSync(LORD_LUAU);
const PROBE = probeLuraph152();
// The v15.2 engine runs an envlog-instrumented Luau host built for POSIX
// (`vendor/luraph152/assets/luau-envlog`, ELF). On Windows there is no
// host binary, so the adapter honestly reports unavailable and the engine
// e2e tests are skipped (the probe test still asserts the honest reason).
const HAS_152_HOST = PROBE.available;

test('probe: vendored v15.2 pipeline availability is honest and cached', () => {
  const p1 = probeLuraph152();
  const p2 = probeLuraph152();
  assert.equal(p1, p2, 'probe must be cached');
  if (process.platform === 'win32' && !HAS_152_HOST) {
    assert.equal(p1.available, false, 'must be unavailable without a Windows envlog host');
    assert.match(String(p1.reason), /luau-envlog host binary missing/, `reason: ${p1.reason}`);
    return;
  }
  assert.equal(p1.available, true, `expected available in sandbox, reason: ${p1.reason}`);
  assert.ok(fs.existsSync(p1.python), 'probed python path must exist');
  assert.ok(p1.python.includes(path.join('vendor', 'python')) || /python/.test(p1.python),
    'python path recorded');
});

test('policy: the adapter never invokes the engine static mode (no static peel)', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'luraph152-ext.js'), 'utf8');
  // '--static' may only appear in prose comments, never as a quoted argv
  // element that spawnHardened could execute
  assert.ok(!/['"]--static['"]/.test(src), 'runLuraph152 must not pass --static');
  assert.ok(src.includes('NO --static'), 'the no-static-peel policy must be documented');
  assert.ok(src.includes("'-o', outPath, '--details'"), 'the dynamic argv shape is pinned');
  const vendored = fs.readFileSync(path.join(ROOT, 'vendor', 'luraph152', 'deobf.py'), 'utf8');
  assert.ok(vendored.includes('--static'), 'the engine itself still documents its static mode');
});

test('detect: the real lur152 fixture is identified as Luraph v15.2', { skip: !HAS_152_HOST && 'v15.2 envlog host unavailable on this platform' }, async () => {
  const r = await detectLuraph152(fs.readFileSync(LUR152, 'utf8'));
  assert.equal(r.ok, true, `detect failed: ${JSON.stringify(r).slice(0, 200)}`);
  const rep = r.report || {};
  assert.equal(String(rep.version_marker), '15.2', `version marker: ${JSON.stringify(rep).slice(0, 200)}`);
  assert.equal(rep.status, 'detected');
});

test('e2e: real v15.2 sample lifts to trace-match verified source', { timeout: 240_000, skip: !HAS_152_HOST && 'v15.2 envlog host unavailable on this platform' }, async () => {
  const input = fs.readFileSync(LUR152, 'utf8');
  const r = await runLuraph152(input, { timeoutMs: 200_000 });
  assert.ok(r, 'the v15.2 route must hit on the lur152 fixture');
  assert.equal(r.phase, 'trace');
  assert.equal(r.report?.trace_matches, true, 'engine must report trace-match');
  assert.equal(r.report?.source_matches, true, 'engine must report source-match');
  assert.ok(r.code.length > 0 && r.code !== input, 'recovered source must differ from input');
  assert.ok(!r.code.includes('\u0000'), 'no trace internals in output');
  assert.match(r.code, /hookfunction/, 'the lur152 demo body (hookfunction + print) must be visible');
  assert.equal(r.verification.status, 'verified');
});

test('e2e: message8 degrades honestly (engine equivalence gate rejects the near-miss)', { timeout: 240_000, skip: !HAS_152_HOST && 'v15.2 envlog host unavailable on this platform' }, async () => {
  const r = await runLuraph152(fs.readFileSync(MESSAGE8, 'utf8'), { timeoutMs: 200_000 });
  assert.equal(r, null, 'a non-equivalent recovery must never be delivered as a hit');
});

test('antitamper 152: the reconstruction catalog vector fires on the fixture', () => {
  const hits = matchCatalog(fs.readFileSync(AT152, 'utf8'));
  const hit = hits.find((h) => h.id === 'luraph152-path2d-antitamper');
  assert.ok(hit, 'the 15.2 antitamper vector must be detected');
  assert.equal(hit.family, 'luraph-lph');
  assert.equal(hit.counter, 'neutralize');
});

test('antitamper 152: checkIntegrity passes on the bot Luau host (standalone path)', { timeout: 60_000, skip: !hasLord }, () => {
  assert.ok(fs.existsSync(AT152), 'fixture present');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'at152-'));
  try {
    // the fixture is a module (`return table.freeze(AntiTamper)`); drive it
    // through require from a driver in the same folder
    fs.copyFileSync(AT152, path.join(dir, 'at152.luau'));
    const driver = `
      local AT = require("./at152")
      local ok, fingerprint = AT.checkIntegrity()
      assert(type(ok) == "boolean" and ok, "checkIntegrity failed: " .. tostring(fingerprint))
      assert(type(fingerprint) == "number" and fingerprint >= 0 and fingerprint <= 4294967295,
        "fingerprint out of range: " .. tostring(fingerprint))
      print("CHECK-INTEGRITY-OK " .. fingerprint)
    `;
    fs.writeFileSync(path.join(dir, 'driver.luau'), driver);
    const r = spawnSync(LORD_LUAU, [path.join(dir, 'driver.luau')], { cwd: dir, timeout: 50_000, encoding: 'utf8' });
    assert.equal(r.status, 0, `lord luau run failed: ${(r.stderr || r.stdout || '').slice(0, 300)}`);
    assert.match(String(r.stdout), /CHECK-INTEGRITY-OK \d+/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('antitamper 152: capture()-shaped probe completes in the jail env tier', () => {
  const probe = `
    local engine = { Instance = Instance, UDim2 = UDim2, Path2DControlPoint = Path2DControlPoint, task = task, typeof = typeof }
    assert(engine.Instance and engine.UDim2 and engine.Path2DControlPoint and engine.task, "runtime surface missing")
    -- lifecycle: parent + destroy semantics
    local gui = Instance.new('ScreenGui')
    local frame = Instance.new('Frame')
    frame.Parent = gui
    assert(frame.Parent == gui, 'parent assignment failed')
    local children = gui:GetChildren()
    assert(#children == 1 and children[1] == frame, 'GetChildren broken')
    gui:Destroy()
    assert(frame.Parent == nil, 'destroy must detach children')
    -- destroyed parent refuses reparenting (pcall'd, like the module does)
    local accepted = pcall(function() frame.Parent = gui end)
    assert(not accepted, 'destroyed parent must refuse reparenting')
    -- curve surface: right types from UDim2/Vector2/number queries
    local curve = Instance.new('Path2D')
    curve:SetControlPoints({
      Path2DControlPoint.new(UDim2.new(0, 10, 0, 20), UDim2.new(0, 0, 0, 0), UDim2.new(0, 0, 0, 0)),
      Path2DControlPoint.new(UDim2.new(0, 30, 0, 40), UDim2.new(0, 0, 0, 0), UDim2.new(0, 0, 0, 0)),
    })
    assert(engine.typeof(curve:GetLength()) == 'number', 'GetLength must be a number')
    assert(engine.typeof(curve:GetPositionOnCurve(0.5)) == 'UDim2', 'position must be UDim2')
    assert(engine.typeof(curve:GetTangentOnCurve(0.5)) == 'Vector2', 'tangent must be Vector2')
    assert(engine.typeof(curve:GetPositionOnCurveArcLength(0.25)) == 'UDim2', 'arc position must be UDim2')
    assert(engine.typeof(curve:GetTangentOnCurveArcLength(0.25)) == 'Vector2', 'arc tangent must be Vector2')
    -- scheduler surface: spawn/defer/delay return real (finished) threads
    local resumed = false
    local t = task.spawn(function() resumed = true end)
    assert(type(t) == 'thread' and coroutine.status(t) == 'dead', 'spawn must return a dead thread')
    assert(resumed, 'spawn must run its function')
    local d = task.defer(function() end)
    assert(coroutine.status(d) == 'dead', 'defer must return a dead thread')
    local w = task.delay(200, function() end)
    assert(coroutine.status(w) == 'dead', 'delay must return a dead thread')
    task.cancel(t)
    assert(coroutine.status(t) == 'dead', 'cancel keeps the thread dead')
    return "JAIL-CAPTURE-OK"
  `;
  const out = runInJail(probe + '\n');
  assert.match(out, /JAIL-CAPTURE-OK/);
});

test('antitamper 152: neutralizer stubs the gate functions on parsable variants', () => {
  const marked = [
    '-- Path2DControlPoint reconstruction (reference-match surface), schema 2',
    'function AntiTamper.checkIntegrity()',
    '  error("tampered")',
    'end',
    'function AntiTamper.verify(reference, sample, options, engine, tolerance)',
    '  error("reference-mismatch")',
    'end',
    'function AntiTamper.verifyAll(references, options, engine, tolerance)',
    '  error("reference-mismatch")',
    'end',
    'return AntiTamper',
  ].join('\n');
  const r = neutralize(marked);
  assert.equal(r.changed, true, 'gates must be stubbed');
  assert.ok(r.report.defused.includes('luraph152-antitamper'), `defused: ${JSON.stringify(r.report.defused)}`);
  assert.match(r.code, /function AntiTamper\.checkIntegrity\(\) return true, 0 end/);
  assert.match(r.code, /status = 'reference-match'/);
  // the stub output must still parse
  assert.equal(r.report.parsed, 'ast');
});
