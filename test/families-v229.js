/**
 * v2.29.0 — full family coverage suite (requested catalog + new lanes).
 *
 * Locks down:
 *   • LeakD V.1.x — header/discord attribution beats the Prometheus wrapper,
 *     version captured, .leakd forced run is honestly partial;
 *   • Aqua — zero-indicator forced-only family, honest fallback labelling;
 *   • GoofyScator — V10 stays with the vendored engine, V11+ reclassifies to
 *     goofyscator_v11 and runs the honest best-effort lane; version capture;
 *   • Unluau — Luau-bytecode sniffing/detection, resolver priority, mocked
 *     decompile success/failure, pipeline lane hit + honest no-binary miss;
 *   • Luraph pinned version commands (v15.2 / v15.1 / v14.3 / v14) apply
 *     their version pin end-to-end;
 *   • every requested family name exists as a valid prefix/slash command.
 *
 * Offline: uses node.exe as a mock Unluau.CLI (writes the -o output file) and
 * the local debug engine when ENGINE_PATH is not configured.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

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

const { detectService, serviceById, SERVICES } = await import('../src/detect.js');
const { deobfuscate, isGoofyV11 } = await import('../src/pipeline.js');
const { successReply } = await import('../src/replies.js');
const { COMMANDS, commandByName, toSlashJson } = await import('../src/commands-index.js');
const { SERVICE_COMMANDS, resolveForced } = await import('../src/service-catalog.js');
const { jteBinaryPresent } = await import('../src/jte-lift.js');
const {
  isUnluauInput, resolveUnluau, hasUnluau, unluauBinaryPresent, unluauStatus, unluauDecompile,
  wrapImmediateFunctionCalls,
} = await import('../src/unluau.js');

let pass = 0;
let fail = 0;
async function check(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); pass += 1; }
  catch (e) { console.error(`  ✗ ${name}\n    ${String(e?.stack || e).split('\n').slice(0, 5).join('\n    ')}`); fail += 1; }
}

function replyJson(payload) {
  return JSON.stringify(payload.components.map((c) => (typeof c.toJSON === 'function' ? c.toJSON() : c)));
}

const LEAKD_FIXTURE =
  '-- This File Was Obfuscated By LeakD V.1.0.7 | discord.gg/qteAQmfJmP\n'
  + 'local function a(b) local c = b + 1 return c end\nreturn function() return a(41) end\n';

// ---------------------------------------------------------------------------
// LeakD
// ---------------------------------------------------------------------------
await check('LeakD: header + discord invite beat Prometheus wrapper; version captured', async () => {
  const d = detectService(Buffer.from(LEAKD_FIXTURE));
  assert.ok(d.best, 'fixture must be detected');
  assert.equal(d.best.service.id, 'leakd');
  assert.equal(d.best.version, 'v1.0.7');
  assert.ok(d.best.confidence >= 90, `confidence ${d.best.confidence} < 90`);
  const prom = d.candidates.find((c) => c.id === 'prometheus');
  assert.ok(!prom || prom.score < d.candidates[0].score, 'LeakD must outrank Prometheus');
  assert.ok(serviceById('leakd'), 'leakd must exist in SERVICES');
  const real = path.join(root, 'var', 'leakd', 'sample1.lua');
  if (fs.existsSync(real)) {
    const rd = detectService(fs.readFileSync(real));
    assert.equal(rd.best?.service?.id, 'leakd', 'real LeakD v1.0.7 sample must attribute to leakd');
    assert.equal(rd.best?.version, 'v1.0.7');
  }
});

await check('.leakd command + forced run: honest partial fallback, never Complete', async () => {
  const cmd = commandByName('leakd');
  assert.ok(cmd, '.leakd missing');
  assert.equal(cmd.serviceCmd, true);
  const spec = SERVICE_COMMANDS.find((s) => s.cmd === 'leakd');
  assert.equal(spec.serviceId, 'leakd');
  assert.equal(resolveForced(null, { id: spec.serviceId, accept: spec.accept, tag: spec.cmd })?.id, 'leakd');
  const r = await deobfuscate({
    buffer: Buffer.from(LEAKD_FIXTURE),
    filename: 'leakd-sample.lua',
    forced: { id: 'leakd', tag: 'leakd', label: 'LeakD' },
  });
  assert.equal(r.ok, true);
  assert.equal(r.detected.id, 'leakd');
  assert.equal(r.detected.version, 'v1.0.7');
  assert.ok(r.stages.some((s) => s.name === 'detect' || s.name === 'vm-lift' || s.name === 'static-peel'));
  assert.ok(r.isFallback || r.partialNote, 'fallback/harvest result must carry honest partial signalling');
  const json = replyJson(successReply(r, null, 'leakd-sample.lua'));
  assert.doesNotMatch(json, /Deobfuscation Complete/);
  assert.match(json, /Partial/);
});

// ---------------------------------------------------------------------------
// Aqua
// ---------------------------------------------------------------------------
await check('Aqua: zero-indicator forced-only family, never auto-detected', async () => {
  const svc = serviceById('aqua');
  assert.ok(svc, 'aqua service missing');
  assert.equal(Array.isArray(svc.indicators) && svc.indicators.length, 0);
  const d = detectService(Buffer.from('-- Aqua build\nlocal x = 1\nprint(x)\n'));
  assert.notEqual(d.best?.service?.id, 'aqua', 'Aqua must not auto-detect from unverified text');
  const cmd = commandByName('aqua');
  assert.ok(cmd, '.aqua missing');
  assert.equal(cmd.serviceCmd, true);
  const spec = SERVICE_COMMANDS.find((s) => s.cmd === 'aqua');
  assert.equal(spec.serviceId, 'aqua');
  assert.equal(
    resolveForced({ service: { id: 'luraph' }, score: 90, confidence: 95 }, { id: spec.serviceId, accept: spec.accept, tag: spec.cmd })?.id,
    'aqua',
    'explicit .aqua overrides foreign detection',
  );
});

await check('.aqua forced run: honest partial fallback + never Complete', async () => {
  const r = await deobfuscate({
    buffer: Buffer.from('local a = "secret"\nreturn function() return a end\n'),
    filename: 'aqua-sample.lua',
    forced: { id: 'aqua', tag: 'aqua', label: 'Aqua' },
  });
  assert.equal(r.ok, true);
  assert.equal(r.detected.id, 'aqua');
  assert.ok(r.isFallback || r.partialNote, 'result must be honestly labelled partial');
  const json = replyJson(successReply(r, null, 'aqua-sample.lua'));
  assert.doesNotMatch(json, /Deobfuscation Complete/);
  assert.match(json, /Partial/);
});

// ---------------------------------------------------------------------------
// GoofyScator V10 / V11 split
// ---------------------------------------------------------------------------
await check('GoofyScator: version header captured; V11 reclassified, V10 stays V10', async () => {
  assert.equal(isGoofyV11('v11'), true);
  assert.equal(isGoofyV11('v11.0'), true);
  assert.equal(isGoofyV11('v10.2'), false);
  assert.equal(isGoofyV11('v10'), false);
  const d11 = detectService(Buffer.from('-- GoofyScator v11\nlocal x = 1\nprint(x)\n'));
  assert.equal(d11.best?.service?.id, 'goofyscator');
  assert.equal(d11.best?.version, 'v11');
  const d10 = detectService(Buffer.from('-- GoofyScator v10\nlocal x = 1\nprint(x)\n'));
  assert.equal(d10.best?.service?.id, 'goofyscator');
  assert.equal(d10.best?.version, 'v10');
  assert.ok(serviceById('goofyscator_v11'), 'goofyscator_v11 service missing');
  const g11 = SERVICE_COMMANDS.find((s) => s.cmd === 'goofyscator_v11');
  const g10 = SERVICE_COMMANDS.find((s) => s.cmd === 'goofyscator_v10');
  assert.equal(g11?.serviceId, 'goofyscator_v11');
  assert.equal(g10?.serviceId, 'goofyscator');
  assert.ok(commandByName('goofyscator_v11') && commandByName('goofyscator_v10'));
  assert.ok(commandByName('goofy') && commandByName('goofy').serviceCmd);
  // Catalog text must stay truthful about V10-only vendored engine.
  assert.match(g10.slash, /V10/);
  assert.match(g11.slash, /V11/);
});

await check('GoofyScator V11 pipeline run routes to goofyscator_v11, honest partial', async () => {
  const r = await deobfuscate({
    buffer: Buffer.from('-- GoofyScator v11\nlocal x = 1\nwhile true do x = x + 1 end\n'),
    filename: 'goofy11.lua',
  });
  assert.equal(r.ok, true);
  assert.equal(r.detected.id, 'goofyscator_v11');
  assert.equal(r.detected.version, 'v11');
  assert.ok(r.isFallback || r.partialNote, 'V11 best-effort result must be honestly partial');
  const json = replyJson(successReply(r, null, 'goofy11.lua'));
  assert.doesNotMatch(json, /Deobfuscation Complete/);
  assert.match(json, /GoofyScator V11/);
});

// ---------------------------------------------------------------------------
// Unluau
// ---------------------------------------------------------------------------
const RSB1_MOCK = 'RSB1:{const fs=require("fs");const i=process.argv.indexOf("-o");fs.writeFileSync(process.argv[i+1],"local a = 1\\nprint(a)\\n");}';
const RSB1_FAIL = 'RSB1:{process.exit(3);}';

await check('Unluau: bytecode sniffing + structural detection (RSB1 and raw Luau)', async () => {
  assert.equal(isUnluauInput(Buffer.from('RSB1\x01\x02\x00\x00payload')), true);
  assert.equal(isUnluauInput(Buffer.from([6, 0, 0, 0, 3, 0, 0, 0, 1, 2, 3, 4, 0, 9, 8, 7])), true);
  assert.equal(isUnluauInput(Buffer.from('\x1bLuaQ\x00\x01\x04\x08\x00\x00\x00\x00')), false, 'standard Lua bytecode stays with jte');
  assert.equal(isUnluauInput(Buffer.from('local x = 1\nprint(x)\n')), false);
  const d = detectService(Buffer.from('RSB1\x01\x02\x00\x00payload!'));
  assert.equal(d.best?.service?.id, 'unluau');
  const dRaw = detectService(Buffer.from([6, 0, 0, 0, 3, 0, 0, 0, 1, 2, 3, 4, 0, 9, 8, 7]));
  assert.equal(dRaw.best?.service?.id, 'unluau');
  const plain = detectService(Buffer.from('local x = 1\nprint(x)\n'));
  assert.notEqual(plain.best?.service?.id, 'unluau', 'plain Lua source must never detect as bytecode');
});

await check('Unluau: resolver override + status shape + graceful absence', async () => {
  const prevBin = process.env.UNLUAU_BIN;
  const prevCli = process.env.UNLUAU_CLI;
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'bx-unluau-resolve-'));
  try {
    const fake = path.join(tmp, 'Unluau.CLI.exe');
    await fsp.writeFile(fake, 'not really an executable');
    delete process.env.UNLUAU_CLI;
    process.env.UNLUAU_BIN = fake;
    const res = resolveUnluau();
    assert.equal(res?.path, fake);
    assert.equal(res?.kind, 'exe');
    assert.equal(hasUnluau(), true);
    assert.equal(unluauBinaryPresent(), true);
    const dll = path.join(tmp, 'Unluau.CLI.dll');
    await fsp.writeFile(dll, 'x');
    delete process.env.UNLUAU_BIN;
    process.env.UNLUAU_CLI = dll;
    assert.equal(resolveUnluau()?.kind, 'dll');
    const st = unluauStatus();
    assert.equal(typeof st.available, 'boolean');
    assert.ok('binary' in st && 'kind' in st && 'reason' in st);
    // Graceful failure: bogus exe should return ok:false, never throw.
    process.env.UNLUAU_BIN = fake;
    delete process.env.UNLUAU_CLI;
    const bad = await unluauDecompile(Buffer.from('RSB1\x00\x00\x00\x00\x00\x00'), { timeoutMs: 5_000 });
    assert.equal(bad.ok, false);
    assert.ok(bad.note && bad.note.length > 0, 'failure must carry a note');
  } finally {
    if (prevBin === undefined) delete process.env.UNLUAU_BIN; else process.env.UNLUAU_BIN = prevBin;
    if (prevCli === undefined) delete process.env.UNLUAU_CLI; else process.env.UNLUAU_CLI = prevCli;
    await fsp.rm(tmp, { recursive: true, force: true });
  }
  // If no binary is installed at all, the status reason must name the drop path.
  if (!resolveUnluau()) {
    const st = unluauStatus();
    assert.equal(st.available, false);
    assert.match(st.reason, /deobfuscators[\\/]unluau[\\/]dist/);
    const miss = await unluauDecompile(Buffer.from('RSB1\x00\x00\x00\x00\x00\x00'));
    assert.equal(miss.ok, false);
    assert.match(miss.note, /Unluau\.CLI/);
  }
});

await check('Unluau: immediate function-literal calls are parenthesized for valid Lua', async () => {
  const src = 'print(function(arg1, arg2)\n   return arg1 + arg2\nend(1, 41), "hello")\n';
  const fixed = wrapImmediateFunctionCalls(src);
  assert.match(fixed, /print\(\(function\(arg1, arg2\)/);
  assert.match(fixed, /end\)\(1, 41\)/);
  const untouched = 'local s = "function(a) end(1)" -- function(b) end(2)\n';
  assert.equal(wrapImmediateFunctionCalls(untouched), untouched, 'strings and comments must not be rewritten');
  const named = 'local function f(x) return x end\n';
  assert.equal(wrapImmediateFunctionCalls(named), named, 'named function declarations must not be wrapped');
});

await check('Unluau: mocked CLI decompile success + failure contract + temp cleanup', async () => {
  const prev = process.env.UNLUAU_BIN;
  const before = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('bx-unluau-')).length;
  try {
    process.env.UNLUAU_BIN = process.execPath; // node.exe acts as the mock CLI
    const okRes = await unluauDecompile(Buffer.from(RSB1_MOCK), { timeoutMs: 15_000 });
    assert.equal(okRes.ok, true, okRes.note);
    assert.match(okRes.code, /local a = 1/);
    assert.match(okRes.how, /Unluau\.CLI/);
    const failRes = await unluauDecompile(Buffer.from(RSB1_FAIL), { timeoutMs: 15_000 });
    assert.equal(failRes.ok, false);
    assert.match(failRes.note, /Unluau exited 3/);
  } finally {
    if (prev === undefined) delete process.env.UNLUAU_BIN; else process.env.UNLUAU_BIN = prev;
  }
  const after = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('bx-unluau-')).length;
  assert.ok(after <= before, `temp dirs leaked: ${before} -> ${after}`);
});

await check('Unluau pipeline lane: mock decompile wins → verified source, stage unluau-decompile', async () => {
  const prev = process.env.UNLUAU_BIN;
  try {
    process.env.UNLUAU_BIN = process.execPath;
    const r = await deobfuscate({ buffer: Buffer.from(RSB1_MOCK), filename: 'chunk.luac' });
    assert.equal(r.ok, true);
    assert.equal(r.detected.id, 'unluau');
    assert.equal(r.binaryOutput, false);
    assert.equal(r.verification.status, 'verified');
    assert.ok(r.code.includes('local a = 1'), 'decompiled Lua must be delivered');
    assert.match(r.how, /Unluau\.CLI/);
    assert.ok(r.stages.some((s) => s.name === 'unluau-decompile'), `stages: ${r.stages.map((s) => s.name)}`);
    assert.match(String(r.partialNote || ''), /compiled Luau bytecode/i);
    const json = replyJson(successReply(r, null, 'chunk.luac'));
    assert.doesNotMatch(json, /Deobfuscation Complete/);
    assert.match(json, /Unluau/);
  } finally {
    if (prev === undefined) delete process.env.UNLUAU_BIN; else process.env.UNLUAU_BIN = prev;
  }
});

await check('Unluau pipeline miss: honest raw-bytecode artifact (never fake source)', async () => {
  const prev = process.env.UNLUAU_BIN;
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'bx-unluau-miss-'));
  try {
    const fakeDll = path.join(tmp, 'Unluau.CLI.dll');
    await fsp.writeFile(fakeDll, 'not a real assembly');
    process.env.UNLUAU_BIN = fakeDll;
    const raw = Buffer.from([6, 0, 0, 0, 3, 0, 0, 0, 1, 2, 3, 4, 0, 9, 8, 7]);
    const r = await deobfuscate({ buffer: raw, filename: 'raw.luac' });
    assert.equal(r.ok, true);
    assert.equal(r.detected.id, 'unluau');
    assert.ok(r.stages.some((s) => s.name === 'unluau-decompile:miss'), `stages: ${r.stages.map((s) => s.name)}`);
    assert.match(String(r.partialNote || ''), /Unluau\.CLI could not decompile/i);
    if (!jteBinaryPresent()) {
      assert.equal(r.binaryOutput, true);
      assert.equal(r.outputBuffer.length, raw.length);
      assert.equal(r.verification.status, 'unverifiable');
      const json = replyJson(successReply(r, null, 'raw.luac'));
      assert.match(json, /Partial Recovery/);
      assert.doesNotMatch(json, /Deobfuscation Complete/);
    }
  } finally {
    if (prev === undefined) delete process.env.UNLUAU_BIN; else process.env.UNLUAU_BIN = prev;
    await fsp.rm(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Luraph pinned version commands
// ---------------------------------------------------------------------------
await check('Luraph version-pin commands apply their version to the pipeline', async () => {
  const tiny = Buffer.from('local x = 42\nprint("blah")\n');
  for (const [tag, version, accept] of [
    ['luraph_v15_2', 'v15.2', ['luraph']],
    ['luraph_v15_1', 'v15.1', ['luraph']],
    ['luraph_v14_3', 'v14.3', ['luraph', 'tokrascript']],
    ['luraph_v14', 'v14', ['luraph', 'tokrascript']],
  ]) {
    const spec = SERVICE_COMMANDS.find((s) => s.cmd === tag);
    assert.ok(spec, `.${tag} missing from catalog`);
    assert.equal(spec.serviceId, 'luraph');
    assert.equal(spec.version, version);
    assert.equal(resolveForced(null, { id: spec.serviceId, accept: spec.accept, version: spec.version, tag: spec.cmd })?.id, 'luraph');
    const r = await deobfuscate({
      buffer: tiny,
      filename: 'tiny.lua',
      forced: { id: 'luraph', accept, version, tag, label: tag },
    });
    assert.equal(r.ok, true);
    assert.equal(r.detected.id, 'luraph');
    assert.equal(r.detected.version, version, `.${tag} pin must set detected version ${version}`);
  }
});

// ---------------------------------------------------------------------------
// Catalog coverage for the requested names
// ---------------------------------------------------------------------------
await check('requested family names all map to real commands + services', async () => {
  const requested = [
    'luraph_v15_2', 'luraph_v15_1', 'luraph_v14_3', 'luraph_v14', 'hercules', 'clyde',
    'ironveil', 'luaobfuscator', 'prometheus', 'aqua', 'goofyscator_v11',
    'goofyscator_v10', 'leakd', 'luast', 'fulcrum', 'moonsec_v3', '77fuscator', 'unluau',
  ];
  const allCmdNames = COMMANDS.map((c) => c.data?.name).filter(Boolean);
  assert.equal(new Set(allCmdNames).size, allCmdNames.length, 'command names must be unique');
  for (const name of requested) {
    const spec = SERVICE_COMMANDS.find((s) => s.cmd === name);
    assert.ok(spec, `.${name} missing from catalog`);
    const cmd = commandByName(name);
    assert.ok(cmd, `.${name} not registered`);
    assert.equal(cmd.serviceCmd, true, `.${name} must be flagged serviceCmd`);
    const json = toSlashJson(cmd);
    assert.equal(json.name, name);
    assert.match(json.name, /^[-_\p{L}\p{N}]{1,32}$/u);
    assert.ok(json.description.length <= 100);
    const svc = serviceById(spec.serviceId);
    assert.ok(svc, `.${name} → unknown serviceId ${spec.serviceId}`);
    assert.ok(SERVICES.includes(svc));
  }
  assert.equal(SERVICE_COMMANDS.length, 38);
});

console.log(`\nfamilies-v229: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
