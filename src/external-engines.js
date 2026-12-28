/**
 * Lucid Deobf Bot — upstream external engine bridge (v2.26.0).
 *
 * Runs the eight vendored upstream deobfuscator repositories in
 * `vendor/external/` (credits in vendor/external/README.md) through
 * spawnHardened: scrubbed env, hard timeout, SIGKILL, no bot tokens.
 *
 * Every engine is invoked with a fresh isolated 0700 work directory and
 * bounded output. Static engines are enabled automatically when their runtime
 * and (for .NET) CI-built binary are present. The two engines that execute a
 * sample in a Lua/Luau interpreter to probe their VM (MoonVeil 1.4.5,
 * GoofyScator) are gated behind EXTERNAL_DYNAMIC=1 to preserve the bot's
 * static-only default guarantee.
 *
 * Routing and result shaping live in src/pipeline.js.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CONFIG, ensureVarDir } from './config.js';
import { logger } from './logger.js';
import { spawnHardened } from './security.js';
import { hasSubstantiveLua } from './validate.js';
import { resolveLuauRuntime } from './py-vendor.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const VENDOR_EXTERNAL = path.join(ROOT, 'vendor', 'external');
// Keep in step with the native Luraph bridge: valid devirtualized Luau can
// expand well beyond its obfuscated input (large VM tables are verbose).
const MAX_OUT_BYTES = 32 * 1024 * 1024;

function extBinRoot() {
  return CONFIG.externalBinDir ? path.resolve(CONFIG.externalBinDir) : path.join(CONFIG.varDir, 'external-bin');
}

function platformDir() {
  if (process.platform === 'win32') return 'win-x64';
  if (process.platform === 'darwin') return process.arch === 'arm64' ? 'darwin-arm64' : 'darwin-x64';
  return process.arch === 'arm64' ? 'linux-arm64' : 'linux-x64';
}

const runtimeCache = new Map();
export function clearExternalCache() {
  runtimeCache.clear();
}

function runtime(name) {
  if (runtimeCache.has(name)) return runtimeCache.get(name);
  let found = null;
  if (name === 'dotnet') {
    // The MoonSec V3 engine is a framework-dependent .NET 8 assembly and the
    // prebuilt family engines are .NET 8 apps. Check the installed runtimes
    // rather than trusting `--version` alone, and also probe standard install
    // locations so a service/launcher with a minimal PATH still finds dotnet.
    const candidates = [process.env.DOTNET_EXE, 'dotnet'];
    if (process.platform === 'win32') {
      const pf = process.env.ProgramFiles || 'C:\\Program Files';
      const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
      candidates.push(
        path.join(pf, 'dotnet', 'dotnet.exe'),
        path.join(pf86, 'dotnet', 'dotnet.exe'),
        path.join(os.homedir(), '.dotnet', 'dotnet.exe'),
        process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Microsoft', 'dotnet', 'dotnet.exe') : null,
      );
    } else {
      candidates.push(
        '/usr/share/dotnet/dotnet',
        '/usr/lib/dotnet/dotnet',
        '/usr/local/share/dotnet/dotnet',
        '/opt/dotnet/dotnet',
        // Default target of Microsoft's dotnet-install.sh as root/user.
        path.join(os.homedir(), '.dotnet', 'dotnet'),
      );
    }
    for (const cmd of new Set(candidates.filter(Boolean))) {
      try {
        const r = spawnSync(cmd, ['--list-runtimes'], {
          encoding: 'utf8', timeout: 5_000, windowsHide: true,
        });
        const majors = [...String(r.stdout || '').matchAll(/Microsoft\.NETCore\.App\s+(\d+)\./g)]
          .map((m) => Number(m[1]));
        if (!r.error && r.status === 0 && majors.some((v) => v >= 8)) { found = cmd; break; }
      } catch { /* try next candidate */ }
    }
    runtimeCache.set(name, found);
    return found;
  }
  if (name === 'luau') {
    // Luau's CLI rejects --version (exit 1), so probe `-h` and accept the
    // usage banner. Prefer an explicit override or `luau` on PATH, then the
    // vendored platform-matched binary (MoonVeil's engine shells out to
    // `luau`, which is shipped under vendor/external/2zvh-luraph).
    const cands = [process.env.LUAU_BIN, 'luau', resolveLuauRuntime('luau')].filter(Boolean);
    for (const bin of new Set(cands)) {
      try {
        const r = spawnSync(bin, ['-h'], { encoding: 'utf8', timeout: 5_000, windowsHide: true });
        const out = `${r.stdout || ''}${r.stderr || ''}`;
        if (!r.error && (r.status === 0 || /usage:/i.test(out))) { found = bin; break; }
      } catch { /* try next */ }
    }
    runtimeCache.set(name, found);
    return found;
  }
  const javaHome = process.env.JAVA_HOME
    ? path.join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java')
    : null;
  const candidates = {
    python: process.platform === 'win32' ? ['python', 'py'] : ['python3', 'python'],
    java: [javaHome, 'java'].filter(Boolean),
    luaProbe: ['lua5.4', 'lua5.3', 'lua', 'texlua'],
  }[name] || [];

  for (const bin of candidates) {
    const args = name === 'python' && bin === 'py' ? ['-3', '--version'] : ['--version'];
    try {
      const r = spawnSync(bin, args, { stdio: 'ignore', timeout: 5_000, windowsHide: true });
      if (!r.error && (r.status === 0 || /version/i.test(String(r.stderr || '')))) {
        found = bin;
        break;
      }
    } catch { /* try next */ }
  }
  runtimeCache.set(name, found);
  return found;
}

/** Resolve a CI-built .NET executable from var/external-bin (or dev build dir). */
export function resolveArtifact(artifact) {
  const suffix = process.platform === 'win32' ? '.exe' : '';
  const candidates = [
    path.join(extBinRoot(), platformDir(), artifact, artifact + suffix),
    path.join(extBinRoot(), platformDir(), artifact + suffix),
    path.join(extBinRoot(), artifact, artifact + suffix),
    path.join(extBinRoot(), artifact + suffix),
  ];
  if (artifact === 'deobfuscator') {
    candidates.push(
      path.join(VENDOR_EXTERNAL, '77fuscator', 'bin', 'Release', 'net8.0', 'deobfuscator' + suffix),
      path.join(VENDOR_EXTERNAL, '77fuscator', 'bin', 'Debug', 'net8.0', 'deobfuscator' + suffix),
    );
  } else if (artifact === 'HerculesDeobfuscator') {
    candidates.push(path.join(VENDOR_EXTERNAL, '6pack', 'hercules', 'src', 'bin', 'Release', 'net8.0', 'HerculesDeobfuscator' + suffix));
  } else if (artifact === 'XHiderDeobfuscator') {
    candidates.push(path.join(VENDOR_EXTERNAL, '6pack', 'xhider', 'src', 'bin', 'Release', 'net8.0', 'XHiderDeobfuscator' + suffix));
  } else if (artifact === 'MoonVeil') {
    candidates.push(path.join(VENDOR_EXTERNAL, 'moonveil-145', 'MoonVeil', 'bin', 'Release', 'net10.0', 'MoonVeil' + suffix));
  }
  return candidates.find((p) => {
    try { return fs.statSync(p).isFile() && fs.accessSync(p, fs.constants.X_OK) === undefined; }
    catch { return false; }
  }) || null;
}

const nodeScript = (rel) => path.join(VENDOR_EXTERNAL, rel);
const UNLUAC_JAR = path.join(VENDOR_EXTERNAL, 'psu', 'tools', 'unluac.jar');

function isFile(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

// ---- MoonSec V3 (vendored rex-deob engine) ---------------------------------
// rex-deob's MoonsecDeobfuscator devirtualizes MoonSec V3 to Lua 5.1 bytecode;
// the bundled luadec / unluac / decom.lua then decompile that bytecode to
// ordinary Lua source. Binaries are vendored from Ryanabcraft/rex-deob under
// vendor/external/rex-deob/engines/moonsec and tools/ (credits preserved).
const REX_DEOB_DIR = path.join(VENDOR_EXTERNAL, 'rex-deob');
const MOONSEC_V3_DIR = path.join(REX_DEOB_DIR, 'engines', 'moonsec');
const LUADEC_EXE = path.join(REX_DEOB_DIR, 'tools', 'luadec.exe');
const MOONSEC_LUA_BIN = path.join(MOONSEC_V3_DIR, 'lua', process.platform === 'win32' ? 'lua5.1.exe' : 'lua5.1');
const MOONSEC_DECOMP = path.join(MOONSEC_V3_DIR, 'decom.lua');
const UNLUAC_JARS = [path.join(MOONSEC_V3_DIR, 'unluac.jar'), UNLUAC_JAR];

/** Is any bundled Lua 5.1 bytecode decompiler available on this host? */
function hasLua51Decompiler() {
  if (process.platform === 'win32' && isFile(LUADEC_EXE)) return true;
  if (runtime('java') && UNLUAC_JARS.some(isFile)) return true;
  return isFile(MOONSEC_LUA_BIN) && isFile(MOONSEC_DECOMP);
}

export function resolveMoonsecV3Dll() {
  const candidates = [
    path.join(extBinRoot(), platformDir(), 'MoonsecDeobfuscator', 'MoonsecDeobfuscator.dll'),
    path.join(extBinRoot(), platformDir(), 'MoonsecDeobfuscator.dll'),
    path.join(extBinRoot(), 'MoonsecDeobfuscator', 'MoonsecDeobfuscator.dll'),
    path.join(MOONSEC_V3_DIR, 'bin', 'MoonsecDeobfuscator.dll'),
  ];
  return candidates.find(isFile) || null;
}

function resolveMoonsecV3Exe() {
  if (process.platform !== 'win32') return null;
  const suffix = '.exe';
  const candidates = [
    path.join(extBinRoot(), platformDir(), 'MoonsecDeobfuscator', 'MoonsecDeobfuscator' + suffix),
    path.join(MOONSEC_V3_DIR, 'bin', 'MoonsecDeobfuscator.exe'),
  ];
  return candidates.find(isFile) || null;
}

/** All eight upstream repositories carried in vendor/external/. */
export const UPSTREAM_REPOS = Object.freeze({
  moonsec_v3: { repo: 'Ryanabcraft/rex-deob', dir: 'rex-deob', bridge: 'external-engines.js' },
  moonsec_v2: { repo: 'neosnappp/moonsec-v2-deobfuscator', dir: 'moonsec-v2', bridge: 'external-engines.js' },
  prometheus: { repo: 'nestedexpression/Prometheus-Deobfuscator', dir: 'prometheus', bridge: 'ported.js' },
  ironveil_v1: { repo: 'nestedexpression/IronveilV1', dir: 'ironveil-v1', bridge: 'ported.js' },
  sixpack: { repo: 'nestedexpression/lua-deobfuscators', dir: '6pack', bridge: 'external-engines.js' },
  '77fuscator': { repo: 'Bytecoded1337/77fuscatorDeobfuscator', dir: '77fuscator', bridge: 'external-engines.js' },
  psu: { repo: 'nestedexpression/PSU-Deobfuscator', dir: 'psu', bridge: 'external-engines.js' },
  moonveil_145: { repo: 'prostone4/Moonveil-1.4.5-Deobfuscator', dir: 'moonveil-145', bridge: 'external-engines.js' },
});

/**
 * Engine registry. `plan(dir, input, out)` returns { cmd, args, cwd, output }
 * where `output` is either a file path or the sentinel 'stdout'.
 */
export const EXTERNAL_ENGINES = {
  moonsec_v3: {
    upstream: 'Ryanabcraft/rex-deob (engines/moonsec)',
    label: 'MoonSec V3 static devirtualizer + luadec decompiler (rex-deob)',
    kind: 'moonsec',
    needs: ['dotnet'],
    plan: (dir, input) => {
      const luac = path.join(dir, 'deobf.luac');
      const dll = resolveMoonsecV3Dll();
      const cmd = dll ? runtime('dotnet') : resolveMoonsecV3Exe();
      const args = dll
        ? [dll, '-dev', '-i', input, '-o', luac]
        : ['-dev', '-i', input, '-o', luac];
      return { cmd, args, cwd: dir, output: luac, decompile: 'moonsec', luac };
    },
  },
  moonsec_v2: {
    upstream: 'neosnappp/moonsec-v2-deobfuscator',
    label: 'MoonSec V2 standalone Python deobfuscator (neosnappp)',
    kind: 'python',
    needs: ['python'],
    plan: (dir, input) => ({
      cmd: runtime('python'),
      args: [nodeScript('moonsec-v2/main.py'), input],
      cwd: dir, // main.py writes output.lua into the current directory
      output: path.join(dir, 'output.lua'),
    }),
  },
  psu: {
    upstream: 'nestedexpression/PSU-Deobfuscator',
    label: 'PSU static devirtualizer + unluac 5.1 decompiler (nestedexpression)',
    kind: 'node',
    needs: ['java'],
    plan: (dir, input, out) => ({
      cmd: process.execPath,
      args: [nodeScript('psu/src/cli.js'), input, '-o', out, '--unluac', UNLUAC_JAR],
      cwd: dir,
      output: out,
    }),
  },
  moonveil: {
    upstream: 'prostone4/Moonveil-1.4.5-Deobfuscator',
    label: 'MoonVeil 1.4.5 deobfuscator (LeakD, .NET 10)',
    kind: 'dotnet',
    artifact: 'MoonVeil',
    needs: ['luau'],
    dynamic: true,
    plan: (dir, input, out) => ({
      cmd: resolveArtifact('MoonVeil'),
      args: [input, '-o', out],
      cwd: dir,
      output: out,
    }),
  },
  '77fuscator': {
    upstream: 'Bytecoded1337/77fuscatorDeobfuscator',
    label: '77fuscator static deobfuscator (Bytecoded1337, .NET 8)',
    kind: 'dotnet',
    artifact: 'deobfuscator',
    // No fixed Java dependency: the recovered .luac is decompiled with the
    // first available bundled decompiler (luadec.exe → unluac.jar → decom.lua).
    plan: (dir, input, out) => ({
      cmd: resolveArtifact('deobfuscator'),
      args: [input, '-o', out, '--strings'],
      cwd: dir,
      output: out,
      decompile: true,
    }),
  },
  hercules: {
    upstream: 'nestedexpression/lua-deobfuscators (hercules)',
    label: 'Hercules static deobfuscator (.NET 8, nestedexpression)',
    kind: 'dotnet',
    artifact: 'HerculesDeobfuscator',
    plan: (dir, input, out) => ({
      cmd: resolveArtifact('HerculesDeobfuscator'),
      args: [input, out],
      cwd: dir,
      output: out,
    }),
    // Pure-Python static fallback (rex-deob vendored deobfhercules): handles
    // the BytecodeEncoder / nested-VM flavors the .NET engine rejects. Runs
    // when the .NET artifact is not prepared or when it declines the input.
    // No interpreter is invoked on the payload — it statically decodes it.
    fallbackLabel: 'Hercules static decompiler (pure Python, deobfhercules)',
    fallbackNeeds: ['python'],
    fallbackPlan: (dir, input, out) => {
      const py = runtime('python');
      return {
        cmd: py,
        args: [...(py === 'py' ? ['-3'] : []), nodeScript('rex-deob/engines/hercules/deobfhercules.py'), input, out],
        cwd: dir,
        output: out,
      };
    },
  },
  xhider: {
    upstream: 'nestedexpression/lua-deobfuscators (xhider)',
    label: 'Xhider static devirtualizer (.NET 8, nestedexpression)',
    kind: 'dotnet',
    artifact: 'XHiderDeobfuscator',
    plan: (dir, input, out) => ({
      cmd: resolveArtifact('XHiderDeobfuscator'),
      args: [input, out],
      cwd: dir,
      output: out,
    }),
  },
  goofyscator: {
    upstream: 'nestedexpression/lua-deobfuscators (goofyscator)',
    label: 'GoofyScator V10 devirtualizer (nestedexpression)',
    kind: 'node',
    needs: ['luaProbe'],
    dynamic: true,
    plan: (dir, input, out) => ({
      cmd: process.execPath,
      args: [nodeScript('6pack/goofyscator/src/cli.js'), input, '-o', out],
      cwd: dir,
      output: out,
    }),
  },
  luaobfuscator_com: {
    upstream: 'nestedexpression/lua-deobfuscators (luaobfuscator)',
    label: 'LuaObfuscator.com static deobfuscator (nestedexpression)',
    kind: 'node',
    plan: (dir, input) => ({
      cmd: process.execPath,
      args: [nodeScript('6pack/luaobfuscator/src/cli.js'), input, '--stdout'],
      cwd: dir,
      output: 'stdout',
    }),
  },
  obfuscator_io: {
    upstream: 'nestedexpression/lua-deobfuscators (obfuscator.io-debofuscator)',
    label: 'obfuscator.io static deobfuscator (nestedexpression)',
    kind: 'node',
    plan: (dir, input, out) => ({
      cmd: process.execPath,
      args: [nodeScript('6pack/obfuscator.io-debofuscator/src/cli.js'), input, '-o', out],
      cwd: dir,
      output: out,
    }),
  },
};

/** Families routed to the upstream external engine FIRST. */
export const EXTERNAL_FIRST = new Set(Object.keys(EXTERNAL_ENGINES));

export function externalEngineFor(serviceId) {
  return serviceId && EXTERNAL_ENGINES[serviceId] ? EXTERNAL_ENGINES[serviceId] : null;
}

function needBlock(need) {
  if (need === 'python' && !runtime('python')) return 'Python 3 not on PATH';
  if (need === 'java' && !runtime('java')) return 'Java runtime not on PATH (unluac.jar)';
  if (need === 'luau' && !runtime('luau')) return 'luau interpreter not on PATH';
  if (need === 'luaProbe' && !runtime('luaProbe')) return 'Lua runtime not on PATH (VM probe)';
  if (need === 'dotnet' && !runtime('dotnet')) return '.NET runtime 8+ not found (PATH or standard install directory)';
  return null;
}

/** Why an engine's fallback plan is unavailable (null when ready/no fallback). */
export function externalFallbackBlockReason(spec) {
  if (!spec?.fallbackPlan) return 'no fallback engine registered';
  for (const need of spec.fallbackNeeds || []) {
    const b = needBlock(need);
    if (b) return b;
  }
  return null;
}

/** Why an engine is unavailable right now (null when ready). */
export function externalBlockReason(spec) {
  if (!spec) return 'no upstream engine registered for this family';
  if (spec.dynamic && !CONFIG.externalDynamic) return 'dynamic VM-probe engine disabled (set EXTERNAL_DYNAMIC=1)';
  for (const need of spec.needs || []) {
    const b = needBlock(need);
    if (b) return b;
  }
  if (spec.kind === 'moonsec') {
    if (!resolveMoonsecV3Dll() && !resolveMoonsecV3Exe()) {
      return 'MoonSec V3 engine binaries missing (vendor/external/rex-deob/engines/moonsec)';
    }
    return null;
  }
  if (spec.kind === 'dotnet' && !resolveArtifact(spec.artifact)) {
    // A registered fallback (e.g. pure-Python Hercules) keeps the family
    // available when the CI-built .NET binary was not prepared.
    if (!externalFallbackBlockReason(spec)) return null;
    return `prebuilt ${spec.artifact} binary not prepared (run bin/prepare-external-engines.js)`;
  }
  if (spec.decompile === true && !hasLua51Decompiler()) {
    return 'no Lua 5.1 bytecode decompiler available (need bundled luadec.exe, Java + unluac.jar, or Lua 5.1 + decom.lua)';
  }
  return null;
}

/** Diagnostic snapshot for tests and .families/status reporting. */
export function externalEngineStatus() {
  return Object.entries(EXTERNAL_ENGINES).map(([id, spec]) => {
    const reason = externalBlockReason(spec);
    return {
      id, upstream: spec.upstream, label: spec.label,
      dynamic: Boolean(spec.dynamic), available: !reason, reason,
    };
  });
}

function cleanOutput(text) {
  return String(text || '').replace(/^\uFEFF/, '');
}

const LUA_BYTECODE_MAGIC = Buffer.from([0x1b, 0x4c, 0x75, 0x61]); // "\x1bLua"

async function readText(p) {
  try { return cleanOutput((await fsp.readFile(p)).toString('utf8')); }
  catch { return ''; }
}

/**
 * Turn a devirtualizer's Lua 5.1 bytecode output into readable Lua source.
 * Engines (MoonSec V3, 77fuscator) write a stock Lua 5.1 chunk; decompile it
 * with the bundled tools (luadec → unluac.jar → decom.lua), accepting only
 * substantive Lua source. Never returns the bytecode blob as source.
 */
async function decompileLua51Bytecode(luacPath, runDir, timeoutMs, serviceId, familyLabel = 'MoonSec V3') {
  let raw;
  try { raw = await fsp.readFile(luacPath); }
  catch (e) { return { ok: false, error: `${familyLabel} bytecode missing: ${String(e.message || e).slice(0, 160)}` }; }
  if (!raw.length) return { ok: false, error: `${familyLabel} engine produced empty bytecode` };
  if (raw.length < 4 || !raw.subarray(0, 4).equals(LUA_BYTECODE_MAGIC)) {
    // Defensive: if the engine already emitted source, accept it only when it
    // is real Lua and not still the obfuscated VM wrapper.
    const text = cleanOutput(raw.toString('utf8'));
    if (hasSubstantiveLua(text)) return { ok: true, output: text };
    return { ok: false, error: `${familyLabel} engine output is neither Lua bytecode nor Lua source` };
  }

  const outLua = path.join(runDir, 'deobf.lua');
  const deadline = Date.now() + Math.min(timeoutMs, 75_000);
  const stepBudget = () => Math.max(0, Math.min(45_000, deadline - Date.now()));
  const failures = [];
  const noteFail = (name, r) => {
    const msg = String(r?.stderr || r?.stdout || r?.error || '').trim().split(/\r?\n/).slice(-2).join(' | ');
    failures.push(`${name} exit ${r?.code ?? 'n/a'}${msg ? `: ${msg.slice(0, 140)}` : ''}`);
  };

  // 1) luadec (bundled Rust Windows build) — cleanest output, survives some
  //    chunks where unluac.jar throws (e.g. renamed globals in 77fuscator).
  if (process.platform === 'win32' && isFile(LUADEC_EXE)) {
    for (const mode of ['--deobfuscate', '--decompile']) {
      const budget = stepBudget();
      if (budget < 500) break;
      try {
        await fsp.rm(outLua, { force: true }).catch(() => {});
        const r = await spawnHardened(LUADEC_EXE, [mode, luacPath, outLua], {
          cwd: runDir,
          timeoutMs: budget,
          maxBuffer: 64 * 1024 * 1024,
          label: `external:${serviceId}:luadec`,
        });
        const text = await readText(outLua);
        if (r.code === 0 && hasSubstantiveLua(text)) return { ok: true, output: text };
        noteFail(`luadec ${mode}`, r);
      } catch (e) { failures.push(`luadec ${mode}: ${String(e?.message || e).slice(0, 140)}`); }
    }
  }

  // 2) unluac.jar via Java.
  const java = runtime('java');
  const jar = UNLUAC_JARS.find(isFile);
  if (java && jar) {
    const budget = stepBudget();
    if (budget >= 500) {
      try {
        const r = await spawnHardened(java, ['-jar', jar, '--nodebug', luacPath], {
          cwd: runDir,
          timeoutMs: budget,
          maxBuffer: 64 * 1024 * 1024,
          label: `external:${serviceId}:unluac`,
        });
        const text = cleanOutput(r.stdout);
        if (r.code === 0 && hasSubstantiveLua(text)) return { ok: true, output: text };
        noteFail('unluac', r);
      } catch (e) { failures.push(`unluac: ${String(e?.message || e).slice(0, 140)}`); }
    }
  }

  // 3) Bundled Lua 5.1 + decom.lua.
  const luaBin = MOONSEC_LUA_BIN;
  const decom = MOONSEC_DECOMP;
  if (isFile(luaBin) && isFile(decom)) {
    const budget = stepBudget();
    if (budget >= 500) {
      try {
        // Git may check out the bundled Linux ELF without its execute bit
        // (or a host may have unpacked it without modes); restore it before
        // spawning so the last decompiler fallback actually runs.
        if (process.platform !== 'win32') await fsp.chmod(luaBin, 0o755).catch(() => {});
        await fsp.rm(outLua, { force: true }).catch(() => {});
        const r = await spawnHardened(luaBin, [decom, luacPath, outLua], {
          cwd: MOONSEC_V3_DIR,
          timeoutMs: budget,
          maxBuffer: 64 * 1024 * 1024,
          label: `external:${serviceId}:decom`,
        });
        const text = await readText(outLua);
        if (r.code === 0 && hasSubstantiveLua(text)) return { ok: true, output: text };
        noteFail('decom.lua', r);
      } catch (e) { failures.push(`decom.lua: ${String(e?.message || e).slice(0, 140)}`); }
    }
  }

  return {
    ok: false,
    error: `${familyLabel} bytecode decompile failed${failures.length ? ` (${failures.join('; ').slice(0, 260)})` : ''}`,
  };
}

/**
 * Run one upstream engine on `inputPath` in an isolated work directory.
 *
 * When an engine registers a fallback plan (e.g. Hercules: CI-built .NET
 * primary + pure-Python rex-deob fallback), the fallback is used when the
 * primary runtime/artifact is missing OR when the primary engine rejects the
 * input. Some Hercules flavors are only understood by one of the two engines,
 * so trying the fallback on primary failure recovers files that otherwise
 * fell straight through to static peel.
 *
 * @returns {Promise<{ok:true, output:string, how:string, meta?:object}
 *                 |{ok:false, error:string, how:string, unavailable?:boolean}>}
 */
export async function runExternal(serviceId, inputPath, {
  timeoutMs = Math.min(CONFIG.engineTimeoutMs, 180_000),
  maxOutBytes = MAX_OUT_BYTES,
} = {}) {
  const spec = externalEngineFor(serviceId);
  if (!spec) return { ok: false, error: `no external engine for ${serviceId}`, how: 'external' };

  const block = externalBlockReason(spec);
  const primaryPrepared = !(spec.kind === 'dotnet' && !resolveArtifact(spec.artifact));
  const fallbackBlock = spec.fallbackPlan ? externalFallbackBlockReason(spec) : 'no fallback engine registered';
  const attempts = [];
  if (!block && primaryPrepared) attempts.push({ kind: 'primary', label: spec.label, makePlan: spec.plan });
  if (spec.fallbackPlan && !fallbackBlock) {
    attempts.push({ kind: 'fallback', label: spec.fallbackLabel || spec.label, makePlan: spec.fallbackPlan });
  }
  if (!attempts.length) {
    return { ok: false, error: block || 'external engine unavailable', how: spec.label, unavailable: true };
  }

  const runDir = ensureVarDir(`jobs/${Date.now()}-${Math.random().toString(36).slice(2, 8)}-ext`);
  const input = path.join(runDir, 'input.lua');
  const out = path.join(runDir, 'out.txt');
  const t0 = Date.now();
  let lastHow = attempts[0].label;
  const failures = [];
  try {
    await fsp.copyFile(inputPath, input, fs.constants.COPYFILE_EXCL);
    const inText = cleanOutput((await fsp.readFile(inputPath)).toString('utf8'));

    for (let i = 0; i < attempts.length; i += 1) {
      const attempt = attempts[i];
      lastHow = attempt.label;
      if (i > 0) await fsp.rm(out, { force: true }).catch(() => {});
      const plan = attempt.makePlan(runDir, input, out);
      if (!plan?.cmd) {
        failures.push({ error: `runtime missing for ${serviceId}`, unavailable: true });
        continue;
      }

      const extraEnv = {
        PYTHONDONTWRITEBYTECODE: '1',
        // Lets a net8.0 framework-dependent engine start on hosts that only
        // carry a newer major runtime (e.g. .NET 9/10) instead of failing.
        DOTNET_ROLL_FORWARD: 'LatestMajor',
      };
      // Engines that delegate to a Luau runtime (MoonVeil) locate `luau` by
      // scanning PATH. Expose the resolved interpreter directory when it is a
      // vendored binary instead of requiring it on the host PATH.
      if ((spec.needs || []).includes('luau')) {
        const luau = runtime('luau');
        if (luau && path.isAbsolute(luau)) {
          extraEnv.PATH = `${path.dirname(luau)}${path.delimiter}${process.env.PATH || ''}`;
        }
      }
      const r = await spawnHardened(plan.cmd, plan.args, {
        cwd: plan.cwd || runDir,
        timeoutMs,
        maxBuffer: 64 * 1024 * 1024,
        label: `external:${serviceId}`,
        extraEnv,
      });
      if (r.killed) { failures.push({ error: `${serviceId} external engine timed out` }); continue; }
      if (r.code !== 0) {
        const err = String(r.stderr || r.stdout || '').trim().split('\n').slice(-4).join(' | ').slice(0, 400);
        failures.push({ error: `${serviceId} external engine exit ${r.code}: ${err || 'no diagnostic'}` });
        continue;
      }

      let output;
      if (plan.output === 'stdout') {
        output = cleanOutput(r.stdout);
      } else {
        let raw;
        try { raw = await fsp.readFile(plan.output); }
        catch (e) {
          failures.push({ error: `${serviceId} external engine wrote no output file: ${String(e.message || e).slice(0, 160)}` });
          continue;
        }
        if (plan.decompile) {
          const familyLabel = plan.decompile === 'moonsec' ? 'MoonSec V3' : serviceId;
          const dec = await decompileLua51Bytecode(plan.output, runDir, timeoutMs, serviceId, familyLabel);
          if (!dec.ok) { failures.push({ error: dec.error }); continue; }
          output = dec.output;
        } else {
          output = cleanOutput(raw.toString('utf8'));
        }
      }

      if (!output.trim()) { failures.push({ error: `${serviceId} external engine produced empty output` }); continue; }
      // Reject comment-only placeholders (e.g. LuaObfuscator's "-- empty chunk")
      // so they fall through to the next lane instead of being delivered as source.
      if (!hasSubstantiveLua(output)) {
        failures.push({ error: `${serviceId} external engine produced only comment/placeholder output` });
        continue;
      }
      if (output.trim() === inText.trim()) {
        failures.push({ error: `${serviceId} external engine returned input unchanged` });
        continue;
      }
      if (output.length > maxOutBytes) {
        failures.push({ error: `output ${output.length}B exceeds budget` });
        continue;
      }
      logger.info({ serviceId, ms: Date.now() - t0, out: output.length, how: attempt.kind, upstream: spec.upstream }, 'external: hit');
      return {
        ok: true,
        output,
        how: attempt.label,
        meta: { upstream: spec.upstream, engine: serviceId, path: attempt.kind },
      };
    }

    if (failures.length === 1) {
      return { ok: false, error: failures[0].error, how: lastHow, ...(failures[0].unavailable ? { unavailable: true } : {}) };
    }
    const detail = failures
      .map((f, idx) => `${attempts[idx]?.kind || 'attempt'}: ${f.error}`)
      .join(' | ')
      .slice(0, 600);
    return { ok: false, error: detail, how: lastHow };
  } catch (e) {
    return { ok: false, error: String(e?.message || e).slice(0, 300), how: lastHow };
  } finally {
    await fsp.rm(runDir, { recursive: true, force: true }).catch(() => {});
  }
}
