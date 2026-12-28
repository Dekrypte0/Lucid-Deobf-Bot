/**
 * Lucid Deobf Bot — upstream external engine bridge (v2.26.0).
 *
 * Runs the seven vendored upstream deobfuscator repositories in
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
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CONFIG, ensureVarDir } from './config.js';
import { logger } from './logger.js';
import { spawnHardened } from './security.js';
import { hasSubstantiveLua } from './validate.js';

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
  const candidates = {
    python: process.platform === 'win32' ? ['python', 'py'] : ['python3', 'python'],
    java: ['java'],
    luau: ['luau'],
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

/** All seven upstream repositories carried in vendor/external/. */
export const UPSTREAM_REPOS = Object.freeze({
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
    needs: ['java'], // unluac.jar turns the recovered .luac into readable Lua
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
    // Pure-Python static fallback (rex-deob vendored deobfhercules): runs
    // when the CI-built .NET artifact is not prepared. No interpreter is
    // invoked on the payload — it statically decodes the VM bytecode.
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
  if (spec.kind === 'dotnet' && !resolveArtifact(spec.artifact)) {
    // A registered fallback (e.g. pure-Python Hercules) keeps the family
    // available when the CI-built .NET binary was not prepared.
    if (!externalFallbackBlockReason(spec)) return null;
    return `prebuilt ${spec.artifact} binary not prepared (run bin/prepare-external-engines.js)`;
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

/**
 * Run one upstream engine on `inputPath` in an isolated work directory.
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
  // Fallback plan (e.g. pure-Python Hercules) when the primary runtime —
  // typically a CI-built .NET artifact — is not prepared on this host.
  const primaryMissing = spec.kind === 'dotnet' && !resolveArtifact(spec.artifact);
  const useFallback = Boolean(primaryMissing && spec.fallbackPlan && !externalFallbackBlockReason(spec));
  const activeLabel = useFallback ? (spec.fallbackLabel || spec.label) : spec.label;
  if (block && !useFallback) return { ok: false, error: block, how: activeLabel, unavailable: true };

  const runDir = ensureVarDir(`jobs/${Date.now()}-${Math.random().toString(36).slice(2, 8)}-ext`);
  const input = path.join(runDir, 'input.lua');
  const out = path.join(runDir, 'out.txt');
  const t0 = Date.now();
  try {
    await fsp.copyFile(inputPath, input, fs.constants.COPYFILE_EXCL);
    const plan = useFallback ? spec.fallbackPlan(runDir, input, out) : spec.plan(runDir, input, out);
    if (!plan?.cmd) return { ok: false, error: `runtime missing for ${serviceId}`, how: activeLabel, unavailable: true };

    const r = await spawnHardened(plan.cmd, plan.args, {
      cwd: plan.cwd || runDir,
      timeoutMs,
      maxBuffer: 64 * 1024 * 1024,
      label: `external:${serviceId}`,
      extraEnv: { PYTHONDONTWRITEBYTECODE: '1' },
    });
    if (r.killed) return { ok: false, error: `${serviceId} external engine timed out`, how: activeLabel };
    if (r.code !== 0) {
      const err = String(r.stderr || r.stdout || '').trim().split('\n').slice(-4).join(' | ').slice(0, 400);
      return { ok: false, error: `${serviceId} external engine exit ${r.code}: ${err || 'no diagnostic'}`, how: activeLabel };
    }

    let output;
    if (plan.output === 'stdout') {
      output = cleanOutput(r.stdout);
    } else {
      let raw;
      try { raw = await fsp.readFile(plan.output); }
      catch (e) {
        return { ok: false, error: `${serviceId} external engine wrote no output file: ${String(e.message || e).slice(0, 160)}`, how: activeLabel };
      }
      if (plan.decompile) {
        const java = runtime('java');
        if (!java) return { ok: false, error: 'Java runtime needed to decompile recovered .luac', how: activeLabel, unavailable: true };
        const dec = await spawnHardened(java, ['-jar', UNLUAC_JAR, '--nodebug', plan.output], {
          cwd: runDir,
          timeoutMs: Math.min(timeoutMs, 60_000),
          maxBuffer: 64 * 1024 * 1024,
          label: `external:${serviceId}:unluac`,
        });
        if (dec.code !== 0 || !cleanOutput(dec.stdout).trim()) {
          return { ok: false, error: `unluac failed on recovered bytecode: ${String(dec.stderr || '').slice(0, 200)}`, how: activeLabel };
        }
        output = cleanOutput(dec.stdout);
      } else {
        output = cleanOutput(raw.toString('utf8'));
      }
    }

    if (!output.trim()) return { ok: false, error: `${serviceId} external engine produced empty output`, how: activeLabel };
    // Reject comment-only placeholders (e.g. LuaObfuscator's "-- empty chunk")
    // so they fall through to the next lane instead of being delivered as source.
    if (!hasSubstantiveLua(output)) {
      return { ok: false, error: `${serviceId} external engine produced only comment/placeholder output`, how: activeLabel };
    }
    const inText = cleanOutput((await fsp.readFile(inputPath)).toString('utf8'));
    if (output.trim() === inText.trim()) {
      return { ok: false, error: `${serviceId} external engine returned input unchanged`, how: activeLabel };
    }
    if (output.length > maxOutBytes) return { ok: false, error: `output ${output.length}B exceeds budget`, how: activeLabel };
    logger.info({ serviceId, ms: Date.now() - t0, out: output.length, upstream: spec.upstream }, 'external: hit');
    return { ok: true, output, how: activeLabel, meta: { upstream: spec.upstream, engine: serviceId } };
  } catch (e) {
    return { ok: false, error: String(e?.message || e).slice(0, 300), how: activeLabel };
  } finally {
    await fsp.rm(runDir, { recursive: true, force: true }).catch(() => {});
  }
}
