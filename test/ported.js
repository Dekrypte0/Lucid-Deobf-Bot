/**
 * Ported OmniDBF family suite (v2.24.0).
 *
 * Covers the vendored family deobfuscators (vendor/omnidbf/) through the
 * REAL bridge: src/ported.js -> spawnHardened -> src/ported-worker.cjs.
 * Fixtures are the upstream OmniDBF Samples (test/fixtures/ported/).
 *
 * Run: node test/ported.js
 */
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { runPorted, portedFamilyFor, PORTED_FIRST, PORTED_FAMILIES } from '../src/ported.js';
import { verifyCode } from '../src/validate.js';
import { detectService } from '../src/detect.js';
import { SERVICE_COMMANDS } from '../src/service-catalog.js';
import { deobfuscate } from '../src/pipeline.js';
import { successReply } from '../src/replies.js';

const require = createRequire(import.meta.url);

const here = path.dirname(fileURLToPath(import.meta.url));
const fix = (name) => path.join(here, 'fixtures', 'ported', name);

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

console.log('ported: registry');
ok('eight ported families registered (incl. LeakD via Prostone, WeAreDevs via Prometheus)', () => {
  for (const id of ['clyde', 'luaobfuscator_com', 'prostone', 'leakd', 'ironveil', 'moonveil', 'prometheus', 'wearedevs']) {
    assert.ok(portedFamilyFor(id), `${id} missing`);
    assert.ok(fs.existsSync(path.join(here, '..', 'vendor', 'omnidbf', 'deobfuscators', PORTED_FAMILIES[id].mod)), `${id} module missing on disk`);
  }
});
ok('PORTED_FIRST = {clyde, ironveil, leakd, luaobfuscator_com, prostone, wearedevs}', () => {
  assert.deepStrictEqual([...PORTED_FIRST].sort(), ['clyde', 'ironveil', 'leakd', 'luaobfuscator_com', 'prostone', 'wearedevs']);
});
ok('LeakD ported family is marked partial with an honest note', () => {
  const fam = portedFamilyFor('leakd');
  assert.strictEqual(fam.partial, true);
  assert.match(fam.partialNote, /partial ast\/vm lift/i);
});
ok('unknown family -> null', () => {
  assert.strictEqual(portedFamilyFor('luraph'), null);
  assert.strictEqual(portedFamilyFor(null), null);
});
ok('.prostone command exists in the catalog', () => {
  const p = SERVICE_COMMANDS.find((s) => s.cmd === 'prostone');
  assert.ok(p, 'prostone command missing');
  assert.strictEqual(p.serviceId, 'prostone');
});
ok('prostone carries ZERO indicators (no auto false positives)', () => {
  const plain = detectService(Buffer.from('local x = 1 print(x)'));
  assert.ok(!plain.best || plain.best.service.id !== 'prostone');
  const svc = detectService(Buffer.from('Prostone protected build')).candidates.find((c) => c.id === 'prostone');
  assert.ok(!svc, 'prostone must not auto-win on its own name');
});

console.log('ported: Clyde (vendored static VM inverter)');
await okAsync('stack-vm sample lifts to the original program', async () => {
  const r = await runPorted('clyde', fix('full_stack_max.lua'), { timeoutMs: 120_000 });
  assert.ok(r.ok, `miss: ${r.error}`);
  assert.ok(r.output.includes('full protection test'), `output missing original program: ${JSON.stringify(r.output.slice(0, 80))}`);
  const v = verifyCode(r.output, { lang: 'lua', filename: 'clyde_stack.lua' });
  assert.notStrictEqual(v.status, 'failed', `output not parseable: ${v.detail}`);
});
await okAsync('reg-vm sample lifts', async () => {
  const r = await runPorted('clyde', fix('full_reg_max.lua'), { timeoutMs: 120_000 });
  assert.ok(r.ok, `miss: ${r.error}`);
  assert.ok(r.output.length > 10 && r.output.length < 8_000_000);
});
await okAsync('simple + 1.lua samples lift', async () => {
  for (const f of ['simple_vm_normal.lua', '1.lua']) {
    const r = await runPorted('clyde', fix(f), { timeoutMs: 120_000 });
    assert.ok(r.ok, `${f}: ${r.error}`);
  }
});

console.log('ported: IronVeil V1');
await okAsync('obf.lua recovers the real program (ground truth markers)', async () => {
  const r = await runPorted('ironveil', fix('obf.lua'), { timeoutMs: 120_000 });
  assert.ok(r.ok, `miss: ${r.error}`);
  assert.ok(r.output.includes('game:GetService("Players")'), 'Players service missing');
  assert.ok(r.output.includes('ORBIT_RADIUS'), 'recovered config missing');
  assert.ok(r.output.length < 123_139, 'output must be a real peel, not an echo');
  const v = verifyCode(r.output, { lang: 'lua', filename: 'iv.lua' });
  assert.notStrictEqual(v.status, 'failed', `not parseable: ${v.detail}`);
});

console.log('ported: LuaObfuscator.com');
await okAsync('ChaoticEvil sample reconstructs', async () => {
  const r = await runPorted('luaobfuscator_com', fix('luaobf_chaoticevil.lua'), { timeoutMs: 120_000 });
  assert.ok(r.ok, `miss: ${r.error}`);
  assert.ok(r.output.length > 500, 'output too small');
  const v = verifyCode(r.output, { lang: 'lua', filename: 'lo.lua' });
  assert.notStrictEqual(v.status, 'failed', `not parseable: ${v.detail}`);
});

console.log('ported: Prometheus (MIT fallback deobfuscator)');
await okAsync('real weak-preset Prometheus fixture is recovered without the Rust engine', async () => {
  const input = path.join(here, 'fixtures', 'prometheus-weak-obf.lua');
  const r = await runPorted('prometheus', input, { timeoutMs: 120_000 });
  assert.ok(r.ok, `miss: ${r.error}`);
  for (const marker of ['GetService', 'Players', 'LocalPlayer', 'WalkSpeed']) {
    assert.ok(r.output.includes(`"${marker}"`), `decoded marker ${marker} missing`);
  }
  const v = verifyCode(r.output, { lang: 'lua', filename: 'prometheus.lua' });
  assert.notStrictEqual(v.status, 'failed', `output not parseable: ${v.detail}`);
});

console.log('ported: WeAreDevs (Prometheus lineage)');
await okAsync('real WeAreDevs fixtures recover the original programs', async () => {
  const small = path.join(here, 'fixtures', 'thirdparty', 'wearedevs-obf.lua');
  const r1 = await runPorted('wearedevs', small, { timeoutMs: 60_000 });
  assert.ok(r1.ok, `small miss: ${r1.error}`);
  assert.match(r1.output, /Instance\.new\("Part"\)/);
  const v1 = verifyCode(r1.output, { lang: 'lua', filename: 'wearedevs.lua' });
  assert.notStrictEqual(v1.status, 'failed', `small output not parseable: ${v1.detail}`);

  const big = path.join(here, 'fixtures', 'thirdparty', 'wearedevs-obf2.lua');
  const r2 = await runPorted('wearedevs', big, { timeoutMs: 60_000 });
  assert.ok(r2.ok, `large miss: ${r2.error}`);
  assert.ok(r2.output.length > 5_000, `large output too small (${r2.output.length}B)`);
  assert.match(r2.output, /GetService\("Players"\)/);
  // The upstream Prometheus deobfuscator can leave a goto targeting a label
  // inside a sibling branch; verifyCode grades that honestly (not "verified"),
  // so the contract here is the recovered program text, not a clean parse.
  // v2.30.0: the vendored jumps.js referenced undefined constants, so the
  // jump clean/pull pass threw and the goto/label mess was left in the output.
  // With the fix the large sample must come out syntax-verified and label-free.
  const v2 = verifyCode(r2.output, { lang: 'lua', filename: 'wearedevs2.lua' });
  assert.strictEqual(v2.status, 'verified', `large output not parseable: ${v2.detail}`);
  assert.doesNotMatch(r2.output, /\bgoto\b|::[A-Za-z_]/);
});

console.log('ported: Prostone (Prometheus-derived AST+VM pipeline)');
await okAsync('non-Prostone input never invents output (clean fail or optimizer round-trip)', async () => {
  const plain = path.join(here, 'fixtures', 'ported-not-prostone.lua');
  fs.writeFileSync(plain, 'local x = 1 print("hello")\n');
  const r = await runPorted('prostone', plain, { timeoutMs: 60_000 });
  if (r.ok) {
    // detect:false retry runs the AST pipeline on plain Lua — its optimizer
    // drops dead locals, so an EXACT round-trip is not guaranteed. The honest
    // contract: the program statements survive, nothing is invented, nothing
    // expands. (Forced-command semantics: the user asked for Prostone; the
    // pipeline's passthrough guard covers auto-path abuse.)
    assert.ok(r.output.includes('print("hello")'), `program lost: ${JSON.stringify(r.output.slice(0, 80))}`);
    assert.ok(r.output.length <= 40, `output expanded: ${r.output.length}B`);
  } else {
    assert.ok(r.error && r.error.length > 0);
  }
});
await okAsync('nonexistent module path reports a bridge error', async () => {
  const r = await runPorted('clyde', '/nonexistent/input.lua', { timeoutMs: 30_000 });
  assert.ok(!r.ok);
});
await okAsync('large WeAreDevs sample lifts clean through Prostone (jumps.js fix)', async () => {
  const big = path.join(here, 'fixtures', 'thirdparty', 'wearedevs-obf2.lua');
  const r = await runPorted('prostone', big, { timeoutMs: 60_000 });
  assert.ok(r.ok, `miss: ${r.error}`);
  assert.match(r.output, /GetService\("Players"\)/);
  const v = verifyCode(r.output, { lang: 'lua', filename: 'prostone-wearedevs2.lua' });
  assert.strictEqual(v.status, 'verified', `output not parseable: ${v.detail}`);
  assert.doesNotMatch(r.output, /\bgoto\b|::[A-Za-z_]/);
});

console.log('ported: vendored pattern engine (interp/patterns.js)');
ok('pattern captures + position captures resolve (MAX_CAPS / UNFINISHED fix)', () => {
  const patterns = require('../vendor/omnidbf/deobfuscators/ProstoneDeobf/src/interp/patterns.js');
  const m = patterns.find('key=value42', '(%a+)=(%w+)');
  assert.ok(m, 'pattern must match');
  assert.deepStrictEqual(m.captures, ['key', 'value42']);
  const pos = patterns.find('abc', '()b()');
  assert.ok(pos, 'position capture must match');
  assert.deepStrictEqual(pos.captures, [2, 3]);
  const u = patterns.find('x=1', '(%a+)=(%d+)');
  assert.deepStrictEqual(u.captures, ['x', '1']);
  const g = patterns.find('abc123def456', '(%d+)');
  assert.deepStrictEqual(g.captures, ['123']);
});

console.log('ported: LeakD (Prostone AST+VM partial lift)');
await okAsync('LeakD-branded build routes to the Prostone lift and stays honestly partial', async () => {
  const weak = fs.readFileSync(path.join(here, 'fixtures', 'prometheus-weak-obf.lua'), 'utf8');
  const buffer = Buffer.from('-- This File Was Obfuscated By LeakD V.1.0.7 | discord.gg/qteAQmfJmP\n' + weak);
  const r = await deobfuscate({ buffer, filename: 'leakd-weak.lua' });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.detected.id, 'leakd');
  assert.match(r.how, /Prostone AST\+VM partial lift/);
  assert.strictEqual(r.isPartial, true, 'LeakD lift must be flagged partial');
  assert.match(r.partialNote, /Partial AST\/VM lift/i);
  assert.strictEqual(r.verification?.status, 'verified', `lift not parseable: ${r.verification?.detail}`);
  for (const marker of ['GetService', 'Players', 'LocalPlayer', 'WalkSpeed']) {
    assert.ok(r.code.includes(marker), `decoded marker ${marker} missing`);
  }
  assert.ok(r.stages.some((s) => s.name === 'ported:hit'), 'Prostone lift lane must have run');
  const payload = successReply(r, null, 'leakd-weak.lua');
  const json = JSON.stringify(payload.components.map((c) => (typeof c.toJSON === 'function' ? c.toJSON() : c)));
  assert.doesNotMatch(json, /Deobfuscation Complete/);
  assert.match(json, /Partial Recovery/);
});

console.log('ported: MoonVeil (static-only port, dump runtime stubbed)');
await okAsync('VM build degrades to an honest miss (engine/harvest still own it)', async () => {
  const r = await runPorted('moonveil', fix('moonveil_2023.lua'), { timeoutMs: 120_000 });
  assert.ok(!r.ok, 'static-only port must not claim VM recovery');
  assert.ok(r.meta && (r.meta.version === '2.0.23' || r.meta.score >= 8), `detection meta weak: ${JSON.stringify(r.meta)}`);
});

console.log(`\nported: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
