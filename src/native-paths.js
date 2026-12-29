/**
 * Cross-platform resolution for vendored native tools.
 *
 * The repo ships Linux binaries (bin/luau, vendor/luau/luau-ast, ...), and
 * scripts/prepare-aero-runtime.mjs places Windows .exe builds next to them
 * from vendor/aero/_rt/*.xz on Windows. Callers should use resolveBin()
 * instead of hardcoding `path.join(dir, 'luau')`.
 */
import fs from 'node:fs';
import path from 'node:path';

const WIN = process.platform === 'win32';

/** Candidate paths for a tool name, native platform preference first. */
export function binCandidates(dir, name) {
  const plain = path.join(dir, name);
  const exe = path.join(dir, `${name}.exe`);
  return WIN ? [exe, plain] : [plain, exe];
}

/** First existing candidate, or the preferred path when none exists yet. */
export function resolveBin(dir, name) {
  const candidates = binCandidates(dir, name);
  for (const p of candidates) {
    try { if (fs.existsSync(p)) return p; } catch { /* next */ }
  }
  return candidates[0];
}

/** True when any variant of the tool exists and is non-empty. */
export function hasBin(dir, name) {
  for (const p of binCandidates(dir, name)) {
    try {
      const st = fs.statSync(p);
      if (st.isFile() && st.size > 0) return true;
    } catch { /* next */ }
  }
  return false;
}
