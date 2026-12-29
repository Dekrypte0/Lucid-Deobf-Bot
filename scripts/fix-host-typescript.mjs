/**
 * fix-host-typescript.mjs — container boot repair (v2.42.0).
 *
 * This Pterodactyl egg boots the bot through the GLOBAL ts-node CLI
 * (`ts-node /home/container/<MAIN_FILE>`). On this host the global
 * `typescript` install under /usr/local/lib/node_modules is broken (its
 * module namespace carries no `ts.sys`), so ts-node crashes in readConfig
 * before any bot code runs. This postinstall step:
 *   1. probes the global typescript the way ts-node would resolve it;
 *   2. if broken or absent, runs `npm install -g typescript@<ver>` (best
 *      effort, quiet, 120s cap) to replace it;
 *   3. re-probes and reports honestly. Local bots (repo-local boots) are
 *      unaffected — this only matters on the ts-node egg.
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';

const GLOBAL_TS_DIR = '/usr/local/lib/node_modules/typescript';
const VERSION = '5.5.4';

// Linux-only container repair: never mutate the global npm tree on Windows /
// macOS, and never reach the network when the host is explicitly offline.
if (process.platform !== 'linux') {
  console.log(`[fix-host-ts] ${process.platform} host — Pterodactyl global ts-node repair is Linux-only; skipping`);
  process.exit(0);
}
if (process.env.BYPASSX_SKIP_HOST_TS === '1') {
  console.log('[fix-host-ts] BYPASSX_SKIP_HOST_TS=1 — skipping global typescript repair');
  process.exit(0);
}

function probeGlobalTs() {
  if (!fs.existsSync(GLOBAL_TS_DIR)) return { ok: false, why: 'global typescript missing' };
  try {
    const req = createRequire(path$join(GLOBAL_TS_DIR, 'noop.js'));
    const ts = req('typescript');
    if (!ts || typeof ts !== 'object' || !ts.sys || typeof ts.transpileModule !== 'function') {
      return { ok: false, why: `global typescript broken (sys=${!!(ts && ts.sys)})` };
    }
    return { ok: true, version: ts.version };
  } catch (e) {
    return { ok: false, why: `global typescript unresolvable: ${String(e.message || e).slice(0, 80)}` };
  }
}

function path$join(p) { return p; } // createRequire takes a filename — keep it explicit

const first = probeGlobalTs();
if (first.ok) {
  console.log(`[fix-host-ts] global typescript ok (${first.version}) — nothing to do`);
  process.exit(0);
}
if (process.env.BYPASSX_DEOBF_NO_NETWORK === '1' || process.env.NO_NETWORK === '1' || process.env.LUCID_OFFLINE === '1') {
  console.log(`[fix-host-ts] ${first.why} — offline mode, skipping npm install -g typescript@${VERSION}`);
  process.exit(0);
}
console.log(`[fix-host-ts] ${first.why} — attempting npm install -g typescript@${VERSION}`);
const r = spawnSync('npm', ['install', '-g', `typescript@${VERSION}`, '--no-audit', '--no-fund', '--silent'], {
  encoding: 'utf8', timeout: 120_000,
});
const after = probeGlobalTs();
if (after.ok) {
  console.log(`[fix-host-ts] global typescript repaired (${after.version})`);
} else {
  console.log(`[fix-host-ts] still broken after repair attempt (${after.why}) — ts-node boots will fail until the egg's global npm env is fixed`);
  process.exit(0); // best effort: never break the repo-local install
}
