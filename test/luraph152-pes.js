/**
 * Luraph v15.2 recovery bridge (src/luraph152-pes.js) regressions.
 *
 * The reported 317,788-byte v15.2 sample is not present in this repository,
 * so no test here claims to reproduce it. What is pinned down:
 *   1. detection preserves a v15.2 version header (routing prerequisite);
 *   2. pes output classification never promotes traces/partials to complete;
 *   3. the vendored pes-151 bridge runs bounded and honestly — a complete,
 *      AST-verified lift of a real v15.x fixture when the engine is
 *      available on this platform, a clean null otherwise;
 *   4. platform Luau resolution (win32→windows dir mapping) finds binaries.
 */
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { detectService } from '../src/detect.js';
import { luauPlatformDir, resolveLuauBinary } from '../src/luraph-rust.js';
import { probePes152, runPes152, classifyPesOutput } from '../src/luraph152-pes.js';

// 1. Version preservation: a v15.2 header must survive detection verbatim
//    (the pipeline's dedicated path keys off /^v15\.2/).
{
  const buf = Buffer.from('-- Protected using Luraph Obfuscator v15.2\nlocal x = LPH_ENCFUNC\nreturn setmetatable({[1]=string.char}, {})\n');
  const d = detectService(buf);
  assert.equal(d.best?.service.id, 'luraph', 'v15.2 header should detect as Luraph');
  assert.equal(d.best?.version, 'v15.2', `version must be preserved verbatim, got ${d.best?.version}`);
  console.log('ok - detection preserves v15.2');
}

// 2. Classification honesty.
{
  const clean = 'local function a(b) return b + 1 end\nreturn a(1)\n';
  let c = classifyPesOutput(clean, '2 functions, 0 unlifted');
  assert.deepEqual([c.complete, c.phase], [true, 'devirt']);

  c = classifyPesOutput(clean, '2 functions, 3 unlifted');
  assert.deepEqual([c.complete, c.phase], [false, 'partial']);

  c = classifyPesOutput('return error("devirt: unknown opcode")\n', '2 functions, 0 unlifted');
  assert.deepEqual([c.complete, c.phase], [false, 'partial']);

  c = classifyPesOutput('-- ENVLOG TRACE: behavior only; this is not devirtualized source\nprint(1)\n', 'run status: finished');
  assert.deepEqual([c.complete, c.phase], [false, 'trace']);

  // No trustworthy counts -> never complete.
  c = classifyPesOutput(clean, 'no diagnostics here');
  assert.equal(c.complete, false);
  console.log('ok - pes classification is conservative');
}

// 3. Platform resolution finds the vendored Luau builds for this OS/arch
//    (regression: Node 'win32' vs vendored 'windows-x86_64' dir name).
{
  const dir = `vendor/external/2zvh-luraph/src/bin/${luauPlatformDir()}`;
  const ast = resolveLuauBinary('luau-ast');
  assert.ok(fs.existsSync(dir), `vendored Luau dir missing: ${dir}`);
  assert.ok(ast && fs.existsSync(ast), `luau-ast not resolvable for ${luauPlatformDir()}`);
  console.log(`ok - Luau binaries resolve (${luauPlatformDir()} -> ${ast})`);
}

// 4. Bridge behaviour on a real fixture (bounded, honest null when unavailable).
{
  const probe = probePes152();
  const fixture = 'test/fixtures/luraph-v15.1-cf96f658de290478.lua';
  assert.ok(fs.existsSync(fixture), 'fixture missing');
  const input = fs.readFileSync(fixture, 'utf8');

  if (!probe.available) {
    const r = await runPes152(input, { timeoutMs: 10_000 });
    assert.equal(r, null, 'unavailable engine must return null, not throw');
    console.log(`ok - pes unavailable honestly (${probe.reason})`);
  } else {
    const started = Date.now();
    const r = await runPes152(input, { timeoutMs: 120_000 });
    assert.ok(r, 'pes-151 produced no verified output on the v15.1 fixture');
    assert.equal(r.verification.status, 'verified');
    assert.notEqual(r.code, input);
    assert.ok(!r.code.includes('pespatron'), 'pes advertising header must be stripped');
    assert.equal(r.complete, true, `expected complete lift on this fixture, got phase=${r.phase} (${r.how})`);
    assert.ok(Date.now() - started < 120_000, 'bridge exceeded its budget');
    console.log(`ok - pes-152 bridge recovers fixture (${r.functions} functions, ${r.elapsedMs}ms)`);

    // Bounded: a ~1.5s budget must end promptly with null or a result that
    // is still honestly classified — never a hang, never an exception.
    const t0 = Date.now();
    const r2 = await runPes152(input, { timeoutMs: 1_500 });
    assert.ok(Date.now() - t0 < 30_000, 'tiny-budget run hung');
    if (r2) assert.ok(r2.verification.status === 'verified');
    console.log(`ok - pes-152 tiny-budget run bounded (${Date.now() - t0}ms -> ${r2 ? r2.phase : 'null'})`);
  }
}

// 5. Routing: a v15.2-labelled input must take the pes lane before the
//    v15.1-era ext engine. (Routing regression only — the buffer is the
//    v15.1 fixture with a v15.2 header line, NOT the reported sample.)
{
  process.env.ENGINE_TIMEOUT_S = process.env.ENGINE_TIMEOUT_S || '240';
  const { deobfuscate } = await import('../src/pipeline.js');
  const labelled = '-- Protected using Luraph Obfuscator v15.2\n' + fs.readFileSync('test/fixtures/luraph-v15.1-cf96f658de290478.lua', 'utf8');
  const r = await deobfuscate({ buffer: Buffer.from(labelled, 'utf8'), filename: 'labelled-v15.2.lua' });
  const names = (r.stages || []).map((s) => s.name);
  const pesAt = names.findIndex((n) => n.includes('pes-attempt'));
  const extAt = names.findIndex((n) => n.includes('ext-attempt'));
  // Native Rust has first shot for every v15.x; when it completes, pes is
  // correctly never attempted. When it misses, pes must precede ext.
  const rustHit = names.includes('luraph15:rustvm-hit');
  assert.ok(rustHit || pesAt >= 0, `expected rust hit or a pes attempt stage, got: ${names.join(', ')}`);
  if (!rustHit) assert.ok(extAt === -1 || pesAt < extAt, 'pes must run before ext for v15.2');
  assert.equal(r.detected.version, 'v15.2');
  assert.equal(r.verification.status, 'verified', `pipeline result not verified: ${JSON.stringify(r.verification)}`);
  assert.notEqual(r.code.trim(), labelled.trim());
  console.log(`ok - v15.2 routing lane (${names.filter((n) => n.includes('pes') || n.includes('rustvm')).join(', ')})`);
}

// 6. Version gates generalize: future majors/minors take the dedicated
//    lanes instead of falling off a /^v15/ or /14\.[6-9]/ cliff.
{
  const P = await import('../src/pipeline.js');
  assert.deepEqual(P.parseLuraphVersion('v15.2'), { major: 15, minor: 2 });
  assert.deepEqual(P.parseLuraphVersion('14.7'), { major: 14, minor: 7 });
  assert.equal(P.parseLuraphVersion(''), null);
  assert.equal(P.isLuraphV15Plus('v15'), true);
  assert.equal(P.isLuraphV15Plus('v15.2'), true);
  assert.equal(P.isLuraphV15Plus('v16'), true, 'future majors must enter the dedicated lane');
  assert.equal(P.isLuraphV15Plus('v14.9'), false);
  assert.equal(P.isLuraphV15Plus(null), false);
  assert.equal(P.isLuraphV152Plus('v15.1'), false);
  assert.equal(P.isLuraphV152Plus('v15.2'), true);
  assert.equal(P.isLuraphV152Plus('v15.10'), true);
  assert.equal(P.isLuraphV152Plus('v16'), true);
  assert.equal(P.isLuraphV151Plus('v15.0'), false);
  assert.equal(P.isLuraphV151Plus('v15.1'), true);
  assert.equal(P.isLuraphV151Plus('v15.2'), true);
  assert.equal(P.isLuraphV151Plus('v16'), true);
  assert.equal(P.isLuraphV151Plus(null), false);
  assert.equal(P.isLuraphV14Minor('v14.10', 6, 99), true, 'two-digit minors belong to the 14x lane');
  assert.equal(P.isLuraphV14Minor('v14.3', 1, 3), true);
  assert.equal(P.isLuraphV14Minor('v14.4', 1, 3), false);
  console.log('ok - Luraph version gates generalize');
}

// 7. Hercules: the prepared .NET binary is preferred when present; the
//    pure-Python fallback (rex-deob deobfhercules) runs when it is not.
{
  const { runExternal, externalEngineFor, externalBlockReason, resolveArtifact } = await import('../src/external-engines.js');
  const herc = externalEngineFor('hercules');
  assert.ok(herc?.fallbackPlan, 'hercules must register a fallback plan');
  if (!externalBlockReason(herc)) {
    if (resolveArtifact('HerculesDeobfuscator')) {
      const r = await runExternal('hercules', 'vendor/external/rex-deob/engines/hercules/test_samples/sample_VM.lua', { timeoutMs: 60_000 });
      assert.equal(r.ok, true, `hercules .NET engine failed: ${r.error || ''}`);
      assert.equal(r.how, herc.label);
      assert.match(r.output, /This file was deobfuscated by VX/);
      assert.doesNotMatch(r.output, /Decompiled by deobfhercules/);
    } else {
      const r = await runExternal('hercules', 'vendor/external/rex-deob/engines/hercules/test_samples/sample_calculator_maximum.lua', { timeoutMs: 60_000 });
      assert.equal(r.ok, true, `hercules fallback failed: ${r.error || ''}`);
      assert.equal(r.how, herc.fallbackLabel);
      assert.match(r.output, /Decompiled by deobfhercules/);
    }
  }
  console.log('ok - hercules primary/fallback');
}

// 8. Corpus-driven detection gaps (terrorlua/obfuscator-samples):
//    - LuaObfuscator VM-mode prelude without banner/domain
//    - PSU v5 "obfuscated by" banner embedded in a string, outranking the
//      shared AztupBrew decoy text that other VMs embed
//    - LPS payload marker outranking the Prometheus VMify wrapper shape
{
  const { detectService } = await import('../src/detect.js');
  const vm = detectService(Buffer.from('local v0=tonumber;local v1=string.byte;local v2=string.char;local v3=string.sub;local v4=string.gsub;local v5=string.rep;local v6=table.concat;local v7=table.insert;local v8=math.ldexp;local v9=getfenv or function() return _ENV;end ;'));
  assert.equal(vm.best?.service.id, 'luaobfuscator_com', 'LuaObfuscator VM prelude must detect bannerless');
  const psu = detectService(Buffer.from('local x="This script is Obfuscated by PSU Obfuscator v5.0A | https://psu.dev" local d="Are you using AztupBrew, clvbrew, or IB2? Congratulations! You\'re deobfuscated!"'));
  assert.equal(psu.best?.service.id, 'psu', 'PSU v5 banner must outrank embedded decoy strings');
  assert.equal(psu.best?.version, 'v5.0A');
  const lps = detectService(Buffer.from('return(function(a,b,c,d,e,f,g,h,i,j) local x=[==[LPS/r@bQ,!?BU^KhV&lNgSK7$&]5i#)9cMkqJ]==] end)'));
  assert.equal(lps.best?.service.id, 'lps', 'LPS payload marker must outrank Prometheus wrapper shape');
  const mv = detectService(Buffer.from('-- This script was generated using the MoonVeil Obfuscator v1.4.5 [https://moonveil.cc]\nlocal x=1'));
  assert.equal(mv.best?.service.id, 'moonveil');
  assert.equal(mv.best?.version, 'v1.4.5', 'MoonVeil "the ... Obfuscator" banner must parse its version');
  console.log('ok - corpus detection gaps (LuaObfuscator VM, PSU v5, LPS, MoonVeil version)');
}

// 9. Luraph v14.6–v14.9 bridge selects the matching CLI engine (cli.py
//    --engine 14.x; deob.py only registers v15).
{
  const { selectLuraph14xEngine } = await import('../src/luraph14x.js');
  assert.equal(selectLuraph14xEngine('v14.6'), '14.6');
  assert.equal(selectLuraph14xEngine('14.7'), '14.7');
  assert.equal(selectLuraph14xEngine('v14.8'), '14.8');
  assert.equal(selectLuraph14xEngine('v14.9'), '14.9');
  assert.equal(selectLuraph14xEngine('v14.5'), null);
  assert.equal(selectLuraph14xEngine('v15.2'), null);
  assert.equal(selectLuraph14xEngine(''), null);
  console.log('ok - luraph14x engine selection');
}

// 10. Placeholder/skeleton outputs ("-- empty chunk", empty main shell) are
//     rejected so lanes fall through instead of claiming recovery.
{
  const { hasSubstantiveLua } = await import('../src/validate.js');
  assert.equal(hasSubstantiveLua('-- empty chunk\n'), false);
  assert.equal(hasSubstantiveLua('-- Deobfuscated\n\nlocal function main()\nend\n\nreturn main()\n'), false);
  assert.equal(hasSubstantiveLua('local function main() end return main()'), false);
  assert.equal(hasSubstantiveLua('print("hi")'), true);
  assert.equal(hasSubstantiveLua('local x = 1'), true);
  assert.equal(hasSubstantiveLua('local v8=loadstring(game:HttpGet("https://x"))();'), true);
  console.log('ok - placeholder/skeleton output rejection');
}

console.log('luraph152-pes: all checks passed');
