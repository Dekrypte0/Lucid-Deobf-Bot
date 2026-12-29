/**
 * Regression suite for the Luraph v14.x runtime-state devirtualizer (v2.6.0).
 *
 * Covers the real-world failure case: the TokraScript sample
 * (Luraph v14.4.2 payload VM) that previously deobfuscated to a bare,
 * unreadable VM-entry stub. The new stage must:
 *   1. probe available,
 *   2. refuse non-v14 input (graceful null),
 *   3. recover: decoded payload binary + deserialized state + loadstring stub,
 *   4. emit verified, readable Lua with the constant pool + structure,
 *   5. run through the full pipeline producing a readable (non-stub) result.
 *
 * Run: node test/luraph14.js   (also registered in test/all.js)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const { runLuraph14Devirt, probeLuraph14 } = await import(pathToFileURL(path.join(root, 'src', 'luraph14.js')).href);
const { deobfuscate } = await import(pathToFileURL(path.join(root, 'src', 'pipeline.js')).href);

const SAMPLE = path.join(root, 'test', 'fixtures', 'tokrascript-6961824067-sample.luau');
let pass = 0;
let fail = 0;

function check(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => { pass += 1; console.log(`  PASS ${name}`); })
    .catch((e) => { fail += 1; console.error(`  FAIL ${name}: ${e.message}`); });
}

const probe = probeLuraph14();

await check('probe: vendored harness + luau available', () => {
  assert.equal(probe.available, true, `unavailable: ${probe.reason}`);
});

if (probe.available) {
  const src = fs.readFileSync(SAMPLE, 'latin1');

  await check('refuses non-LPH# input gracefully (null, no throw)', async () => {
    const r = await runLuraph14Devirt('local x = 1\nprint("hello")\n', { timeoutMs: 30_000, version: 'v14.4.2' });
    assert.equal(r, null);
  });

  await check('recovers runtime state from the TokraScript v14.4.2 sample', async () => {
    const r = await runLuraph14Devirt(src, { timeoutMs: 120_000, version: 'v14.4.2' });
    assert.ok(r, 'devirt returned null');
    assert.ok(r.code && r.code.length > 1000, 'output too small');
    assert.ok(r.meta.payloadBytes >= 500_000, `payload binary capture too small: ${r.meta.payloadBytes}`);
    assert.ok(r.meta.stubBytes > 1000, `stub not captured: ${r.meta.stubBytes}`);
    assert.ok(r.meta.constants && r.meta.constants.strings >= 50, 'constant pool not parsed');
    assert.ok(r.meta.struct.tables >= 100, 'deserialized state too small');
  });

  await check('output is verified Lua containing stub + pool + structure', async () => {
    const r = await runLuraph14Devirt(src, { timeoutMs: 120_000, version: 'v14.4.2' });
    assert.ok(r, 'devirt returned null');
    assert.equal(r.verification.status, 'verified');
    assert.ok(r.code.includes('recovered source'), 'stub section missing');
    assert.ok(r.code.includes('CONSTANTS'), 'constant pool section missing');
    assert.ok(r.code.includes('loadstring'), 'stub code not embedded');
    assert.ok(r.code.includes('program structure'), 'structure section missing');
  });

  await check('devirtualized source: full CFG lift with structure + zero degraded edges', async () => {
    const r = await runLuraph14Devirt(src, { timeoutMs: 120_000, version: 'v14.4.2' });
    assert.ok(r && r.meta.lift, 'no lift produced');
    const lift = r.meta.lift;
    // the 1,687-instruction stream: every reachable instruction lifted, decoys dropped
    assert.ok(lift.instructions >= 1600, `instruction count regressed: ${lift.instructions}`);
    assert.ok(lift.reachable >= 900, `reachable count regressed: ${lift.reachable}`);
    assert.ok(lift.decoys >= 600, `decoy drop count regressed: ${lift.decoys}`);
    assert.ok(lift.protos >= 20, `proto count regressed: ${lift.protos}`);
    assert.equal(lift.verified, true, 'lifted source failed luau-ast verification');
    assert.equal(lift.degraded, 0, `unstructured edges remain: ${lift.degraded}`);
    assert.ok(lift.whileLoops >= 10 && lift.forLoops >= 3, `structure recovery regressed: ${JSON.stringify({ w: lift.whileLoops, f: lift.forLoops, i: lift.ifs })}`);
    // readability: the lift must contain real control flow, not a pc-runner
    const liftSection = r.code.slice(r.code.indexOf('DEVIRTUALIZED SOURCE'));
    assert.ok(liftSection.includes('while true do'), 'no while-loop recovered');
    assert.ok(liftSection.includes('for '), 'no for-loop recovered');
    assert.ok(!liftSection.includes('__pc'), 'pc-runner artifacts leaked into the lift');
    assert.ok(!liftSection.includes('region reached only via other paths'), 'old dup-walk artifacts leaked');
    assert.ok(!/\[dup\]/.test(liftSection), 'old [dup] artifacts leaked');
    assert.ok(!/nil % nil/.test(liftSection), 'missing-constant junk leaked');
    assert.ok(!/-- \[op \d+ unlifted\]/.test(liftSection), 'unlifted opcodes remain');
  });

  await check('full pipeline delivers readable output (not the bare VM stub)', async () => {
    const buf = fs.readFileSync(SAMPLE);
    const result = await deobfuscate({ buffer: buf, filename: 'tokrascript-6961824067.luau' });
    assert.ok(result.ok, 'pipeline failed');
    assert.ok(result.code.length > 3000, `output too small: ${result.code.length}`);
    // the OLD failure mode: output was exactly the stub + banner and nothing else
    assert.ok(!result.code.trim().startsWith('return setfenv'), 'bare stub leaked through');
    assert.ok(result.code.includes('Luraph v14 devirtualization'), 'state-devirt stage did not run');
    assert.ok(result.stages.some((s) => String(s.name).includes('state-devirt:hit')), 'state-devirt:hit stage missing');
  }, 200_000);

  // Generalized v14 builds: each build randomizes proto slot layout and/or
  // opcode numbering. The runtime-state capture (state graph + decoded payload
  // + loadstring chunk + constant pool) works across builds, but the recovered
  // Tokra ISA only applies to matching builds — lift must be gated honestly.
  const gapFixtures = [
    { name: 'luraph1', version: 'v14.4.2', payload: 29_648, stub: 2924, strings: 161, numbers: 52, ints: 20, protos: 25, instructions: 1716, rejected: /proto layout mismatch/ },
    { name: 'luraph4', version: 'v14.4.2', payload: 409_316, stub: 2922, strings: 150, numbers: 52, ints: 17, protos: 25, instructions: 1685, rejected: /11-slot proto layout/ },
    { name: 'luraph5', version: 'v14.5.1', payload: 26_180, stub: 2476, strings: 179, numbers: 56, ints: 39, protos: 69, instructions: 2860, rejected: /outside the recovered ISA/ },
    { name: 'luraph6', version: 'v14.4.2', payload: 230_560, stub: 2922, strings: 159, numbers: 53, ints: 20, protos: 25, instructions: 1747, rejected: /11-slot proto layout/ },
  ];

  for (const fx of gapFixtures) {
    await check(`generalized ${fx.name}: state + payload + stub + pool captured, lift honestly gated`, async () => {
      const srcPath = path.join(root, 'test', 'fixtures', 'thirdparty', `${fx.name}-obf.lua`);
      const srcText = fs.readFileSync(srcPath, 'latin1');
      const r = await runLuraph14Devirt(srcText, { timeoutMs: 60_000, version: fx.version });
      assert.ok(r, 'devirt returned null');
      assert.equal(r.verification.status, 'verified', `verification: ${JSON.stringify(r.verification)}`);
      assert.equal(r.meta.payloadBytes, fx.payload, 'payload size mismatch');
      assert.equal(r.meta.stubBytes, fx.stub, 'stub size mismatch');
      assert.deepEqual(
        { strings: r.meta.constants?.strings, numbers: r.meta.constants?.numbers, ints: r.meta.constants?.ints },
        { strings: fx.strings, numbers: fx.numbers, ints: fx.ints },
        'constant pool mismatch',
      );
      assert.equal(r.meta.protos, fx.protos, 'proto count mismatch');
      assert.equal(r.meta.instructions, fx.instructions, 'instruction count mismatch');
      assert.equal(r.meta.lift, null, 'randomized-ISA build must not produce a lift');
      assert.match(String(r.meta.liftRejected || ''), fx.rejected, 'wrong lift-rejection reason');
      assert.ok(r.code.includes('instruction-level lift: not emitted'), 'honest lift-unavailable section missing');
      assert.ok(!r.code.includes('DEVIRTUALIZED SOURCE'), 'overclaims devirtualized source without a verified lift');
      assert.ok(r.code.includes('recovered source'), 'captured loadstring chunk not embedded');
    });
  }

  await check('generalized luraph2 (v14.5.1 flat): state + payload captured, pool/lift reported unavailable', async () => {
    const srcPath = path.join(root, 'test', 'fixtures', 'thirdparty', 'luraph2-obf.lua');
    const r = await runLuraph14Devirt(fs.readFileSync(srcPath, 'latin1'), { timeoutMs: 60_000, version: 'v14.5.1' });
    assert.ok(r, 'devirt returned null');
    assert.equal(r.verification.status, 'verified');
    assert.equal(r.meta.payloadBytes, 11_132);
    assert.equal(r.meta.stubBytes, 0);
    assert.equal(r.meta.constants, null, 'unrecognized constant grammar must not be reported as an empty pool');
    assert.match(String(r.meta.constantsRejected || ''), /header\/tag grammar/);
    assert.equal(r.meta.lift, null);
    assert.match(String(r.meta.liftRejected || ''), /no proto-like tables/);
    assert.ok(r.code.includes('Constant pool: not decoded'), 'missing honest constant-pool-unavailable note');
    assert.ok(r.code.includes('STATE_STRINGS'), 'state-graph strings not surfaced');
    assert.ok(r.meta.stateStrings >= 100, `state strings too few: ${r.meta.stateStrings}`);
    assert.ok(r.code.includes('https://discord.gg/Uwwbd2T3cf'), 'user URL missing from state strings');
    assert.ok(r.code.includes('BENJO PANEL'), 'user label missing from state strings');
    assert.ok(r.code.includes('instruction-level lift: not emitted'));
    assert.ok(!r.code.includes('DEVIRTUALIZED SOURCE'));
  });

  for (const name of ['luraph1', 'luraph4', 'luraph5', 'luraph6', 'luraph2']) {
    await check(`full pipeline ${name}: state-devirt hit, verified output, honest partial note`, async () => {
      const p = path.join(root, 'test', 'fixtures', 'thirdparty', `${name}-obf.lua`);
      const result = await deobfuscate({ buffer: fs.readFileSync(p), filename: path.basename(p) });
      assert.ok(result.ok, 'pipeline failed');
      assert.equal(result.verification && result.verification.status, 'verified', `verification: ${JSON.stringify(result.verification)}`);
      assert.ok(result.stages.some((s) => String(s.name).includes('state-devirt:hit')), 'state-devirt:hit stage missing');
      assert.ok(result.code.includes('instruction-level lift: not emitted'), 'lift-unavailable section missing');
      assert.ok(!result.code.includes('DEVIRTUALIZED SOURCE'), 'overclaim in output');
      assert.match(String(result.partialNote || ''), /Instruction-level lift not emitted:/, 'partialNote missing lift-unavailable reason');
      assert.ok(!/lifted register-level program|fully deserialized program/.test(String(result.partialNote || '')), 'overclaim in partialNote');
    });
  }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
