/**
 * Vendored Python tooling bridge (v2.33.0 harness lift era).
 *
 * Locates the Python interpreter + the repo's vendor tree so adapter modules
 * (harness-lift, fulcrum, ported families) can drive offline Python lifters.
 * Everything is discovery-only — a missing tool is an honest `null`, never a
 * crash: callers gate on the has*() probes before engaging.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SRC_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(SRC_DIR, '..');
export const VENDOR_ROOT = path.join(REPO_ROOT, 'vendor');

let pythonCache = null;
let pythonProbed = false;

/**
 * Probe one candidate launcher. Resolves the real sys.executable path so a
 * `py -3` shim or a symlink still yields a directly-spawnable interpreter.
 * Returns the executable path, or null when it is not a working Python 3.
 */
function probePython(cmd, prefix = []) {
  try {
    const r = spawnSync(cmd, [...prefix, '-c', 'import sys; print(sys.version_info[0]); print(sys.executable)'], {
      encoding: 'utf8', timeout: 6000, windowsHide: true,
    });
    if (r.status !== 0 || r.error) return null;
    const lines = String(r.stdout || '').trim().split(/\r?\n/);
    if (lines[0] !== '3') return null;
    const exe = lines[1] && fs.existsSync(lines[1]) ? lines[1] : cmd;
    return exe;
  } catch { return null; }
}

/** Find a runnable Python 3 interpreter: explicit override, shipped portable build, PATH, common fallbacks. */
export function findPython() {
  if (pythonProbed) return pythonCache;
  pythonProbed = true;
  const win = process.platform === 'win32';
  const candidates = [];
  // Explicit host override (documented escape hatch for unusual deployments).
  const override = process.env.LUCID_PYTHON || process.env.PYTHON;
  if (override) candidates.push([override, []]);
  // v2.42.0 — the shipped portable CPython (vendor/python) wins first so the
  // vendored Luraph v15.2 pipeline (vendor/luraph152) runs on hosts that have
  // no system python3 at all (Pterodactyl node images). Zip extraction
  // flattened the bin/python3 symlink into a 10-byte "python3.12" text file,
  // so probe the versioned binary too (and skip it on Windows - it is ELF).
  if (!win) {
    try {
      const binDir = path.join(VENDOR_ROOT, 'python', 'bin');
      for (const name of ['python3', 'python', 'python3.12']) {
        const vendored = path.join(binDir, name);
        if (isRunnableBinary(vendored)) candidates.push([vendored, []]);
      }
      if (fs.existsSync(binDir)) {
        for (const name of fs.readdirSync(binDir)) {
          if (/^python3(?:\.\d+)?$/.test(name)) candidates.push([path.join(binDir, name), []]);
        }
      }
    } catch { /* vendor probe failed */ }
  }
  // PATH launchers: direct spawn resolves *.exe on Windows; `py -3` covers
  // the Windows Python launcher when no `python` alias is on PATH.
  if (win) {
    candidates.push(['python', []], ['py', ['-3']], ['python3', []]);
  } else {
    candidates.push(['python3', []], ['python', []]);
    try {
      const which = spawnSync('sh', ['-c', 'command -v python3 python 2>/dev/null'], { encoding: 'utf8', timeout: 4000 });
      if (which.status === 0) {
        for (const p of String(which.stdout || '').split('\n').filter(Boolean)) candidates.push([p.trim(), []]);
      }
    } catch { /* PATH probe failed */ }
    candidates.push(
      ['/usr/bin/python3', []], ['/usr/local/bin/python3', []], ['/home/z/.venv/bin/python3', []],
    );
  }
  for (const [cmd, prefix] of candidates) {
    const exe = probePython(cmd, prefix);
    if (exe) {
      pythonCache = exe;
      return exe;
    }
  }
  pythonCache = null;
  return null;
}

/** True when path exists and is executable (>0 bytes). */
export function isRunnableBinary(p) {
  try {
    const st = fs.statSync(p);
    return st.isFile() && st.size > 0;
  } catch { return false; }
}

/** True when a vendor subdirectory exists and is non-empty. */
export function hasVendorDir(name) {
  try {
    const d = path.join(VENDOR_ROOT, name);
    return fs.existsSync(d) && fs.readdirSync(d).length > 0;
  } catch { return false; }
}

export function vendorPath(...parts) { return path.join(VENDOR_ROOT, ...parts); }
