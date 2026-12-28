/**
 * Luraph replica flat-container lifter suite.
 *
 * The replicas produced by the supplied Luraph obfuscator are flat VM
 * containers: standard Luau bytecode lowered to custom VM words inside the
 * loader's two-LPH base85+LZMA wire. src/luraph-flat.js translates the words
 * back to a standard Luau v14 chunk; jte then decompiles that chunk to source.
 *
 * Covers:
 *   1. Detection + structural probe (replica vs real v15 samples).
 *   2. Flat container parse (string and Buffer inputs) + cheap rejection.
 *   3. Luau v14 chunk lifting + isLuauBytecode raw-v14 sniffing.
 *   4. Pipeline routing: canonical recovery (jt e present) or honest bytecode
 *      artifact (jte absent); heavy CFF build acceptance.
 *   5. Time-budget contract (expired budget never throws; lane skipped).
 *   6. MoonSec V3 detection beyond the head/tail detection windows.
 *
 * Run: node test/luraph-flat.js
 */
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFlatContainer, liftFlatContainer, looksLikeFlatContainer } from '../src/luraph-flat.js';
import { isLuauBytecode, jteBinaryPresent } from '../src/jte-lift.js';
import { deobfuscate } from '../src/pipeline.js';
import { detectService, fullBufferHasMoonSecV3 } from '../src/detect.js';
import { CONFIG } from '../src/config.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const canonicalPath = path.join(here, 'fixtures', 'luraph-v15.1-replica-trace-sample.lua');
const heavyPath = path.join(here, 'fixtures', 'luraph-v15.1-replica-heavy-sample.lua');
const closurePath = path.join(here, 'fixtures', 'luraph-v15.1-replica-closure-sample.lua');
const realSamplePath = path.join(here, 'fixtures', 'luraph-v15.1-real-sample.lua');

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

console.log('luraph flat container:');

const canonical = fs.readFileSync(canonicalPath);
const heavy = fs.readFileSync(heavyPath);

ok('replica fixture detects as Luraph and passes the flat-container probe', () => {
  const d = detectService(canonical);
  assert.equal(d.best?.service?.id, 'luraph', `deterministic detection expected luraph, got ${d.best?.service?.id}`);
  assert.equal(looksLikeFlatContainer(canonical), true);
  assert.equal(looksLikeFlatContainer(heavy), true);
});

ok('real v15 samples are not mistaken for flat containers; parse fails fast', () => {
  const real = fs.readFileSync(realSamplePath);
  assert.equal(looksLikeFlatContainer(real), false, 'real v15 sample must not pass the replica probe');
  const t0 = Date.now();
  const r = parseFlatContainer(real);
  assert.ok(r.error, 'real v15 sample must be rejected by the flat parser');
  assert.ok(Date.now() - t0 < 5_000, 'rejection must not burn the time budget');
  // Garbage input never throws.
  assert.ok(parseFlatContainer(Buffer.from([1, 2, 3])).error);
  assert.ok(parseFlatContainer('not lua at all').error);
});

ok('flat container parses from both string and Buffer input', () => {
  const fromStr = parseFlatContainer(canonical.toString('utf8'));
  const fromBuf = parseFlatContainer(canonical);
  assert.equal(fromStr.error, undefined);
  assert.equal(fromStr.nproto, 3);
  assert.equal(fromStr.consts.length, 31);
  assert.equal(fromStr.main, 1);
  assert.equal(fromBuf.error, undefined);
  assert.equal(fromBuf.nproto, 3);
  assert.equal(fromBuf.consts.length, fromStr.consts.length);
  // Raw decompressed container bytes (plain Uint8Array, not Buffer) parse too.
  const raw = parseFlatContainer(new Uint8Array(fromStr.data));
  assert.equal(raw.error, undefined);
  assert.equal(raw.nproto, 3);
  assert.equal(raw.main, 1);
});

ok('flat container lifts to a standard Luau v14 chunk', () => {
  const lifted = liftFlatContainer(canonical);
  assert.ok(Buffer.isBuffer(lifted.luac));
  assert.equal(lifted.luac[0], 14, 'Luau bytecode version must be 14');
  assert.equal(lifted.luac[1], 3, 'Luau types version must be 3');
  assert.equal(isLuauBytecode(lifted.luac), true, 'raw Luau v14 chunk must sniff as Luau bytecode');
  assert.equal(lifted.lps.length, 3);
  const heavyLift = liftFlatContainer(heavy);
  assert.ok(heavyLift.luac.length > lifted.luac.length, 'heavy build lifts to a larger chunk');
});

ok('closure/upvalue build lifts CAPTURE descriptors', () => {
  const src = fs.readFileSync(closurePath);
  const p = parseFlatContainer(src);
  assert.equal(p.error, undefined);
  assert.ok(p.protos.some((pr) => pr.ups.length > 0), 'closure fixture must exercise upvalue descriptors');
  const lifted = liftFlatContainer(src);
  assert.ok(lifted.lps.some((lp) => lp.numupvalues > 0), 'lifted chunk must carry upvalues');
  assert.equal(isLuauBytecode(lifted.luac), true);
});

await okAsync('pipeline closures: nested upvalues decompile to verified source', async () => {
  const src = fs.readFileSync(closurePath);
  const r = await deobfuscate({ buffer: src, filename: 'luraph-v15.1-replica-closure-sample.lua' });
  assert.equal(r.ok, true);
  if (jteBinaryPresent()) {
    assert.match(r.how, /Luraph flat-container bytecode lift \+ jte decompile/);
    assert.match(r.code, /"Hello, "/);
    assert.match(r.code, /print\(/);
    assert.equal(r.verification.status, 'verified');
  } else {
    assert.equal(r.binaryOutput, true);
    assert.equal(r.outputBuffer?.[0], 14);
  }
});

await okAsync('pipeline canonical: full readable source when jte is available', async () => {
  const r = await deobfuscate({ buffer: canonical, filename: 'luraph-v15.1-replica-trace-sample.lua' });
  assert.equal(r.ok, true);
  if (jteBinaryPresent()) {
    assert.match(r.how, /Luraph flat-container bytecode lift \+ jte decompile/);
    assert.equal(r.binaryOutput, false);
    assert.match(r.code, /print\("Hello, world", 55\)/);
    assert.equal(r.verification.status, 'verified');
  } else {
    assert.equal(r.binaryOutput, true, 'without jte the lifted chunk is delivered as a binary artifact');
    assert.equal(r.outputBuffer?.[0], 14);
    assert.match(r.partialNote || '', /jte decompiler could not produce source/);
  }
  assert.ok((r.stages || []).some((s) => s.name === 'luraph-flat:lift'), 'flat lane must run before v15 lanes');
});

await okAsync('pipeline heavy: CFF build is accepted and delivered honestly', async () => {
  const r = await deobfuscate({ buffer: heavy, filename: 'luraph-v15.1-replica-heavy-sample.lua' });
  assert.equal(r.ok, true);
  if (jteBinaryPresent()) {
    assert.match(r.how, /Luraph flat-container bytecode lift \+ jte decompile/);
    assert.equal(r.binaryOutput, false);
    assert.ok(r.code.length > 200, 'heavy source must be non-trivial');
    assert.match(r.code, /print\(/);
    assert.equal(r.verification.status, 'verified');
    assert.match(r.partialNote || '', /state-machine dispatcher|verify/i);
  } else {
    assert.equal(r.binaryOutput, true);
    assert.equal(r.outputBuffer?.[0], 14);
    assert.ok(r.outputBuffer.length > 500);
  }
});

await okAsync('expired budget skips the flat lane and never throws', async () => {
  const original = CONFIG.engineTimeoutMs;
  CONFIG.engineTimeoutMs = 0;
  try {
    const r = await deobfuscate({ buffer: canonical, filename: 'luraph-v15.1-replica-trace-sample.lua' });
    assert.equal(r.ok, true, 'deobfuscate must not reject on an expired budget');
    assert.ok(r.code.length > 0);
    assert.match(r.partialNote || '', /Time budget \(\d+s\) reached/);
    const flatStage = (r.stages || []).find((s) => s.name === 'luraph-flat:miss');
    assert.ok(flatStage && /skipped/i.test(String(flatStage.detail || '')), 'flat lane must be skipped when the budget is spent');
    assert.ok(!(r.stages || []).some((s) => s.name === 'luraph-flat:hit'));
  } finally {
    CONFIG.engineTimeoutMs = original;
  }
  assert.equal(CONFIG.engineTimeoutMs, original, 'config must be restored');
});

await okAsync('MoonSec V3 watermark beyond head/tail windows still detects as moonsec_v3', async () => {
  // Head window is 256KB, tail window 64KB; bury the banner in the middle.
  const src = `-- filler\n`.repeat(40_000)
    + `--[[ This file was protected with MoonSec V3 ]]\nlocal marker = 1\n`
    + `-- filler\n`.repeat(12_000);
  const buf = Buffer.from(src, 'utf8');
  assert.equal(fullBufferHasMoonSecV3(buf), true);
  const d = detectService(buf);
  assert.equal(d.best?.service?.id, 'moonsec_v3', `expected moonsec_v3, got ${d.best?.service?.id}`);
  assert.ok((d.best?.evidence || []).some((e) => /full-buffer scan/i.test(e)), 'evidence must name the full-buffer scan');
});

console.log(`\nluraph-flat: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
