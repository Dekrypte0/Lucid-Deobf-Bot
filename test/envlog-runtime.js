/**
 * envlog-runtime suite (v2.41.0) — the MEGA archive's Environment Logger
 * runtime, ported to src/envlog/ (ESM + hardened spawn), verified end to end
 * on the archive's own behavior fixtures (test/fixtures/gemini-behavior-1000,
 * 1,000 Roblox/Luau semantic tests in 10 categories).
 *
 * Contract:
 *   · both runtime profiles bundle non-empty with the archive's module wiring;
 *   · the capability probe accepts bin/luau-envlog (host bridge: setfenv)
 *     and refuses a stock-only environment with an honest unavailable result;
 *   · parseStream reassembles chunked trace-capture / payload-source
 *     transports byte-exactly, flags malformed frames instead of crashing;
 *   · real fixtures run through the legacy runtime: ok=true, status
 *     'finished', the fixture's own verdict output ("ud"), zero error /
 *     missing / rejected records, and a statistics record with operation
 *     counters (the runtime actually observed the API traffic).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildHarness, parseStream, summarize, runEnvLogger, findLuauEnvlog,
  MARK_BEGIN, MARK_END,
} from '../src/envlog/index.mjs';
import { buildRuntime } from '../src/envlog/bundle.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(here, 'fixtures', 'gemini-behavior-1000');

test('bundle: both profiles build with the archive module wiring', () => {
  for (const profile of ['legacy', 'premium']) {
    const rt = buildRuntime(profile);
    assert.ok(rt.length > 50_000, `${profile} runtime bundle is substantial (${rt.length} bytes)`);
    assert.ok(rt.startsWith('local __MODULES = {}'), 'bundle declares the module table');
    assert.ok(rt.includes('__MODULES["envlog.luau"]'), `${profile} registers envlog.luau last-in-chain`);
    assert.ok(rt.includes('__MODULES["trace.luau"]'), `${profile} registers trace.luau`);
    assert.ok(rt.includes('__mod_datatypes_luau'), `${profile} wraps modules in named functions`);
    assert.ok(!rt.includes(MARK_BEGIN) && !rt.includes(MARK_END), 'bundle carries no transport markers');
  }
  const legacy = buildRuntime('legacy');
  assert.ok(legacy.includes('__MODULES["datetime.luau"], __MODULES["random.luau"]'),
    'legacy datatypes receives its two dependency modules');
  const premium = buildRuntime('premium');
  assert.ok(premium.includes('__MODULES["brick-colors.luau"]'),
    'premium datatypes receives three dependency modules');
  assert.ok(premium.includes('__MODULES["executor-codecs.luau"]'),
    'premium bundle includes the executor codec layer');
});

test('harness: config + module wiring + driver tail + source embedding', () => {
  const harness = buildHarness('print("hi")', { runtimeProfile: 'legacy' });
  assert.ok(harness.includes('local __CONFIG'), 'config table present');
  assert.ok(harness.includes('Trace.flush = __envlog_flush'), 'flush native is bound');
  assert.ok(harness.includes('Trace.configure(__CONFIG.maxRecords)'), 'record budget wired');
  assert.ok(harness.includes('makeEnvLogger(Types, Path2D, Instances, World, Trace, __CONFIG'),
    'legacy runtime constructor wiring is byte-compatible');
  assert.ok(harness.includes('pcall(function() EnvLogger.run('), 'guest runs under pcall');
  assert.ok(harness.includes(`local __SOURCE = [`), 'guest source embedded as long string');
  assert.ok(harness.endsWith(`.. "${MARK_END}")\n`), 'harness ends with the END marker print');
  assert.ok(harness.includes('setfenv = __envlog_setfenv_binding or setfenv'),
    'setfenv bound from the host bridge (nil-safe on stock luau)');
});

test('capability: bin/luau-envlog present and host-bridge-capable', () => {
  const found = findLuauEnvlog();
  assert.ok(found, 'an envlog-capable binary exists (bin/luau-envlog via scripts/build-native.mjs)');
  assert.equal(found.kind, 'envlog');
  assert.ok(fs.existsSync(found.path));
});

test('capability: honest refusal on a probe-failing pinned binary', async () => {
  const r = await runEnvLogger('print("x")', { binaryPath: '/bin/false', timeoutMs: 5_000 });
  assert.equal(r.ok, false, 'refused');
  assert.equal(r.status, 'unavailable', 'status is unavailable, not a crash');
  assert.match(r.error, /capability probe/, 'the error names the probe');
  assert.deepEqual(r.records, [], 'no records on refusal');
  assert.equal(r.route, 'envlog');
});

test('parseStream: chunked trace-capture reassembly is byte-exact', () => {
  const payload = JSON.stringify({ kind: 'note', text: 'A'.repeat(100_000) });
  const bytes = Buffer.from(payload, 'utf8');
  const chunks = Math.ceil(bytes.length / 8192);
  const lines = [`\x1e${JSON.stringify({ kind: 'statistics', operations: { reads: 1 } })}`];
  lines.push(`\x1e${JSON.stringify({ kind: 'trace-capture', id: 7, bytes: bytes.length, chunks })}`);
  for (let i = 1; i <= chunks; i++) {
    const slice = bytes.subarray((i - 1) * 8192, Math.min(i * 8192, bytes.length));
    lines.push(`\x1e${JSON.stringify({ kind: 'trace-fragment', id: 7, index: i, hex: slice.toString('hex') })}`);
  }
  const records = parseStream(lines.join('\n') + '\n');
  assert.equal(records.length, 2, 'placeholder replaced by the reassembled record');
  assert.equal(records[0].kind, 'statistics', 'the plain record keeps its position');
  assert.equal(records[1].kind, 'note', 'the chunked event lands at its capture position');
  assert.equal(records[1].text, 'A'.repeat(100_000));
});

test('parseStream: malformed frames are flagged, not fatal', () => {
  const lines = [
    `\x1e${JSON.stringify({ kind: 'note', text: 'ok' })}`,
    '\x1e{not json',
    `\x1e${JSON.stringify({ kind: 'trace-capture', id: 3, bytes: 8192, chunks: 1 })}`,
    `\x1e${JSON.stringify({ kind: 'trace-fragment', id: 3, index: 1, hex: '00' })}`, // wrong size → invalid
  ];
  const records = parseStream(lines.join('\n') + '\n');
  assert.ok(records.some((r) => r.kind === 'note'), 'valid records survive');
  const limit = records.find((r) => r.kind === 'limit' && r.resource === 'trace-transport');
  assert.ok(limit, 'incomplete event becomes an honest limit record');
});

test('parseStream: payload-source chunks rebuild the captured source', () => {
  const src = 'print("nested")';
  const bytes = Buffer.from(src, 'latin1');
  const chunks = Math.ceil(bytes.length / 8192);
  const lines = [
    `\x1e${JSON.stringify({ kind: 'payload', id: 9, sourceCapture: { id: 1, bytes: bytes.length, chunks } })}`,
    `\x1e${JSON.stringify({ kind: 'payload-source', id: 1, index: 1, hex: bytes.toString('hex') })}`,
  ];
  const records = parseStream(lines.join('\n') + '\n');
  const payload = records.find((r) => r.kind === 'payload');
  assert.ok(payload, 'payload survives');
  assert.equal(payload.sourceCapture.complete, true, 'source capture marked complete');
  assert.equal(payload.source, src, 'captured source round-trips byte-exact');
});

function pickFixtures(categories, perCategory, maxBytes = 900) {
  const picked = [];
  for (const cat of categories) {
    const dir = path.join(FIXTURES, cat);
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.lua')).sort();
    let taken = 0;
    for (const f of files) {
      if (taken >= perCategory) break;
      const text = fs.readFileSync(path.join(dir, f), 'utf8');
      if (text.length > maxBytes) continue;
      picked.push({ name: `${cat}/${f}`, text });
      taken++;
    }
  }
  return picked;
}

const VERDICT_KINDS = ['error', 'missing', 'rejected'];

test('e2e: legacy runtime runs real archive fixtures to their verdict', { timeout: 240_000 }, async () => {
  const found = findLuauEnvlog();
  if (!found) assert.fail('envlog binary missing — run node scripts/build-native.mjs first');
  const fixtures = pickFixtures(
    ['01_datatypes', '02_math_string_table', '03_instances_core', '10_mixed'], 2);
  assert.ok(fixtures.length >= 6, `picked enough small fixtures (${fixtures.length})`);
  for (const { name, text } of fixtures) {
    const r = await runEnvLogger(text, { timeoutMs: 20_000, maxRecords: 4000 });
    const outputs = r.records.filter((x) => x.kind === 'output').map((x) => x.message ?? x.text);
    const bad = r.records.filter((x) => VERDICT_KINDS.includes(x.kind));
    assert.equal(r.ok, true, `${name}: runtime reports ok (status=${r.status} err=${r.error || '-'})`);
    assert.equal(r.status, 'finished', `${name}: finished (limits=${r.simulationLimits?.length || 0})`);
    assert.ok(outputs.includes('ud'), `${name}: fixture verdict "ud" observed (outputs=${JSON.stringify(outputs.slice(0, 3))})`);
    assert.equal(bad.length, 0, `${name}: zero error/missing/rejected records (${bad[0] ? bad[0].message || bad[0].kind : ''})`);
    assert.ok(r.statistics && Object.keys(r.statistics).length > 0, `${name}: statistics counters present`);
    assert.equal(r.runtimeProfile, 'legacy');
  }
});

test('e2e: guest runtime error surfaces as a record, driver stays honest', { timeout: 60_000 }, async () => {
  const found = findLuauEnvlog();
  if (!found) assert.fail('envlog binary missing — run node scripts/build-native.mjs first');
  const src = 'print("before") local t = {} t.nope.crash() print("after")';
  const r = await runEnvLogger(src, { timeoutMs: 15_000 });
  const outputs = r.records.filter((x) => x.kind === 'output').map((x) => x.message ?? x.text);
  assert.ok(outputs.includes('before'), 'output before the crash is captured');
  assert.ok(r.records.some((x) => x.kind === 'error'), 'the runtime error is recorded');
  assert.ok(!String(r.records.find((x) => x.kind === 'output')?.message || '').includes('after'),
    'execution stopped at the error');
  assert.ok(summarize(r.records).length > 0, 'summary is computable');
});

test('e2e: executor namespace + print fidelity + instance creation', { timeout: 60_000 }, async () => {
  const found = findLuauEnvlog();
  if (!found) assert.fail('envlog binary missing — run node scripts/build-native.mjs first');
  const src = [
    'local part = Instance.new("Part")',
    'part.Name = "EnvlogProbe"',
    'part.Size = Vector3.new(4, 4, 4)',
    'part.Parent = workspace',
    'print("made " .. part.Name)',
  ].join('\n');
  const r = await runEnvLogger(src, { timeoutMs: 15_000, globalNamespace: 'executor' });
  const outputs = r.records.filter((x) => x.kind === 'output').map((x) => x.message ?? x.text);
  assert.equal(r.ok, true, `runtime ok (status=${r.status} err=${r.error || '-'})`);
  assert.ok(outputs.includes('made EnvlogProbe'), `instance lifecycle observed (${JSON.stringify(outputs.slice(0, 3))})`);
  const writes = r.records.filter((x) => x.kind === 'setprop');
  assert.ok(writes.length >= 2, `property writes are traced (${writes.length})`);
  const replay = r.records.filter((x) => x.kind === 'replay');
  assert.ok(replay.length >= 3, `reconstructed activity lines are traced (${replay.length})`);
  assert.ok(replay.some((x) => String(x.line || '').includes('Instance.new("Part")')),
    'the constructor call appears in the replay');
});
