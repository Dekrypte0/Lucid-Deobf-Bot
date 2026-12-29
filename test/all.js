/**
 * Unit test runner — executes every offline suite in sequence.
 * (test/run.js remains the manual sample harness: node test/run.js <files>)
 *
 * Run: npm test
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

const SUITES = [
  { name: 'engine-core.js' },   // engine layer v0.13.0: fixpoint + LCG crack + RPO deflat + envelope payloads (v2.37.0)
  { name: 'static-peel.js' },    // unconditional no-walls fallback (v1.7.0)
  { name: 'harvest-chunks.js' }, // load()-chunk capture + Roblox env shaping (v1.8.0)
  { name: 'confirm-gate.js' },   // L3 confirm gate (the "confirm cancels" regression)
  { name: 'owner-guard.js' },    // L1/L2/L4/L5 + DB fallback + eval harness jail
  { name: 'dashboard.js' },      // dashboard routes, brute-force guard, DB protection
  { name: 'v2-smoke.js' },       // every Components V2 reply builder serializes
  { name: 'chunk-paste.js' },    // pastefy chunking round-trips
  { name: 'links.js' },          // url detection / normalization / SSRF guards
  { name: 'get.js', timeoutMs: 120_000 },  // .get — script-from-behind-the-web (v2.32.0, rebuilt v2.39.0)
  { name: 'env-sanity.js' },     // jail exploit floor + detection catalog + unparser alignment (v2.12.0)
  { name: 'setprefix.js' }, // owner setprefix + '.' default + readable finalize (v2.20.0)
  { name: 'antitamper.js', timeoutMs: 180_000 }, // AntiTamper V2: catalog + neutralizer + env layers + sanity gate + escalation E2E (v2.15.0)
  { name: 'luau-shim.js' },      // Luau shim: compound assigns + if-expressions (v1.6.0)
  { name: 'vm-lift.js', timeoutMs: 300_000 },        // VM devirtualization engine (v1.9.0) + CHECK*-lite branch comments (v2.13.0)
  { name: 'prometheus-deep.js', timeoutMs: 300_000 }, // Prometheus deep static pass — behavioral decoder undo (v2.13.0)
  { name: 'luraph-ext.js', timeoutMs: 300_000 }, // vendored v15 full-source lift (v2.1.0)
  { name: 'layers.js', timeoutMs: 420_000 },     // multi-layer peel loop + readability (v2.4.0)
  { name: 'luraph14.js', timeoutMs: 420_000 },   // Luraph v14 runtime-state devirtualizer (v2.6.0)
  { name: 'deobf-ack.js', timeoutMs: 120_000 },  // .deobf mention-status + background delivery (v2.7.1)
  { name: 'final-scan-fixes.js', timeoutMs: 120_000 }, // utf8-safe conversion + pool reconstruction (v2.8.0)
  { name: 'jte-lift.js', timeoutMs: 120_000 },  // jte bytecode-lift adapter — graceful absence + sniffing (v2.14.0)
  { name: 'service-commands.js', timeoutMs: 300_000 }, // per-service commands + environment logger (v2.8.0)
  { name: 'thirdparty-samples.js', timeoutMs: 420_000 }, // leaked-corpus regression floor + 25ms techniques (v2.10.0)
  { name: 'luraph14-wire.js', timeoutMs: 180_000 }, // v14.7 base85+LZMA wire unwrap + static pool (v2.19.0)
  { name: 'xfuscator.js', timeoutMs: 180_000 },   // Xfuscator v1/v2 builds + .obf command delivery (v2.20.0)
  { name: 'notable.js' },                          // notable-string classifier (v2.25.0, rebuilt v2.39.0)
  { name: 'envlog.js', timeoutMs: 120_000 },       // evidence store + envlog events + self-guard gates (rebuilt v2.39.0)
  { name: 'envlog-runtime.js', timeoutMs: 420_000 }, // MEGA archive Environment Logger runtime port (v2.41.0) — bundling, probe, stream reassembly, real gemini fixtures
  { name: 'luraph-fingerprint.js' },               // 42-dim Luraph version fingerprint extractor + real-corpus library (v2.41.0, parked intel)
  { name: 'luraph152.js', timeoutMs: 420_000 },    // vendored Luraph v15.2 full pipeline (wadaw) + Path2D antitamper reconstruction (v2.42.0)
  { name: 'ported.js' },                           // OmniDBF bridge contract — graceful absence (v2.24.0, rebuilt v2.39.0)
  { name: 'container-upgrades.js', timeoutMs: 120_000 }, // native runtimes + native 5.3 jail + bytecode disasm + dual-grammar verify (v2.39.0)
  { name: 'corpus.js', timeoutMs: 300_000 },       // real-world sample corpus regression floor (v2.26.0, rebuilt v2.39.0)
  { name: 'luraph-lord.js', timeoutMs: 420_000 },  // vendored Nexus 14.x–15.2 engine: VM capture + static lift (v2.39.0 — the user-directed Luraph engine)
  // v2.40.0 — MEGA lua-deobfuscator-bot archive harvest:
  { name: 'mega-detect.js' },                      // detection families mined from the archive, verified on real samples
  { name: 'mega-engines.js', timeoutMs: 300_000 }, // vendored Centurion 26.2 VM-IR unpacker + Fulcrum static engine (vendor/mega)
  { name: 'mega-groundtruth.js', timeoutMs: 1_200_000 }, // real Luraph ground-truth pairs 14.8 / 14.9 / 15.1-checksum / 15.2 through the lord engine (4 heavy lifts)
  // v2.43.0 — vendored Aero lanes: Luraph-Logger V2 + v15.1 compat rubric gate + Fulcrum Python fallback:
  { name: 'aero-lanes.js', timeoutMs: 600_000 },
];

let failed = 0;
for (const suite of SUITES) {
  const res = spawnSync(process.execPath, [path.join(here, suite.name)], {
    stdio: 'inherit',
    timeout: suite.timeoutMs || 120_000,
  });
  if (res.status !== 0) {
    console.error(`\n✗ suite failed: ${suite.name}`);
    failed += 1;
  }
}
if (failed) {
  console.error(`\n${failed} suite(s) failed`);
  process.exit(1);
}
console.error('\nall suites passed');
