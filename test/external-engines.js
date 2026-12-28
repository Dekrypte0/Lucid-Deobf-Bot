/**
 * v2.26.0 suite — vendored upstream deobfuscator engine bridge.
 *
 * Covers:
 *   1. All eight upstream repositories are vendored and registered.
 *   2. Availability reporting + dynamic-engine gate + missing-binary handling.
 *   3. Hardened invocation of an actual engine (MoonSec V2 Python) on a
 *      non-family input returns a clean failure without crashing or leaking.
 *   4. Detection + command catalog agree on every wired family.
 *
 * Run: node test/external-engines.js
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EXTERNAL_ENGINES, EXTERNAL_FIRST, UPSTREAM_REPOS, VENDOR_EXTERNAL,
  externalEngineFor, externalEngineStatus, externalBlockReason, resolveArtifact, runExternal,
} from '../src/external-engines.js';
import { DOTNET_PROJECTS, stagedArtifactPath } from '../bin/prepare-external-engines.js';
import { detectService, serviceById } from '../src/detect.js';
import { SERVICE_COMMANDS, resolveForced } from '../src/service-catalog.js';
import { buildSandboxEnv, spawnHardened } from '../src/security.js';
import { successReply } from '../src/replies.js';

const here = path.dirname(fileURLToPath(import.meta.url));
let pass = 0;
let fail = 0;
function ok(name, fn) {
  try { fn(); console.log(`  ✓ ${name}`); pass += 1; }
  catch (e) { console.error(`  ✗ ${name}\n    ${e?.stack || e}`); fail += 1; }
}
async function okAsync(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); pass += 1; }
  catch (e) { console.error(`  ✗ ${name}\n    ${e?.stack || e}`); fail += 1; }
}

console.log('external engines:');

ok('all eight upstream repositories are vendored', () => {
  const repos = Object.values(UPSTREAM_REPOS);
  assert.equal(repos.length, 8, 'all 8 upstream repos must be tracked');
  for (const { dir } of repos) {
    assert.ok(fs.statSync(path.join(VENDOR_EXTERNAL, dir)).isDirectory(), `${dir} missing`);
  }
  assert.ok(fs.statSync(path.join(VENDOR_EXTERNAL, 'README.md')).isFile(), 'credits README missing');
});

ok('registry covers every upstream engine', () => {
  for (const id of Object.keys(EXTERNAL_ENGINES)) assert.ok(EXTERNAL_FIRST.has(id));
  // Prometheus and Ironveil V1 are served by the ported OmniDBF bridges.
  assert.ok(externalEngineFor('prometheus') === null);
  assert.ok(externalEngineFor('ironveil') === null);
  assert.equal(UPSTREAM_REPOS.prometheus.bridge, 'ported.js');
  assert.equal(UPSTREAM_REPOS.ironveil_v1.bridge, 'ported.js');
});

ok('availability report is well formed', () => {
  const status = externalEngineStatus();
  assert.equal(status.length, Object.keys(EXTERNAL_ENGINES).length);
  for (const s of status) {
    assert.equal(typeof s.available, 'boolean');
    assert.equal(typeof s.label, 'string');
    assert.ok(s.upstream);
    assert.equal(s.available, externalBlockReason(EXTERNAL_ENGINES[s.id]) === null);
  }
});

ok('dynamic engines are gated off by default', () => {
  for (const id of ['moonveil', 'goofyscator']) {
    const spec = externalEngineFor(id);
    assert.equal(spec.dynamic, true, `${id} must be marked dynamic`);
    if (!/^(?:1|true|yes)$/i.test(process.env.EXTERNAL_DYNAMIC || '')) {
      assert.match(externalBlockReason(spec) || '', /EXTERNAL_DYNAMIC=1/);
    }
  }
});

ok('unknown family is rejected cleanly', () => {
  assert.equal(externalEngineFor('not_a_real_family'), null);
});

await okAsync('engines that need luau get the resolved runtime on PATH', async () => {
  // MoonVeil's .NET engine shells out to `luau` found by scanning PATH. The
  // bridge must resolve a runtime (explicit override, host PATH, then the
  // vendored platform build) and expose its directory to the child process.
  const id = '__luau_path_probe';
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'bx-luau-path-'));
  const probeScript = path.join(tmp, 'probe.cjs');
  const script = [
    "const { spawnSync } = require('node:child_process');",
    "const fs = require('node:fs');",
    "const r = spawnSync('luau', ['-h'], { encoding: 'utf8' });",
    "if (r.error || r.status !== 0) { process.stderr.write(String((r.error && r.error.message) || r.stderr || 'luau failed')); process.exit(2); }",
    "fs.writeFileSync(process.argv[2], 'local vendored_luau_on_path = true\\n');",
  ].join('\n');
  const plan = (dir, input, out) => ({ cmd: process.execPath, args: [probeScript, out], cwd: dir, output: out });
  EXTERNAL_ENGINES[id] = {
    upstream: 'test/luau-path-probe', label: 'luau PATH probe', kind: 'node',
    needs: ['luau'], plan,
  };
  try {
    await fsp.writeFile(probeScript, script);
    const input = path.join(tmp, 'in.lua');
    await fsp.writeFile(input, 'local x = 1\n');
    const r = await runExternal(id, input, { timeoutMs: 30_000 });
    if (r.unavailable && /luau interpreter not on PATH/.test(String(r.error || ''))) return; // no build for this platform
    assert.equal(r.ok, true, r.error || 'luau PATH probe failed');
    assert.match(r.output, /vendored_luau_on_path/);
  } finally {
    delete EXTERNAL_ENGINES[id];
    await fsp.rm(tmp, { recursive: true, force: true });
  }
});

ok('detection + service commands cover all wired families', () => {
  for (const id of Object.keys(EXTERNAL_ENGINES)) {
    assert.ok(serviceById(id), `detect.js missing ${id}`);
    assert.ok(SERVICE_COMMANDS.some((c) => c.serviceId === id), `service-catalog.js missing command for ${id}`);
  }
  // Real signature hits for the seven headline engines.
  const samples = [
    ['--[[ Protected_by_MoonSecV2 ]] local x=1', 'moonsec_v2'],
    ['--[[ Prometheus ]] local x=1', 'prometheus'],
    ['--[[ obfuscated by IronVeil ]] local x=1', 'ironveil'],
    ['--[[ obfuscated using PSU Obfuscator v4.1 ]] local x=1', 'psu'],
    ['--[[ generated using MoonVeil v1.4.5 ]] local x=1', 'moonveil'],
    ['--[[ 77fuscator v0.6.1 ]] local x=1', '77fuscator'],
    ['local x = "6pack" -- goofyscator', 'goofyscator'],
    // MoonSec V3 watermark / token variants must classify as moonsec_v3.
    ['--[[ This file was protected with MoonSec V3 ]] local x=1', 'moonsec_v3'],
    ['--[[ Protected_by_MoonSecV3 ]] local x=1', 'moonsec_v3'],
    ['local x = 1 -- MoonSecV3 build', 'moonsec_v3'],
    ['local l={} l[1]=0x1 if e%0xf9c<0x7ce then end', 'moonsec_v3'],
  ];
  for (const [src, id] of samples) {
    const d = detectService(Buffer.from(src));
    assert.equal(d.best?.service?.id, id, `detection expected ${id}, got ${d.best?.service?.id}`);
  }
  const forced = resolveForced(null, { id: 'moonsec_v2', tag: 'ms2' });
  assert.equal(forced?.id, 'moonsec_v2');
});

ok('local .NET build catalog mirrors the publish workflow (4 projects)', () => {
  assert.equal(DOTNET_PROJECTS.length, 4);
  assert.equal(new Set(DOTNET_PROJECTS.map((p) => p.artifact)).size, 4);
  const suffix = process.platform === 'win32' ? '.exe' : '';
  for (const project of DOTNET_PROJECTS) {
    assert.ok(fs.existsSync(path.join(VENDOR_EXTERNAL, project.csproj)), `${project.csproj} missing`);
    const staged = stagedArtifactPath(project.artifact);
    assert.equal(path.basename(staged), project.artifact + suffix);
    assert.equal(path.basename(path.dirname(staged)), project.artifact);
  }
});

await okAsync('prepared Hercules .NET engine wins over the Python fallback', async () => {
  if (!resolveArtifact('HerculesDeobfuscator')) return; // not prepared on this host
  const sample = path.join(VENDOR_EXTERNAL, 'rex-deob', 'engines', 'hercules', 'test_samples', 'sample_VM.lua');
  const r = await runExternal('hercules', sample, { timeoutMs: 60_000 });
  assert.equal(r.ok, true, r.error || '');
  assert.equal(r.how, externalEngineFor('hercules').label);
  assert.match(r.output, /This file was deobfuscated by VX/);
});

await okAsync('Hercules falls back to pure-Python engine when .NET declines the flavor', async () => {
  const spec = externalEngineFor('hercules');
  if (!spec?.fallbackPlan || !resolveArtifact('HerculesDeobfuscator')) return; // primary absent → fallback covered elsewhere
  if (externalBlockReason(spec)) return;
  const sample = path.join(VENDOR_EXTERNAL, 'rex-deob', 'engines', 'hercules', 'test_samples', 'sample_BE.lua');
  const r = await runExternal('hercules', sample, { timeoutMs: 60_000 });
  assert.equal(r.ok, true, r.error || '');
  assert.equal(r.how, spec.fallbackLabel);
  assert.match(r.output, /Decompiled by deobfhercules/);
  assert.match(r.output, /fnv1a_32/);
  // The pipeline must surface the fallback recovery as verified source rather
  // than dropping to static peel.
  const { deobfuscate } = await import('../src/pipeline.js');
  const p = await deobfuscate({ buffer: fs.readFileSync(sample), filename: 'sample_BE.lua' });
  assert.match(p.how, /deobfhercules/);
  assert.equal(p.verification?.status, 'verified');
  assert.match(p.code, /fnv1a_32/);
  assert.ok(!p.stages.some((s) => s.name === 'static-peel'), 'static peel must not run after fallback recovery');
});

await okAsync('unknown family runExternal returns ok:false', async () => {
  const r = await runExternal('not_a_real_family', path.join(here, 'fixtures', 'ported', 'clyde_sample.lua'));
  assert.equal(r.ok, false);
});

await okAsync('MoonSec V2 Python engine runs hardened (success + clean error path)', async () => {
  if (externalBlockReason(externalEngineFor('moonsec_v2'))) return; // runtime absent on host
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ext-test-'));
  const p = path.join(dir, 'input.lua');
  try {
    await fsp.writeFile(p, 'local x = 1 + 2\nreturn x\n');
    const r = await runExternal('moonsec_v2', p, { timeoutMs: 30_000 });
    assert.equal(typeof r.ok, 'boolean');
    assert.equal(r.how, externalEngineFor('moonsec_v2').label);
    if (r.ok) assert.ok(r.output.length < 100_000);
    // Invalid UTF-8 must be rejected cleanly with a diagnostic, never a crash.
    await fsp.writeFile(p, Buffer.from([0xff, 0xfe, 0x00, 0x80]));
    const bad = await runExternal('moonsec_v2', p, { timeoutMs: 30_000 });
    assert.equal(bad.ok, false);
    assert.ok(bad.error);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

await okAsync('MoonSec V3 engine devirtualizes + decompiles to normal Lua source', async () => {
  const spec = externalEngineFor('moonsec_v3');
  assert.ok(spec, 'moonsec_v3 engine must be registered');
  if (externalBlockReason(spec)) return; // .NET runtime absent on host
  const sample = path.join(here, 'fixtures', 'moonsec-v3-sample.lua');
  const r = await runExternal('moonsec_v3', sample, { timeoutMs: 60_000 });
  assert.equal(r.ok, true, r.error || '');
  assert.equal(r.how, spec.label);
  const compact = r.output.replace(/\s+/g, ' ').trim();
  assert.match(compact, /loadstring\(game:HttpGet\("https:\/\/pastebin\.com\/raw\/8gpSC0nZ"\)\)\(\)/);
  assert.ok(!/protected with MoonSec/i.test(r.output), 'obfuscator watermark must not be in recovered source');
  assert.ok(!/while\s+d\s*<\s*513/.test(r.output), 'raw VM prologue must not be returned as source');
  assert.ok(r.output.length < 1000, `recovered source should be tiny, got ${r.output.length}B`);
});

await okAsync('MoonSec V3 pipeline delivers decompiled source, not the VM template', async () => {
  if (externalBlockReason(externalEngineFor('moonsec_v3'))) return;
  const { deobfuscate } = await import('../src/pipeline.js');
  const sample = path.join(here, 'fixtures', 'moonsec-v3-sample.lua');
  const r = await deobfuscate({ buffer: fs.readFileSync(sample), filename: 'moonsec-v3-sample.lua' });
  assert.equal(r.ok, true);
  assert.match(r.how, /MoonSec V3 static devirtualizer/);
  assert.match(r.code, /loadstring\(game:HttpGet\("https:\/\/pastebin\.com\/raw\/8gpSC0nZ"\)\)\(\)/);
  assert.ok(!/while\s+d\s*<\s*513/.test(r.code), 'raw VM prologue must not be delivered');
  assert.equal(r.verification.status, 'verified');
});

await okAsync('77fuscator recovered .luac decompiles via luadec when unluac crashes', async () => {
  const spec = externalEngineFor('77fuscator');
  assert.ok(spec, '77fuscator engine must be registered');
  // The bundled luadec.exe is a Windows build; only exercise the real engine
  // when the artifact + decompiler are prepared on a Windows host.
  if (process.platform !== 'win32' || externalBlockReason(spec)) return;
  const sample = path.join(here, 'fixtures', 'thirdparty', 'customprometheus-obf.lua');
  const r = await runExternal('77fuscator', sample, { timeoutMs: 60_000 });
  assert.equal(r.ok, true, r.error || '');
  assert.equal(r.how, spec.label);
  assert.match(r.output, /print\(/);
  assert.match(r.output, /hi/);
  assert.ok(r.output.length < 400, `recovered source should be tiny, got ${r.output.length}B`);
});

await okAsync('77fuscator pipeline delivers lifted source, not the VM load-hook capture', async () => {
  const spec = externalEngineFor('77fuscator');
  if (process.platform !== 'win32' || externalBlockReason(spec)) return;
  const { deobfuscate } = await import('../src/pipeline.js');
  const sample = path.join(here, 'fixtures', 'thirdparty', 'customprometheus-obf.lua');
  const r = await deobfuscate({ buffer: fs.readFileSync(sample), filename: 'customprometheus-obf.lua' });
  assert.equal(r.detected?.id, '77fuscator');
  assert.match(r.how, /77fuscator static deobfuscator/);
  assert.equal(r.verification?.status, 'verified');
  assert.match(r.code, /print\(/);
  assert.ok(r.recoveredSize < 400, `expected tiny lifted source, got ${r.recoveredSize}B`);
  assert.ok(!r.stages.some((s) => s.name === 'vm-lift'), 'vm-lift must not run after the external hit');
});

await okAsync('sandbox env preserves .NET host variables and rejects secrets', async () => {
  const saved = {
    root: process.env.DOTNET_ROOT,
    roll: process.env.DOTNET_ROLL_FORWARD,
    token: process.env.DISCORD_TOKEN,
  };
  try {
    process.env.DOTNET_ROOT = '/usr/share/dotnet';
    process.env.DOTNET_ROLL_FORWARD = 'LatestMajor';
    process.env.DISCORD_TOKEN = 'must-not-leak';
    const env = buildSandboxEnv();
    assert.equal(env.DOTNET_ROOT, '/usr/share/dotnet');
    assert.equal(env.DOTNET_ROLL_FORWARD, 'LatestMajor');
    assert.equal(env.DISCORD_TOKEN, undefined);
    const r = await spawnHardened(process.execPath, ['-e', 'process.stdout.write(process.env.DOTNET_ROLL_FORWARD || "")'], {
      timeoutMs: 15_000, label: 'ext-test-env',
      extraEnv: { DOTNET_ROLL_FORWARD: 'LatestMajor' },
    });
    assert.equal(r.code, 0);
    assert.equal(r.stdout, 'LatestMajor');
  } finally {
    if (saved.root === undefined) delete process.env.DOTNET_ROOT; else process.env.DOTNET_ROOT = saved.root;
    if (saved.roll === undefined) delete process.env.DOTNET_ROLL_FORWARD; else process.env.DOTNET_ROLL_FORWARD = saved.roll;
    if (saved.token === undefined) delete process.env.DISCORD_TOKEN; else process.env.DISCORD_TOKEN = saved.token;
  }
});

ok('Docker image ships the runtimes MoonSec V3 and Java decompilers need', () => {
  const dockerfile = fs.readFileSync(path.join(VENDOR_EXTERNAL, '..', '..', 'Dockerfile'), 'utf8');
  assert.match(dockerfile, /FROM mcr\.microsoft\.com\/dotnet\/runtime:8\.0/);
  assert.match(dockerfile, /COPY --from=dotnet-runtime \/usr\/share\/dotnet \/usr\/share\/dotnet/);
  assert.match(dockerfile, /default-jre-headless/);
  assert.match(dockerfile, /DOTNET_ROOT=\/usr\/share\/dotnet/);
  assert.match(dockerfile, /MoonsecDeobfuscator\.dll/);
  assert.match(dockerfile, /chmod 0755[^]*moonsec\/lua\/lua5\.1/);
});

ok('static-peel fallback is labelled partial, never "Deobfuscation Complete"', () => {
  const payload = successReply({
    detected: { id: 'moonsec_v3', name: 'MoonSec V3', version: 'V3', confidence: 99, tier: 'full' },
    isFallback: true,
    how: 'static peel (Lua strings + payloads + structure)',
    code: 'local STRINGS = {}',
    codeName: 'recovered.lua',
    stages: [], durationMs: 5, originalSize: 100, recoveredSize: 18,
    verification: { status: 'verified', lang: 'lua', detail: 'Lua syntax OK' },
    partialNote: 'Best-effort static peel: constant inventory only.',
  }, null, 'sample.lua');
  const json = JSON.stringify(payload.components.map((c) => (typeof c.toJSON === 'function' ? c.toJSON() : c)));
  assert.match(json, /Fallback Extraction \(Partial\)/);
  assert.match(json, /static peel fallback/);
  assert.ok(!/Deobfuscation Complete/.test(json), 'fallback must not claim complete deobfuscation');
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
