/**
 * Engine 0.1.0 compatibility adapter tests.
 *
 * Uses the repo-built debug/release binary when present; skips when no build
 * exists so `npm test` does not require a Rust toolchain.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const candidates = [
  path.join(here, '..', 'engine', 'target', 'debug', 'bypassx-deobf.exe'),
  path.join(here, '..', 'engine', 'target', 'release', 'bypassx-deobf.exe'),
  path.join(here, '..', 'engine', 'target', 'x86_64-unknown-linux-gnu', 'release', 'bypassx-deobf'),
  path.join(here, '..', 'engine', 'target', 'debug', 'bypassx-deobf'),
  path.join(here, '..', 'engine', 'target', 'release', 'bypassx-deobf'),
];
const explicitBin = process.env.ENGINE_PATH;
const bin = explicitBin
  ? path.resolve(explicitBin)
  : candidates.find((p) => fs.existsSync(p));
if (!bin) {
  console.log('engine 0.1.0 adapter: skipped (no built bypassx-deobf binary)');
  process.exit(0);
}

process.env.ENGINE_PATH = path.resolve(bin);
const engine = await import('../src/engine.js');

const obfuscated = 'local x = "a\\x62\\x63"\nlocal y = string.char(104,105)\nreturn x .. y\n';
const plain = 'local x = 1\nreturn x\n';

async function withInputs(fn) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'legacy-adapter-'));
  try {
    const obfuscatedPath = path.join(dir, 'obfuscated.lua');
    const plainPath = path.join(dir, 'plain.lua');
    await fsp.writeFile(obfuscatedPath, obfuscated);
    await fsp.writeFile(plainPath, plain);
    return await fn({ obfuscatedPath, plainPath, dir });
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
}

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

console.log('engine 0.1.0 adapter:');

await okAsync('probe detects the 0.1.0 legacy CLI', async () => {
  const p = await engine.probe();
  assert(p.available, 'engine not available');
  assert(p.version && /0\.1\./.test(p.version), `unexpected version: ${p.version}`);
});

await okAsync('luaPeel translates to deobfuscate and returns recovered code', async () => {
  await withInputs(async ({ obfuscatedPath }) => {
    const r = await engine.luaPeel(obfuscatedPath, 'luraph');
    assert(r.ok, r.stderr || 'luaPeel failed');
    assert(r.files.length > 0, 'no files returned');
    const buf = await engine.readCodeFile(r.files[0]);
    const text = buf.toString('utf8');
    assert(text.includes('abc'), `missing folded literal: ${text.slice(0, 200)}`);
    assert(text.includes('hi'), `missing string.char fold: ${text.slice(0, 200)}`);
  });
});

await okAsync('luaPeel rejects an unchanged plain file as an echo', async () => {
  await withInputs(async ({ plainPath }) => {
    const r = await engine.luaPeel(plainPath, 'luraph');
    assert(!r.ok, 'plain input should not be reported as a peel');
    assert(/identical to input/i.test(r.stderr), `unexpected stderr: ${r.stderr}`);
  });
});

await okAsync('autoRun translates to deobfuscate and returns recovered code', async () => {
  await withInputs(async ({ obfuscatedPath }) => {
    const r = await engine.autoRun(obfuscatedPath, { maxDepth: 2 });
    assert(r.ok, r.stderr || 'autoRun failed');
    assert(r.files.some((f) => f.name === 'recovered.lua'), 'missing recovered.lua');
    const buf = await engine.readCodeFile(r.files.find((f) => f.name === 'recovered.lua'));
    assert(buf.toString('utf8').includes('abc'), 'folded literal missing from auto output');
  });
});

await okAsync('autoRun rejects an unchanged plain file as an echo', async () => {
  await withInputs(async ({ plainPath }) => {
    const r = await engine.autoRun(plainPath, { maxDepth: 2 });
    assert(!r.ok, 'plain input should not be reported as an auto peel');
    assert(/identical to input/i.test(r.stderr), `unexpected stderr: ${r.stderr}`);
  });
});

await okAsync('pyarmor/py are explicitly unsupported on the legacy adapter', async () => {
  const a = await engine.pyarmorUnpack('/tmp/does-not-matter.pyc');
  assert(!a.ok, 'pyarmorUnpack should fail on legacy engine');
  assert(/does not implement pyarmor unpack/i.test(a.stderr), a.stderr);
  const b = await engine.pyDecompile('/tmp/does-not-matter.pyc');
  assert(!b.ok, 'pyDecompile should fail on legacy engine');
  assert(/does not implement py decompile/i.test(b.stderr), b.stderr);
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);