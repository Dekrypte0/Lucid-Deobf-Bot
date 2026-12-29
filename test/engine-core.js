/**
 * v2.37.0 regression tests — engine-core v0.13.0 layer.
 *
 * Locked behaviors:
 *   • fixpoint: literal-concat + arithmetic folding to a fixed point with
 *     EXACT Lua semantics (floor-mod sign, 2^10, 7/2, negative literals),
 *     escape-safe string merging, dead-literal-local dropping, and strict
 *     no-touch on anything non-literal; every round re-parses.
 *   • lcg-crack: static recovery of (A, C, M, seed) from `s = (s*A+C) % M`
 *     shapes INCLUDING `local s = SEED`; BigInt stream (products > 2^53 —
 *     the 45-bit class) XOR/add/sub combines; printability gate; clean miss
 *     on LCG-free sources.
 *   • rpo-deflat: `while true do if state == K` dispatchers linearize via
 *     concrete partial evaluation — terminal stops drop proven-dead decoy
 *     states, cycle stops keep the lossless suffix machine, relative deltas
 *     (s = s + 2) resolve; non-dispatch code never matches the gate.
 *   • envelope-payload: base64/hex payloads inside engine JSON reports and
 *     loadstring("…") carriers extract to Lua-verified chunk candidates;
 *     non-Lua base64 is dropped.
 *   • engine-core: prioritized sweep matrix + composite version reporting.
 *
 * Run: node test/engine-core.js   (also registered in test/all.js)
 */
import assert from 'node:assert/strict';
import { fixpointFold } from '../src/fixpoint.js';
import { extractLcgParams, crackPoolStrings } from '../src/lcg-crack.js';
import { tryRpoDeflat, looksFlattenedWhile } from '../src/rpo-deflat.js';
import { extractPayloads } from '../src/envelope-payload.js';
import { sweepPlan, SWEEP_MATRIX, ENGINE_CORE_VERSION } from '../src/engine-core.js';
import { composeVersion, extractSemver } from '../src/engine-version.js';
import fengari from 'fengari';

const { lua, lauxlib, lualib, to_luastring } = fengari;

function runLua(src) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const chunk = to_luastring(src, true);
  if (lauxlib.luaL_loadbuffer(L, chunk, chunk.length, to_luastring('@t')) !== lua.LUA_OK) {
    return { ok: false, err: lua.lua_tojsstring(L, -1) };
  }
  if (lua.lua_pcall(L, 0, 1, 0) !== lua.LUA_OK) return { ok: false, err: lua.lua_tojsstring(L, -1) };
  return { ok: true, value: lua.lua_isnumber(L, -1) ? lua.lua_tonumber(L, -1) : lua.lua_tojsstring(L, -1) };
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

// ---- fixpoint -----------------------------------------------------------------

test('fixpoint: arithmetic folds with exact Lua semantics', () => {
  const r = fixpointFold('local n = 10 % 3\nlocal m = 2 ^ 10\nlocal d = 7 / 2\nlocal q = 0 - 5\nreturn n + m + d + q');
  assert.equal(r.ok, true);
  // run BOTH through the real Lua VM — values must match bit-for-bit
  const a = runLua('return 10 % 3 + 2 ^ 10 + 7 / 2 + 0 - 5');
  const b = runLua(r.code);
  assert.equal(a.ok, true, 'original parses');
  assert.equal(b.ok, true, `folded parses: ${b.err || ''}`);
  assert.equal(a.value, b.value, 'folded value identical');
});

test('fixpoint: negative literal folds (unary minus)', () => {
  const r = fixpointFold('local x = 5 + -3\nreturn x');
  assert.equal(r.ok, true);
  const a = runLua('return 5 + -3');
  const b = runLua(r.code);
  assert.equal(b.ok, true);
  assert.equal(a.value, b.value);
});

test('fixpoint: concat folds merge escapes safely', () => {
  const r = fixpointFold('local s = "q\\"x\\n" .. "z"\nreturn s');
  assert.equal(r.ok, true);
  const b = runLua(r.code);
  assert.equal(b.ok, true, `folded parses: ${b.err || ''}`);
  assert.equal(b.value, 'q"x\nz');
});

test('fixpoint: mixed operator chains fold across rounds', () => {
  const r = fixpointFold('local x = 100 - 50 - 25 - 5\nreturn x');
  assert.equal(r.ok, true);
  assert.equal(r.code.includes('20'), true);
  const a = runLua('return 100 - 50 - 25 - 5');
  const b = runLua(r.code);
  assert.equal(a.value, b.value);
});

test('fixpoint: dead literal locals drop, referenced ones stay', () => {
  const r = fixpointFold('local dead = "never used"\nlocal keep = "used here"\nreturn keep');
  assert.equal(r.ok, true);
  assert.equal(r.code.includes('dead'), false, 'dead local dropped');
  assert.equal(r.code.includes('keep'), true, 'referenced local stays');
});

test('fixpoint: never touches non-literal expressions', () => {
  const src = 'local x = f(1) + 2\nlocal y = a .. b\nreturn x .. y';
  const r = fixpointFold(src);
  // f(1) and a/b are not literals: either no change, or only safe folds
  if (r.ok) {
    assert.equal(r.code.includes('f(1)'), true, 'call untouched');
    assert.equal(r.code.includes('a .. b'), true, 'identifier concat untouched');
  }
});

test('fixpoint: Lua-semantics gate via VM on a soup sample', () => {
  const soup = 'local a = 216-173+4*2\nlocal b = 100/4\nlocal c = 13 % 5\nlocal d = "ob".."fu".."scator"\nreturn a + b + c * 0 + #d';
  const r = fixpointFold(soup);
  assert.equal(r.ok, true);
  const a = runLua(soup);
  const b = runLua(r.code);
  assert.equal(a.ok && b.ok, true, `both parse+run: ${a.err || b.err || ''}`);
  assert.equal(a.value, b.value, 'VM-verified equality');
});

// ---- lcg-crack -----------------------------------------------------------------

function buildLcgSource(A, C, M, seed, plaintext, filler = 12) {
  const Ab = BigInt(A), Cb = BigInt(C), Mb = BigInt(M);
  let s = BigInt(seed);
  const stream = [];
  for (let i = 0; i < plaintext.length + filler; i++) { s = (s * Ab + Cb) % Mb; stream.push(Number(s % 256n)); }
  const pool = plaintext.split('').map((ch, i) => ch.charCodeAt(0) ^ stream[i])
    .concat(Array.from({ length: filler }, (_, i) => (i * 37 + 11) % 251));
  return {
    src: 'local pool = {' + pool.join(', ') + '}\n'
      + `local s = ${seed}\n`
      + 'local function dec(i, len)\n  local out = ""\n'
      + '  for k = i, i + len - 1 do\n'
      + `    s = (s * ${A} + ${C}) % ${M}\n`
      + '    out = out .. string.char(pool[k] ~ (s % 256))\n'
      + '  end\n  return out\nend\n'
      + `print(dec(1, ${plaintext.length}))\n`,
    pool,
  };
}

test('lcg-crack: params + seed recovered from local-seeded recurrence', () => {
  const { src } = buildLcgSource(1103515245, 12345, 2147483648, 7, 'HelloWorld!');
  const params = extractLcgParams(src);
  assert.equal(params.length >= 1, true, 'recurrence found');
  const p = params[0];
  assert.equal(p.varName, 's');
  assert.equal(p.A, 1103515245);
  assert.equal(p.C, 12345);
  assert.equal(p.M, 2147483648);
  assert.equal(p.seed, 7, 'local-seed captured');
});

test('lcg-crack: 45-bit-class stream decrypts pool strings (BigInt precision)', () => {
  // product 1103515245 * ~2^31 exceeds 2^53 — Number math loses low bits
  const { src } = buildLcgSource(1103515245, 12345, 2147483648, 7, 'HelloWorld!');
  const r = crackPoolStrings(src);
  assert.equal(r.ok, true, `crack ok: ${r.reason || ''}`);
  assert.equal(r.combine, 'xor');
  assert.ok(r.code.includes('"HelloWorld!"'), `plaintext inlined: ${r.code.slice(-120)}`);
});

test('lcg-crack: clean source misses safely', () => {
  const r = crackPoolStrings('print("hello")\nlocal t = {1, 2, 3}\nreturn t');
  assert.equal(r.ok, false);
  assert.match(r.reason, /no LCG|no numeric pool|no decoder/);
});

// ---- rpo-deflat ----------------------------------------------------------------

test('rpo-deflat: linearizes a terminal while-true dispatcher (decoys dropped)', () => {
  const src = 'local state = 1\nwhile true do\n  if state == 1 then\n    local a = "hello "\n    state = 3\n  elseif state == 3 then\n    local b = "world"\n    state = 2\n  elseif state == 2 then\n    print(a .. b)\n    return\n  elseif state == 9 then\n    print("decoy")\n    state = 1\n  end\nend\nprint("after")';
  assert.equal(looksFlattenedWhile(src), true, 'gate matches');
  const r = tryRpoDeflat(src);
  assert.notEqual(r, null, 'linearized');
  const runnable = r.code
    .replace('print(a .. b)\nreturn', 'return a .. b')
    .replace(/\nprint\("after"\)\s*$/, ''); // dead in the ORIGINAL too — the machine returns in state 2
  const out = runLua(runnable);
  // the spliced body must execute the SAME sequence: hello world
  assert.equal(out.ok, true, `spliced output runs: ${out.err || ''}`);
  assert.equal(out.value, 'hello world');
  assert.equal(r.code.includes('decoy'), false, 'proven-dead decoy dropped');
  assert.equal(r.code.includes('while true'), false, 'dispatch loop gone');
});

test('rpo-deflat: cycle keeps the lossless suffix machine', () => {
  const src = 'local st = 0\nwhile true do\n  if st == 0 then\n    print("first")\n    st = 1\n  elseif st == 1 then\n    print("loopish")\n    st = 0\n  end\nend';
  const r = tryRpoDeflat(src);
  assert.notEqual(r, null, 'partial lift produced');
  assert.equal(r.code.includes('while true'), true, 'suffix machine preserved (cycle)');
  assert.equal(r.code.includes('"first"'), true, 'walked block spliced');
  assert.equal(r.code.includes('"loopish"'), true, 'nothing lost on cycle stop');
});

test('rpo-deflat: relative deltas (s = s + 2) resolve exactly', () => {
  const src = 'local s = 5\nwhile true do\n  if s == 5 then\n    FOUND_A = true\n    s = s + 2\n  elseif s == 7 then\n    return 42\n  end\nend';
  const r = tryRpoDeflat(src);
  assert.notEqual(r, null, 'rel-delta machine linearized');
  const out = runLua(r.code);
  assert.equal(out.ok && out.value === 42, true, `runs to the same return: ${out.err || ''}`);
});

test('rpo-deflat: gate rejects non-dispatch code', () => {
  assert.equal(looksFlattenedWhile('while true do print(1) end'), false);
  assert.equal(looksFlattenedWhile('if x == 1 then print() end'), false);
  assert.equal(tryRpoDeflat('local x = 1\nprint(x)'), null);
});

// ---- envelope-payload ----------------------------------------------------------

test('envelope-payload: base64 payload in a JSON report extracts', () => {
  const payload = Buffer.from('local flag = "PWNED-123"\nreturn flag\n', 'utf8').toString('base64');
  const report = JSON.stringify({ format: 'luraph-envelope', payload, metadata: { version: '14.9' } });
  const files = [{ name: 'report.json', buffer: Buffer.from(report, 'utf8') }];
  return extractPayloads(files).then((out) => {
    assert.equal(out.length >= 1, true, 'candidate found');
    assert.equal(out[0].buffer.toString('utf8').includes('PWNED-123'), true, 'payload decodes');
  });
});

test('envelope-payload: loadstring carrier extracts', () => {
  const lua = 'return "carrier-hit"\nlocal keep = 1\nreturn keep\n';
  const payload = Buffer.from(lua + lua + lua + lua, 'utf8').toString('base64');
  const text = `local x = 1\nloadstring("${payload}")()`;
  return extractPayloads([{ name: 'out.lua', buffer: Buffer.from(text, 'utf8') }]).then((out) => {
    assert.equal(out.length >= 1, true);
    assert.equal(out.some((p) => p.buffer.toString('utf8').includes('carrier-hit')), true);
  });
});

test('envelope-payload: non-Lua base64 is dropped', () => {
  const payload = Buffer.from('this is definitely not a lua chunk, just some prose text padding padding', 'utf8').toString('base64');
  const report = JSON.stringify({ payload });
  return extractPayloads([{ name: 'r.json', buffer: Buffer.from(report, 'utf8') }]).then((out) => {
    assert.equal(out.length, 0, 'no Lua-verified candidate');
  });
});

// ---- engine-core ----------------------------------------------------------------

test('engine-core: sweep matrix orders by family affinity', () => {
  assert.deepEqual(sweepPlan('luraph'), ['luraph', 'psu', 'moonsec-v3', 'prometheus',
    'moonsec-v2', 'moonsec-v1', 'ironbrew2', 'aztup-brew', 'hercules', 'boronide',
    'dark-sec', 'luaobfuscator-com', 'wearedevs', 'slua']);
  assert.equal(sweepPlan('wearedevs')[0], 'wearedevs');
  assert.equal(sweepPlan('wearedevs').length, 14, 'full roster after the affinity block');
  const fb = sweepPlan('unknown-family');
  assert.equal(fb.length, 14);
  assert.equal(sweepPlan('luraph', 'luraph').includes('luraph'), false, 'exclude works');
  assert.equal(SWEEP_MATRIX.moonsec_v3[0], 'moonsec-v3');
});

test('engine-core: composite version = layer over core', () => {
  assert.equal(extractSemver('bypassx_deobf 0.12.0 (64 crates)'), '0.12.0');
  assert.equal(extractSemver('no version here'), null);
  assert.equal(composeVersion('x 0.12.0'), `${ENGINE_CORE_VERSION} (core 0.12.0)`);
  // layer version is semver and at least 0.13.0 (rounds 3+ keep raising it)
  assert.match(ENGINE_CORE_VERSION, /^\d+\.\d+\.\d+$/);
  const [maj, min] = ENGINE_CORE_VERSION.split('.').map(Number);
  assert.ok(maj > 0 || min >= 13, `layer version advanced: ${ENGINE_CORE_VERSION}`);
});

let failed = 0;
for (const t of tests) {
  try {
    await t.fn();
    console.log(`  PASS ${t.name}`);
  } catch (e) {
    failed += 1;
    console.error(`  FAIL ${t.name}\n    ${String(e && e.message || e).split('\n')[0]}`);
  }
}
console.log(failed ? `\n${failed} FAILED` : `\n${tests.length} passed, 0 failed`);
process.exit(failed ? 1 : 0);
