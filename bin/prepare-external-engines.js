/**
 * Lucid Deobf Bot — optional external-engine binary preparer.
 *
 * 1. Downloads the CI-built .NET deobfuscator executables from the
 *    `external-engines-v1` GitHub release and unpacks them into
 *    var/external-bin/<platform>/.
 * 2. If the release asset is unreachable or incomplete and a local .NET SDK
 *    (`dotnet`) is available, publishes the missing vendored projects
 *    (vendor/external/...) into the same layout. The build is
 *    framework-dependent with roll-forward, and intermediate output goes to a
 *    throwaway `--artifacts-path` so vendor/ is never polluted with bin/obj.
 *
 * Best-effort: the bot still starts in degraded mode if neither path yields
 * the binaries, falling back to the Rust engine, vendored static lifters,
 * jailed harvest and static peel.
 *
 * Node / Python / Java engines need no download — their sources live in
 * vendor/external/ and only require the corresponding runtime on PATH.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { CONFIG, ensureVarDir } from '../src/config.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(here, '..');
const VENDOR = path.join(REPO, 'vendor', 'external');
const BIN_ROOT = CONFIG.externalBinDir ? path.resolve(CONFIG.externalBinDir) : ensureVarDir('external-bin');

export function platformDir(platform = process.platform, arch = process.arch) {
  if (platform === 'win32') return 'win-x64';
  if (platform === 'darwin') return arch === 'arm64' ? 'darwin-arm64' : 'darwin-x64';
  return arch === 'arm64' ? 'linux-arm64' : 'linux-x64';
}

/** Must match the publish matrix in .github/workflows/build-external-engines.yml. */
export const DOTNET_PROJECTS = Object.freeze([
  { artifact: 'deobfuscator', csproj: '77fuscator/deobfuscator.csproj' },
  { artifact: 'HerculesDeobfuscator', csproj: '6pack/hercules/src/HerculesDeobfuscator.csproj' },
  { artifact: 'XHiderDeobfuscator', csproj: '6pack/xhider/src/XHiderDeobfuscator.csproj' },
  { artifact: 'MoonVeil', csproj: 'moonveil-145/MoonVeil/MoonVeil.csproj' },
]);

const exeSuffix = (platform = process.platform) => (platform === 'win32' ? '.exe' : '');

/** Path where the release tarball / local publish stages one artifact. */
export function stagedArtifactPath(artifact, {
  binRoot = BIN_ROOT,
  platform = platformDir(),
  suffix = exeSuffix(),
} = {}) {
  return path.join(binRoot, platform, artifact, artifact + suffix);
}

function isFile(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

function missingArtifacts() {
  return DOTNET_PROJECTS
    .filter((p) => !isFile(stagedArtifactPath(p.artifact)))
    .map((p) => p.artifact);
}

function findDotnet() {
  const cmd = process.env.DOTNET_EXE || 'dotnet';
  try {
    const r = spawnSync(cmd, ['--version'], {
      stdio: 'pipe', encoding: 'utf8', timeout: 15_000, windowsHide: true,
    });
    const version = String(r.stdout || '').trim();
    if (r.status === 0 && /^\d+\.\d+/.test(version)) return { cmd, version };
  } catch { /* no local SDK */ }
  return null;
}

function publishWithDotnet(project, dotnet) {
  const csproj = path.join(VENDOR, project.csproj);
  if (!isFile(csproj)) throw new Error(`project missing: ${project.csproj}`);
  const outDir = path.join(BIN_ROOT, platformDir(), project.artifact);
  // dotnet redirects obj/ and intermediate bin/ here instead of vendor/.
  const artifactsPath = fs.mkdtempSync(path.join(os.tmpdir(), `lucid-dotnet-${project.artifact}-`));
  try {
    fs.rmSync(outDir, { recursive: true, force: true });
    const args = [
      'publish', csproj,
      '-c', 'Release',
      '--nologo',
      '--artifacts-path', artifactsPath,
      '-o', outDir,
      // Framework-dependent build that still runs on a newer major runtime.
      '-p:RollForward=LatestMajor',
      '-p:DebugType=None',
      '-p:DebugSymbols=false',
    ];
    const r = spawnSync(dotnet.cmd, args, {
      cwd: REPO,
      encoding: 'utf8',
      timeout: 300_000,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
      env: {
        ...process.env,
        DOTNET_CLI_TELEMETRY_OPTOUT: '1',
        DOTNET_NOLOGO: '1',
        DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1',
      },
    });
    const bin = stagedArtifactPath(project.artifact);
    if (r.status !== 0 || !isFile(bin)) {
      const err = String(r.stderr || r.stdout || r.error || '')
        .trim().split(/\r?\n/).slice(-3).join(' | ').slice(0, 240);
      throw new Error(`exit ${r.status ?? 'n/a'}: ${err || 'no binary produced'}`);
    }
    if (process.platform !== 'win32') fs.chmodSync(bin, 0o755);
    return bin;
  } finally {
    fs.rmSync(artifactsPath, { recursive: true, force: true });
  }
}

async function downloadPrebuilt() {
  console.log('external engines: downloading', CONFIG.externalEnginesUrl);
  const res = await fetch(CONFIG.externalEnginesUrl, {
    headers: CONFIG.githubToken ? { authorization: `Bearer ${CONFIG.githubToken}` } : {},
    redirect: 'follow',
    signal: AbortSignal.timeout(10 * 60_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 1024) throw new Error(`download too small (${buf.length} bytes)`);
  const archive = path.join(BIN_ROOT, 'external-engines.tar.gz');
  await fsp.writeFile(archive, buf, { mode: 0o600 });

  const untar = spawnSync('tar', ['-xzf', archive, '-C', BIN_ROOT], {
    stdio: 'pipe', encoding: 'utf8', timeout: 120_000, windowsHide: true,
  });
  if (untar.status !== 0) throw new Error(`tar failed: ${String(untar.stderr || '').slice(0, 200)}`);
  await fsp.rm(archive, { force: true });

  // Mark Linux executables executable (tar on Linux preserves modes, Windows
  // unpacking does not need +x).
  if (process.platform !== 'win32') {
    const dir = path.join(BIN_ROOT, platformDir());
    for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
      const entry = path.join(dir, name);
      if (!fs.statSync(entry).isDirectory()) continue;
      const exe = path.join(entry, name);
      if (isFile(exe)) await fsp.chmod(exe, 0o755);
    }
  }
}

async function main() {
  const marker = path.join(BIN_ROOT, 'ready.json');
  let missing = missingArtifacts();
  if (missing.length === 0) {
    if (!fs.existsSync(marker)) {
      await fsp.writeFile(marker, JSON.stringify({
        url: CONFIG.externalEnginesUrl, at: new Date().toISOString(), source: 'existing',
      }), 'utf8');
    }
    console.log('external engines: already prepared at', BIN_ROOT);
    return;
  }

  let downloaded = false;
  try {
    await downloadPrebuilt();
    downloaded = true;
  } catch (e) {
    console.warn('external engines: release download unavailable:', String(e?.message || e).slice(0, 200));
  }

  missing = missingArtifacts();
  const locallyBuilt = [];
  if (missing.length) {
    const dotnet = findDotnet();
    if (dotnet) {
      console.log(`external engines: building locally with dotnet ${dotnet.version}: ${missing.join(', ')}`);
      for (const project of DOTNET_PROJECTS) {
        if (!missing.includes(project.artifact)) continue;
        try {
          publishWithDotnet(project, dotnet);
          locallyBuilt.push(project.artifact);
          console.log('external engines: built', project.artifact);
        } catch (e) {
          console.warn(`external engines: local build failed for ${project.artifact}:`, String(e?.message || e).slice(0, 240));
        }
      }
    } else if (!downloaded) {
      console.warn('external engines: dotnet SDK not on PATH — cannot build missing engines locally');
    }
  }

  missing = missingArtifacts();
  if (missing.length) {
    console.warn(`external engines: incomplete (missing ${missing.join(', ')}); continuing in degraded mode`);
    return;
  }
  await fsp.writeFile(marker, JSON.stringify({
    url: CONFIG.externalEnginesUrl,
    at: new Date().toISOString(),
    source: locallyBuilt.length ? 'local-dotnet' : 'release',
    locallyBuilt,
  }), 'utf8');
  console.log('external engines: ready at', BIN_ROOT);
}

const invokedDirectly = process.argv[1]
  && path.resolve(process.argv[1]).toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase();
if (invokedDirectly) {
  main().catch((e) => {
    console.warn('external engines: unavailable (degraded mode):', String(e?.message || e).slice(0, 200));
  });
}
