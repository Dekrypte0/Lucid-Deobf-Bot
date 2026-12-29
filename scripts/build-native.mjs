/**
 * build-native.mjs (v2.41.0) — provisions every gitignored native artifact
 * on a fresh clone / deploy. Wired as the npm `postinstall` script so Render
 * and the VPS re-provision on every deploy; idempotent (present + verified →
 * skipped), `--force` rebuilds everything.
 *
 * Artifacts (all in .gitignore):
 *   1. bin/luau + bin/luau-ast (+ mirrored vendor/luraph-lord/bin/)
 *      Luau 0.739 + vector-metatable patch + narrow stack patches — drives
 *      the lord engine (Luraph 14.x–15.2) and our own VM stages.
 *      Built by vendor/luraph-lord/build_luau.py (needs python3 + git + cmake/g++).
 *   2. bin/luau-envlog — Luau 0.739 + vector patch + the archive's envlog
 *      host bridge natives (__envlog_setfenv/flush/...), no stack patches.
 *      Drives src/envlog (the MEGA Environment Logger runtime).
 *      Built by scripts/envlog-host/build_luau.py.
 *   3. vendor/runtimes/{lua5.3,lua5.4}/lua+luac, luajit/luajit — built from
 *      upstream source (lua.org / LuaJIT GitHub). Needed by the Lua 5.3 jail,
 *      bytecode decompilation and the dual-grammar verify gate.
 *
 * Capability probes run after each step; a step that produces an unusable
 * binary fails loudly (exit 1) instead of leaving a half-working install.
 * Set BYPASSX_SKIP_NATIVE=1 to skip provisioning entirely (CI without
 * toolchains — suites that need the binaries will fail honestly).
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const FORCE = process.argv.includes('--force');
const SKIP = process.env.BYPASSX_SKIP_NATIVE === '1';
const WINDOWS = process.platform === 'win32';
const OFFLINE = process.env.BYPASSX_DEOBF_NO_NETWORK === '1'
  || process.env.NO_NETWORK === '1'
  || process.env.LUCID_OFFLINE === '1'
  || process.env.BYPASSX_OFFLINE === '1';

let failures = 0;

function run(cmd, { cwd = ROOT, label, timeoutMs = 40 * 60_000 } = {}) {
  console.log(`[build-native] ${label}: ${cmd.join(' ')}`);
  const res = spawnSync(cmd[0], cmd.slice(1), {
    cwd, stdio: ['ignore', 'pipe', 'pipe'], timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024, encoding: 'utf8', windowsHide: true,
  });
  if (res.status !== 0) {
    const tail = String(res.stderr || res.stdout || '').trim().split('\n').slice(-6).join('\n');
    throw new Error(`${label} failed (exit ${res.status}):\n${tail}`);
  }
  return res;
}

function probeLuau(binPath) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bx-native-probe-'));
  try {
    const file = path.join(tmp, 'p.luau');
    fs.writeFileSync(file, 'print("ok")', 'utf8');
    const r = spawnSync(binPath, [file], { encoding: 'utf8', timeout: 15_000, windowsHide: true });
    return r.status === 0 && String(r.stdout).includes('ok');
  } catch { return false; } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* tmp */ }
  }
}

function present(binPath) {
  try { fs.accessSync(binPath, fs.constants.X_OK); return true; } catch { return false; }
}

function step(name, fn) {
  const t0 = Date.now();
  try {
    const status = fn();
    if (status === 'skipped') console.log(`[build-native] ${name}: already present, skipped`);
    else console.log(`[build-native] ${name}: ok (${Date.now() - t0}ms)`);
  } catch (e) {
    failures++;
    console.error(`[build-native] ${name}: FAILED\n${String(e.message || e)}`);
  }
}

// ---------------------------------------------------------------- 1. lord luau
function ensureLordLuau() {
  const lordBin = path.join(ROOT, 'vendor', 'luraph-lord', 'bin');
  const targets = [path.join(lordBin, 'luau'), path.join(lordBin, 'luau-ast'),
    path.join(ROOT, 'bin', 'luau'), path.join(ROOT, 'bin', 'luau-ast')];
  if (!FORCE && targets.every(present) && probeLuau(targets[0])) return 'skipped';
  fs.mkdirSync(lordBin, { recursive: true });
  fs.mkdirSync(path.join(ROOT, 'bin'), { recursive: true });
  run(['python3', path.join(ROOT, 'vendor', 'luraph-lord', 'build_luau.py'),
    '--narrow-cstack', '--narrow-ci', '--jobs', String(os.cpus().length)],
  { label: 'luau 0.739 (lord: vector + narrow stack)' });
  if (!present(targets[0])) throw new Error('lord build produced no bin/luau');
  if (!probeLuau(targets[0])) throw new Error('lord bin/luau failed the run probe');
  for (const name of ['luau', 'luau-ast']) {
    const src = path.join(lordBin, name);
    if (present(src)) fs.copyFileSync(src, path.join(ROOT, 'bin', name));
    fs.chmodSync(src, 0o755);
    const mirrored = path.join(ROOT, 'bin', name);
    if (present(mirrored)) fs.chmodSync(mirrored, 0o755);
  }
  return 'built';
}

// ------------------------------------------------------------- 2. envlog host
function ensureEnvlogHost() {
  const target = path.join(ROOT, 'bin', 'luau-envlog');
  if (!FORCE && present(target)) {
    // capability probe: the host bridge must expose __envlog_setfenv
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bx-envlog-probe-'));
    try {
      const file = path.join(tmp, 'p.luau');
      fs.writeFileSync(file, 'print(__envlog_setfenv ~= nil and "ok" or "no")', 'utf8');
      const r = spawnSync(target, [file], { encoding: 'utf8', timeout: 15_000, windowsHide: true });
      if (r.status === 0 && String(r.stdout).includes('ok')) return 'skipped';
    } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* tmp */ } }
    console.log('[build-native] existing luau-envlog lacks the host bridge — rebuilding');
  }
  fs.mkdirSync(path.join(ROOT, 'bin'), { recursive: true });
  run(['python3', path.join(HERE, 'envlog-host', 'build_luau.py'),
    '--host-bridge', '--vector-only', '--portable', '--jobs', String(os.cpus().length),
    '--output-dir', path.join(ROOT, 'bin')],
  { label: 'luau 0.739 (envlog host bridge)' });
  if (!present(target)) throw new Error('envlog host build produced no bin/luau-envlog');
  return 'built';
}

// -------------------------------------------------------------- 3. runtimes
function fetch(url, dest, timeoutMs = 120_000) {
  const res = spawnSync('curl', ['-sL', '--max-time', String(Math.floor(timeoutMs / 1000)),
    '-o', dest, url], { encoding: 'utf8', timeout: timeoutMs + 5_000, windowsHide: true });
  if (res.status !== 0 || !fs.existsSync(dest) || fs.statSync(dest).size < 1000) {
    throw new Error(`download failed: ${url}`);
  }
}

function buildLua(org, srcDir, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  const tar = path.join(os.tmpdir(), `${srcDir}.tar.gz`);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'bx-lua-build-'));
  fetch(`https://www.lua.org/ftp/${srcDir}.tar.gz`, tar);
  run(['tar', '-xzf', tar, '-C', work], { label: `unpack ${srcDir}` });
  const buildDir = path.join(work, srcDir);
  // `generic` target: no readline dependency, builds lua + luac everywhere
  // (5.3 has no `ansi`; `generic` exists in both 5.3 and 5.4)
  run(['make', '-j', String(os.cpus().length), 'generic'], { cwd: buildDir, label: `make ${srcDir}` });
  fs.copyFileSync(path.join(buildDir, 'src', 'lua'), path.join(destDir, 'lua'));
  fs.copyFileSync(path.join(buildDir, 'src', 'luac'), path.join(destDir, 'luac'));
  fs.chmodSync(path.join(destDir, 'lua'), 0o755);
  fs.chmodSync(path.join(destDir, 'luac'), 0o755);
  fs.rmSync(work, { recursive: true, force: true });
}

function buildLuaJit(destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  const tar = path.join(os.tmpdir(), 'LuaJIT-v2.1.tar.gz');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'bx-luajit-build-'));
  fetch('https://github.com/LuaJIT/LuaJIT/archive/refs/heads/v2.1.tar.gz', tar);
  run(['tar', '-xzf', tar, '-C', work], { label: 'unpack LuaJIT' });
  // branch tarballs unpack as LuaJIT-<branch> (v2.1 → LuaJIT-2.1)
  const buildDir = fs.readdirSync(work).find((n) => n.startsWith('LuaJIT'));
  if (!buildDir) throw new Error('LuaJIT tarball layout changed');
  const absBuild = path.join(work, buildDir);
  run(['make', '-j', String(os.cpus().length)], { cwd: absBuild, label: 'make LuaJIT' });
  const built = path.join(absBuild, 'src', 'luajit');
  if (!fs.existsSync(built)) throw new Error('LuaJIT build produced no src/luajit');
  fs.copyFileSync(built, path.join(destDir, 'luajit'));
  fs.chmodSync(path.join(destDir, 'luajit'), 0o755);
  fs.rmSync(work, { recursive: true, force: true });
}

function probeRuntime(binPath, args, expect) {
  try {
    const r = spawnSync(binPath, args, { encoding: 'utf8', timeout: 15_000, windowsHide: true });
    return r.status === 0 && String(r.stdout).includes(expect);
  } catch { return false; }
}

function ensureRuntimes() {
  const runtimes = path.join(ROOT, 'vendor', 'runtimes');
  const specs = [
    { dir: 'lua5.3', src: 'lua-5.3.6', probe: ['lua', ['-v'], 'Lua 5.3'] },
    { dir: 'lua5.4', src: 'lua-5.4.7', probe: ['lua', ['-v'], 'Lua 5.4'] },
    { dir: 'luajit', src: null, probe: ['luajit', ['-v'], 'LuaJIT'] },
  ];
  let built = 'skipped';
  for (const { dir, src, probe } of specs) {
    const destDir = path.join(runtimes, dir);
    const bin = path.join(destDir, probe[0]);
    if (!FORCE && present(bin) && probeRuntime(bin, probe[1], probe[2])) continue;
    if (src) buildLua(path.join(runtimes, dir), src, destDir);
    else buildLuaJit(destDir);
    if (!present(bin) || !probeRuntime(bin, probe[1], probe[2])) {
      throw new Error(`${dir} binary built but failed its probe`);
    }
    built = 'built';
  }
  return built;
}

// ------------------------------------------------------------------- driver
if (SKIP) {
  console.log('[build-native] BYPASSX_SKIP_NATIVE=1 — skipping native provisioning');
} else if (WINDOWS) {
  // The Linux source builds (Luau via cmake/g++, Lua via make/curl) do not
  // apply on Windows. Prepare the vendored Windows runtimes from
  // vendor/aero/_rt/*.xz instead; never fail npm install on a missing toolchain.
  console.log('[build-native] Windows host — skipping Linux source builds; preparing vendored Windows runtimes');
  const prep = path.join(HERE, 'prepare-aero-runtime.mjs');
  if (fs.existsSync(prep)) {
    const r = spawnSync(process.execPath, [prep], { stdio: 'inherit', timeout: 180_000, windowsHide: true });
    if (r.status !== 0) {
      console.error('[build-native] Windows Aero runtime preparation incomplete — Aero lanes will report unavailable honestly');
    } else {
      console.log('[build-native] vendored Windows runtimes prepared (gitignored paths)');
    }
  } else {
    console.log('[build-native] scripts/prepare-aero-runtime.mjs missing — skipping runtime prepare');
  }
  console.log('[build-native] done (Windows guard).');
} else if (OFFLINE) {
  console.log('[build-native] offline mode — skipping source builds and downloads (existing binaries only)');
  const ready = [
    ['luau (lord engine)', path.join(ROOT, 'bin', 'luau')],
    ['luau-envlog (envlog host bridge)', path.join(ROOT, 'bin', 'luau-envlog')],
    ['lua5.3', path.join(ROOT, 'vendor', 'runtimes', 'lua5.3', 'lua')],
    ['lua5.4', path.join(ROOT, 'vendor', 'runtimes', 'lua5.4', 'lua')],
    ['luajit', path.join(ROOT, 'vendor', 'runtimes', 'luajit', 'luajit')],
  ];
  for (const [name, p] of ready) console.log(`[build-native] ${name}: ${present(p) ? 'present' : 'absent (not built offline)'}`);
  console.log('[build-native] done (offline guard).');
} else {
  step('luau (lord engine)', ensureLordLuau);
  step('luau-envlog (envlog host bridge)', ensureEnvlogHost);
  step('lua5.3 / lua5.4 / luajit runtimes', ensureRuntimes);
  if (failures) {
    console.error(`[build-native] ${failures} step(s) failed — suites that need these binaries will fail honestly.`);
    process.exit(1);
  }
  console.log('[build-native] all native artifacts ready.');
}
