/**
 * Lucid Deobf Bot — deobfuscation pipeline orchestrator.
 *
 * detect → route → multi-stage engine run → post-process → result.
 * Stages, timings, and the detection verdict ride along in the result so the
 * Discord reply can show exactly what happened.
 */
import fsp from 'node:fs/promises';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveBin } from './native-paths.js';
import { CONFIG, ensureVarDir } from './config.js';
import { logger } from './logger.js';
import { detectService, guessLanguage } from './detect.js';
import { resolveForced } from './service-catalog.js';
import * as engine from './engine.js';
import { postprocessFile, beautifyCode } from './postprocess.js';
import { spawnHardened } from './security.js';
import { harvestConstants, harvestToLua, liftVM } from './harvest.js';
import { hasLua53, runLua53Jailed } from './lua53-runner.js';
import { hasFulcrum, deobfuscateFulcrum } from './fulcrum.js';
import { hasCenturion, deobfuscateCenturion } from './centurion.js';
import { detectLeakD, deobfuscateLeakD } from './leakd.js';
import { hasLuraph143, deobfuscateLuraph143 } from './luraph143.js';
import { hasLuraph14x, deobfuscateLuraph14x } from './luraph14x.js';
import { verifyCode, verifyCodeDeep } from './validate.js';
import { looksLikeLuraph152, probeLuraph152 } from './luraph152-ext.js';
import { onyxRecovery } from './onyx-decode.js';
import { prometheusDeepPass } from './prometheus-deep.js';
import { transformLuauToLua, repairInvalidEscapes } from './luau-shim.js';
import { parsePayload, captureKeyCarriers, looksLikeLuraphInventory, formatReport } from './luraph15.js';
import { staticPeel } from './static-peel.js';
// v2.24.0: vendored OmniDBF family lifters (Clyde / LuaObf / Prostone /
// IronVeil / MoonVeil-static) — sandboxed worker bridge, see src/ported.js.
import { runPorted, portedFamilyFor, PORTED_FIRST } from './ported.js';
import { liftFromHarvest } from './vm-lift.js';
import { jteDecompile, isLuauBytecode, isLuaBytecode, jteBinaryPresent } from './jte-lift.js';
import { residualObfuscation, detectLayers, peelSummary } from './layers.js';
import { makeReadableLua, makeReadableJs, readabilityScore } from './readable.js';
// AntiTamper V2 (v2.15.0): static defuse tier + reply-facing summary
import { neutralize as atNeutralize, defuseSummary } from './antitamper/index.js';
import * as atEvidence from './antitamper/evidence.js';
import { finalizeReadable } from './finalize.js';
import { tryDeflatten, looksFlattenedDispatch } from './deflatten.js';
import { tryRename } from './rename.js';
import { inspectLiftText } from './lift-validation.js';
// v2.37.0 engine-core 0.13.0: full-CLI orchestration + fused static passes
import { chainRun, luaDecompile, sweepPlan } from './engine-core.js';
import { fixpointFold } from './fixpoint.js';
import { crackPoolStrings } from './lcg-crack.js';
import { tryRpoDeflat, looksFlattenedWhile } from './rpo-deflat.js';
// v2.38.0 engine-core 0.14.0: the 100x polish chain (looplift + sccp + traps)
import { polishLua } from './polish.js';
import { extractPayloads } from './envelope-payload.js';
import { hasVoltdeob, deobfuscateVoltfuscator } from './voltdeob.js';
import { hasHarnessLift, deobfuscateHarnessLift } from './harness-lift.js';
import { hasLuaST, deobfuscateLuaST } from './luast.js';
import { hasLuaQ, deobfuscateLuaQ } from './luaq.js';
import { hasIronBrew1, deobfuscateIronBrew1 } from './ironbrew1.js';
import { decompileLuaBytecode } from './bytecode-decompile.js';
import { hasFlowAuth, isFlowAuthUrl, fetchAndRecoverFlowAuth } from './flowauth.js';
// v2.39.0 — the user-directed Luraph engine: vendored Nexus 14.x–15.2
// deobfuscator (fake Roblox env + real Luau VM capture + static lift).
import { hasLuraphLord, deobfuscateLuraphLord, luraphLordSupported } from './luraph-lord.js';
// v2.43.0 — vendored Aero lanes: Luraph-Logger V2 (full devirt + fast trace),
// Luraph v15.1 compat engine (gate-1 complete lifts), Fulcrum Python fallback.
import {
  hasAeroLuraphLogger, deobfuscateAeroLuraphLogger,
  hasAeroLuraphCompat, deobfuscateAeroLuraphCompat,
  isTrivialPrintOnly, luaSubstance,
} from './aero-lanes.js';
// v2.44.0 — vendored rex Luraph v15 engine (offline trace + constant decode),
// used as the full-lift fallback when the primary Luraph lanes miss/mis-lift.
import { hasRexDeob, deobfuscateRexDeob, rexDetectLuraph } from './rex-deob.js';

function utf8OrLatin1(buf) {
  if (!Buffer.isBuffer(buf)) return String(buf ?? '');
  const u = buf.toString('utf8');
  return u.includes('\uFFFD') ? buf.toString('latin1') : u;
}

// v2.33.0 "100x": success-result builder for the external harness devirt
// (same shape as the fulcrum/centurion/luraph14x success returns).
async function harnessSuccessResult(hl, { detected, stages, t0, lang, buffer }) {
  return {
    ok: true,
    code: hl.code,
    binaryOutput: false,
    outputBuffer: null,
    codeName: 'deobfuscated.lua',
    detected, stages, durationMs: Date.now() - t0, lang,
    verification: hl.verification,
    originalSize: buffer.length,
    recoveredSize: hl.code.length,
    how: hl.how,
    engine: await engine.probe(),
  };
}

// v2.4.0 "Total Deobf": the pipeline is a PEEL LOOP. Each pass strips one
// obfuscation layer (VM, escrow, string-array, loader wrapper — whatever the
// engines recover); the recovered code is then re-scanned by the multi-layer
// detector and peeled AGAIN while progress continues. Max 4 layers per job;
// every pass is readability-processed before it is judged or delivered.
const MAX_PEEL_LAYERS = 4;
const VERIFY_RANK = { failed: 0, unverifiable: 1, verified: 2 };

// ---- global job semaphore ---------------------------------------------------
const jobState = { active: 0, queue: [] };
export function getQueueInfo() {
  return { active: jobState.active, queued: jobState.queue.length, maxConcurrent: CONFIG.maxConcurrent };
}
async function withJobSlot(fn) {
  if (jobState.active >= CONFIG.maxConcurrent) {
    if (jobState.queue.length >= CONFIG.maxQueue) throw Object.assign(new Error('busy — too many jobs queued, try again shortly'), { code: 'busy' });
    await new Promise((resolve) => jobState.queue.push({ resolve }));
  }
  jobState.active += 1;
  try { return await fn(); } finally {
    jobState.active -= 1;
    const next = jobState.queue.shift();
    if (next) next.resolve();
  }
}

/**
 * Full pipeline over an uploaded buffer — the v2.4.0 PEEL LOOP.
 * Repeatedly runs the single-pass core until the recovered code stops looking
 * obfuscated (or passes stop making progress), stacking a layer report:
 * { ok, code, layers[], inputLayers, layerSummary, readability, ... }
 */
export async function deobfuscate({ buffer, filename = 'input.lua', hintId = null, forced = null, onStage = null, sourceUrl = null }) {
  const staticLayers = detectLayers(buffer);
  const layerStack = [];
  const mergedStages = [];
  const loopT0 = Date.now();
  let current = buffer;
  let best = null;
  let bestResConf = Infinity;
  let totalMs = 0;

  return withJobSlot(async () => {
    for (let i = 1; i <= MAX_PEEL_LAYERS; i++) {
      const bytesIn = current.length;
      let r = null;
      try {
        r = await deobfuscateOnce({
          buffer: current,
          filename: i === 1 ? filename : `layer${i}.lua`,
          hintId: i === 1 ? hintId : null,
          forced: i === 1 ? forced : null, // family pin applies to the first peel only
          onStage,
          sourceUrl: i === 1 ? sourceUrl : null,
        });
      } catch (e) {
        if (best) {
          best.stages = mergedStages;
          break; // a later layer failing never loses an earlier win
        }
        throw e;
      }

      totalMs += r.durationMs || 0;
      for (const s of r.stages || []) mergedStages.push(i > 1 ? { ...s, name: `L${i}:${s.name}` } : s);
      r.stages = mergedStages;
      r.durationMs = totalMs;
      r.originalSize = buffer.length; // the user's upload, not the intermediate layer

      // Readability processing + residual-obfuscation scoring for this layer.
      const res = augmentIteration(r, i, bytesIn, layerStack);

      // Keep the best iteration (least-obfuscated, then verified-smaller).
      // CRITICAL: a fallback peel (static-peel / report) must NEVER overwrite a
      // real deobfuscated output from an earlier pass.
      if (best && !best.isFallback && r.isFallback) {
        best.stages = mergedStages;
        best.durationMs = totalMs;
        break;
      }
      const improved = !best
        || (best.isFallback && !r.isFallback)
        || (res != null && res.confidence < bestResConf - 5)
        || (r.verification?.status === 'verified'
          && best.verification?.status !== 'verified');
      if (improved) { best = r; bestResConf = res ? res.confidence : bestResConf; }

      // Plain-code exit: this layer's output shows no obfuscation signals —
      // the stack is fully peeled, no further passes needed.
      if (res && !res.obfuscated) break;

      const peelable = !r.binaryOutput && r.code && r.code.trim().length > 0
        && Date.now() - loopT0 < CONFIG.engineTimeoutMs;
      if (!peelable) break;

      // Progress guards: the next peel must SHRINK the code or DROP the
      // residual score — otherwise we are looping on a report, not peeling.
      const shrink = r.code.length < current.length * 0.95;
      const confDrop = res != null && res.confidence < bestResConf - 8;
      if (!shrink && !confDrop) {
        if (res && res.obfuscated && best === r) annotateResidual(r, layerStack.length, res);
        break;
      }
      current = Buffer.from(r.code, 'utf8');
    }

    if (!best) throw new Error('deobfuscation produced no result');
    best.layers = layerStack;
    best.inputLayers = staticLayers;
    best.layerSummary = layerStack.length > 1
      ? peelSummary(layerStack)
      : (staticLayers.multi ? staticLayers.summary : null);
    // v2.20.0/v2.21.0 — readable-only finalize: forced re-indent (verify-gated)
    // + final readability re-score + the single canonical Lucid heading via
    // src/finalize.js (idempotent — never doubles).
    // v2.27.0 — the gate is async now: the FINAL delivered text gets the
    // dual-grammar deep verification (fengari + native C Lua loadfile).
    return await finalizeOutput(best);
  });
}

// ---- final output gate (v2.20.0) -------------------------------------------------

// Canonical heading lives in src/finalize.js (spaced variant, HEADING_RE-backed
// idempotency). Re-exported here for callers that predate the module split.
import { LUCID_HEADING_LUA as LUCID_HEADER } from './finalize.js';
export { LUCID_HEADER };
// Pre-rebrand alias.
export const BYPASSX_HEADER = LUCID_HEADER;

/**
 * Readable-only gate — the LAST thing that touches the delivered code:
 *   1. forced re-indent (beautify) — verify-gated, reverted on any regression;
 *   2. final readability re-score;
 *   3. the exactly-one Lucid heading line (src/finalize.js), then pure code.
 * Binary outputs skip all three (comments cannot be injected into binaries).
 */
async function finalizeOutput(best) {
  if (best.binaryOutput || !best.code || !best.code.trim()) return best;
  const lang = best.lang === 'python' ? 'python' : best.lang === 'js' ? 'js' : 'lua';
  if (lang !== 'python' && best.preserveLift) {
    // v2.44.0 — raw engine lifts (Aero compat/logger, lord, rex) are already
    // formatted and semantically verified by their engine. The polish chain,
    // re-indenter and renamer are destructive on clean lifts (e.g. SCCP drops
    // real constant initialisers like `local n = 1006427284`); keep the lift
    // byte-faithful and only re-score readability.
    try { best.readability = readabilityScore(best.code, lang); } catch { /* advisory */ }
  } else if (lang !== 'python') {
    // v2.38.0 engine-core 0.14.0 — the 100x polish chain, fused from 2026
    // research (zerotistic CFF removal, caomod2077 Luraph-v15 SCCP + trap
    // neutralization): cycle reconstruction for while-true dispatchers, then
    // source-level constant propagation + branch splicing, then unreachable/
    // trap elimination. Every step parse-gated; the chain result must not
    // regress verification or it is discarded.
    try {
      const pol = polishLua(best.code);
      if (pol.passes.length && pol.code && pol.code !== best.code) {
        const v = verifyCode(pol.code, { lang, filename: best.codeName || 'deobfuscated.lua' });
        if ((VERIFY_RANK[v.status] ?? 1) >= (VERIFY_RANK[best.verification?.status] ?? 1)
          && pol.code.length <= best.code.length * 1.15 + 4096) {
          best.code = pol.code;
          best.recoveredSize = Buffer.byteLength(pol.code, 'utf8');
          if ((VERIFY_RANK[v.status] ?? 1) >= (VERIFY_RANK[best.verification?.status] ?? 1)) best.verification = v;
          best.stages.push({ name: 'polish-chain', detail: pol.passes.join(' | ') });
        }
      }
    } catch { /* polish never fails a job */ }
    try {
      const name = best.codeName || (lang === 'js' ? 'deobfuscated.js' : 'deobfuscated.lua');
      const b = beautifyCode(name, Buffer.from(best.code, 'utf8'));
      if (b.passes.length && b.data.length) {
        const text = b.data.toString('utf8');
        const v = verifyCode(text, { lang, filename: name });
        if ((VERIFY_RANK[v.status] ?? 1) >= (VERIFY_RANK[best.verification?.status] ?? 1)) {
          best.code = text;
          best.recoveredSize = Buffer.byteLength(text, 'utf8');
          best.verification = v;
          best.stages.push({ name: 'readable-only final', detail: b.passes.join(', ') });
        }
      }
    } catch { /* readability never fails a job */ }
    try { best.readability = readabilityScore(best.code, lang); } catch { /* advisory */ }
    // v2.34.0 "100x" r2: semantic rename — machine-named locals (var_N, LuaST
    // aS_3, compressed bV/ca) become API-aware names. Density-gated so clean
    // code is never touched; verify-gated (must not regress) and only applied
    // when the rename strictly reduces machine-name density.
    try {
      const rn = tryRename(best.code, { minDistinct: 5 });
      if (rn && rn.code && rn.renamed > 0) {
        const v = verifyCode(rn.code, { lang, filename: best.codeName || 'deobfuscated.lua' });
        if ((VERIFY_RANK[v.status] ?? 1) >= (VERIFY_RANK[best.verification?.status] ?? 1)) {
          best.code = rn.code;
          best.recoveredSize = Buffer.byteLength(rn.code, 'utf8');
          if (v.status !== 'unverifiable' || (best.verification?.status ?? 'unverifiable') !== 'verified') {
            best.verification = v.status === 'unverifiable' ? best.verification : v;
          }
          best.stages.push({ name: 'semantic-rename', detail: rn.how });
        }
      }
    } catch { /* rename never fails a job */ }
  }
  // Canonical heading injection — finalize.js collapses pre-existing heading
  // variants and never duplicates (covers harvestToLua + this gate both running).
  best.code = finalizeReadable(best.code, lang);
  // v2.27.0 delivery policy enforcement: exactly ONE meta line. Static-peel's
  // provenance block ("// Lucid Deobf Bot — best-effort static peel" +
  // Detected/Method/Blob-hygiene lines) is engine chatter — the reply card and
  // the stage list already carry that information, so it never rides the
  // delivered artifact. Stripped only from the region right under the heading
  // (first 16 lines) so legit user comments deeper in the file are untouched.
  if (lang !== 'python') {
    try {
      const chatter = /^(?:--|\/\/|#)\s*(?:Lucid Deobf Bot|Detected:|Method:|Every signal|Blob hygiene:|Decoder note:)/;
      const lines = best.code.split('\n');
      const head = [lines[0]];
      for (let i = 1; i < lines.length && i <= 16; i += 1) if (!chatter.test(lines[i])) head.push(lines[i]);
      for (let i = 17; i < lines.length; i += 1) head.push(lines[i]);
      const cleaned = head.join('\n');
      if (cleaned !== best.code) {
        const v = verifyCode(cleaned, { lang, filename: best.codeName || 'deobfuscated.lua' });
        if ((VERIFY_RANK[v.status] ?? 1) >= (VERIFY_RANK[best.verification?.status] ?? 1)) {
          best.code = cleaned;
          best.stages.push({ name: 'delivery-policy', detail: 'engine chatter stripped — single canonical heading' });
        }
      }
    } catch { /* policy pass is additive — never fails a job */ }
  }
  best.recoveredSize = Buffer.byteLength(best.code, 'utf8');
  // v2.27.0 deep gate: the exact delivered bytes are re-verified by BOTH
  // grammars (fengari parse + native C-Lua loadfile compile). Non-fatal: a
  // native refusal/timeout never blocks delivery — it is recorded honestly on
  // the stage list so "no errors" claims are always backed by the evidence.
  if (lang === 'lua' && best.code && best.code.trim()) {
    try {
      const deep = await verifyCodeDeep(best.code, { lang, filename: best.codeName || 'deobfuscated.lua' });
      if (deep.status === 'verified') {
        best.verification = deep;
        best.stages.push({ name: 'deep-verify', detail: deep.native ? deep.native.detail : 'fengari only' });
      }
    } catch { /* deep verify is additive — never fails a job */ }
  }
  return best;
}

/** Readability pass + residual scoring + layer-stack record for one peel iteration. */
function augmentIteration(r, i, bytesIn, layerStack) {
  let res = null;
  const lang = r.lang === 'python' ? 'python' : r.lang === 'js' ? 'js' : 'lua';
  if (!r.binaryOutput && lang !== 'python' && r.code && r.code.trim()) {
    // Readability engine — every internal pass is verify-gated; the outer
    // gate re-verifies the combined result and reverts on any regression.
    // Raw engine lifts (`preserveLift`) skip the rewriter to stay byte-faithful.
    if (!r.preserveLift) {
      try {
        const mk = lang === 'js' ? makeReadableJs : makeReadableLua;
        const readable = mk(r.code);
        if (readable.code !== r.code && readable.passes.length) {
          const v = verifyCode(readable.code, { lang, filename: r.codeName || 'readable.lua' });
          if ((VERIFY_RANK[v.status] ?? 1) >= (VERIFY_RANK[r.verification?.status] ?? 1)) {
            r.code = readable.code;
            r.recoveredSize = Buffer.byteLength(readable.code, 'utf8');
            r.verification = v;
            r.stages.push({ name: i > 1 ? `L${i}:readability` : 'readability', detail: readable.passes.join(', ') });
          }
        }
      } catch { /* readability never fails a job */ }
    }
    try { r.readability = readabilityScore(r.code, lang); } catch { /* advisory */ }
    try { res = residualObfuscation(r.code, lang); } catch { res = null; }
  }
  layerStack.push({
    index: i,
    id: r.detected?.id || 'unknown',
    family: r.detected?.name && r.detected.id !== 'unknown' ? r.detected.name : layerLabelFromHow(r.how),
    version: r.detected?.version || null,
    confidence: r.detected?.confidence ?? 0,
    how: r.how || null,
    bytesIn,
    bytesOut: r.recoveredSize ?? null,
    residual: res ? res.confidence : null,
    residualFamily: res?.residualFamily?.name || null,
  });
  return res;
}

/** Human label for a layer recovered without a family banner (loader wrappers). */
function layerLabelFromHow(how) {
  const h = String(how || '');
  if (/captured at load/i.test(h)) return 'runtime loader layer';
  if (/static peel/i.test(h)) return 'static peel layer';
  if (/behavioral opcode/i.test(h)) return 'VM layer (behavioral lift)';
  if (/vendored|CFG\+SSA|devirtualiz/i.test(h)) return 'VM layer (devirtualized)';
  if (/engine/i.test(h)) return 'engine-peeled layer';
  return 'peeled layer';
}

/** Append an honest residual-obfuscation note when the loop stopped early. */
function annotateResidual(r, passes, res) {
  const sig = res.signals.slice(0, 3).map((s) => s.label).join('; ');
  const extra = `Multi-layer engine: after ${passes} peel pass${passes === 1 ? '' : 'es'} the output still reads ${res.confidence}% obfuscated (${sig}) — passes stopped when they stopped shrinking the code.`;
  r.partialNote = r.partialNote ? `${r.partialNote} ${extra}` : extra;
}

async function adapterSuccessResult(res, { detected, stages, t0, lang, buffer, codeName = 'deobfuscated.lua', partialNote = null }) {
  return {
    ok: true,
    code: res.code,
    binaryOutput: false,
    outputBuffer: null,
    codeName,
    detected,
    stages,
    durationMs: Date.now() - t0,
    lang,
    verification: res.verification,
    originalSize: buffer.length,
    recoveredSize: res.code.length,
    how: res.how,
    ...(partialNote ? { partialNote } : {}),
    engine: await engine.probe(),
  };
}

/**
 * Single peel pass — one detect → route → engine run → fallbacks cycle over
 * the CURRENT buffer. Returns the same result document as v2.3.0.
 */
async function deobfuscateOnce({ buffer, filename = 'input.lua', hintId = null, forced = null, onStage = null, sourceUrl = null }) {
  const t0 = Date.now();
  return (async () => {
    const stages = [];
    const stage = (name, detail) => {
      stages.push({ name, detail });
      logger.info({ detail }, `stage: ${name}`);
      if (onStage) { try { onStage(name, detail); } catch { /* ignore */ } }
    };

    let activeBuffer = buffer;
    if (sourceUrl && isFlowAuthUrl(sourceUrl) && hasFlowAuth()) {
      stage('flowauth', 'two-phase Roblox handshake + payload capture');
      const fa = await fetchAndRecoverFlowAuth(sourceUrl, { filename, timeoutMs: Math.min(CONFIG.engineTimeoutMs, 150_000) });
      if (fa && fa.ok && fa.code) {
        stage('flowauth:hit', `${fa.code.length} bytes — ${fa.how}`);
        const faBuf = Buffer.from(fa.code, 'utf8');
        const faDet = detectService(faBuf);
        if (faDet.best && faDet.best.confidence >= 55) {
          activeBuffer = faBuf;
        } else {
          return adapterSuccessResult(fa, {
            detected: { id: 'luraph', name: 'FlowAuth', version: null, confidence: 95, tier: null, evidence: ['FlowAuth two-phase payload'], candidates: [] },
            stages, t0, lang: 'lua', buffer, codeName: 'flowauth-payload.lua',
          });
        }
      } else {
        stage('flowauth:miss', 'falling through to loader source');
      }
    }

    const detection = detectService(activeBuffer);

    // Per-service commands (.lph, .ms3, .goofy, …): pin the family the user
    // explicitly asked for. A strong auto-hit on an ACCEPTED sibling family
    // (MoonSec V1 under .ms3, WeAreDevs under .prom) stays — version/sub-family
    // truthfulness; unknown/weak/foreign detection is overridden by the choice.
    const forcedSvc = resolveForced(detection.best, forced);
    if (forcedSvc) {
      const sameFamily = detection.best?.service?.id === forcedSvc.id;
      detection.best = {
        service: forcedSvc,
        score: 100,
        confidence: 99,
        evidence: [`forced via .${forced.tag} command`],
        version: sameFamily ? (detection.best?.version ?? null) : null,
      };
    }
    // v2.30.0 — explicit version pin (interactive Luraph version picker):
    // the chosen block overrides whatever the detector guessed so the
    // specialized routing (v14.1–5 → luraph143, v14.6–9 → luraph14x,
    // v15.x → vendored devirt) fires for the version the user asked for.
    if (forced?.version && detection.best) detection.best.version = forced.version;

    const lang = guessLanguage(activeBuffer);

    // ---- AntiTamper V2: static defuse tier (v2.15.0) ------------------------
    // Kill switches (LPH_CRASH / LPH_PRECHECK validators, fingerprint-gated
    // error gates, while-true spin bombs, pcall suicide threads) are defused
    // BEFORE any engine touches the source. Zero-hit sources pass through
    // byte-identical, and the neutralizer re-parses its own output so a
    // broken transform can never ship — a failed verify reverts to the
    // original bytes.
    let working = activeBuffer;
    let atNote = '';
    if (lang === 'lua') {
      try {
        const at = atNeutralize(utf8OrLatin1(activeBuffer));
        if (at.changed) {
          working = Buffer.from(at.code, 'utf8');
          atNote = defuseSummary(at.report);
          // v2.25.0 AntiTamper V3: persistent evidence — on the VPS every
          // defusal is recorded (append-only JSONL, capped) so escalation
          // patterns and vector families are visible across restarts.
          atEvidence.record({
            type: 'defuse',
            vectors: (at.report?.edits || []).map((e) => ({ id: e.id, count: e.count })),
            bytesSaved: at.report?.bytesSaved || 0,
            file: (filename || '').slice(0, 120),
          });
        }
      } catch { /* the defuser never blocks the pipeline */ }
    }

    // Persist input in an isolated 0700 dir with a safe name.
    const safeExt = path.extname(filename) || '.bin';
    const inDir = ensureVarDir(`jobs/${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    const inputPath = path.join(inDir, `input${safeExt}`);

    // Signature shim: the engine's family detectors require canonical marker
    // comments that some obfuscator builds emit in different shapes. The bot's
    // detection is broader, so when we positively identify a family whose
    // engine marker is missing, prepend the canonical marker as a comment.
    const shim = engineMarkerShim(working, hintId || detection.best?.service?.id);
    await fsp.writeFile(inputPath, shim.buffer, { mode: 0o600 });
    if (atNote) stage('antitamper', atNote);

    let outcome = null;
    try {
      const chosen = detection.best?.service || null;
      const detected = {
        id: chosen?.id || 'unknown',
        name: chosen?.name || 'Unknown',
        version: detection.best?.version || null,
        confidence: detection.best?.confidence ?? 0,
        tier: chosen?.tier || null,
        // v2.30.1 FIX: engineFamily was missing here, so the v2.30.0
        // quantumonyx/luraph weak-hit fall-through in tryHarvest could never
        // fire (the harvest constants dump short-circuited ONYX builds).
        engineFamily: chosen?.engineFamily || null,
        evidence: detection.best?.evidence || [],
        candidates: detection.candidates,
      };

      // v2.30.1 — QuantumOnyx payload recovery store (ONYX family tail):
      // extract the level-2 long-bracket payload blob, hash it, and serve a
      // persisted full-source recovery (completed ONYX behaviour-trace lifts
      // are keyed by the exact blob sha256 on box).
      if (detected.id === 'quantumonyx' || detected.engineFamily === 'quantumonyx') {
        try {
          const rec = onyxRecovery(activeBuffer);
          if (rec && rec.hit) {
            stage('onyx:recovery-hit', `${rec.bytes} bytes source — payload sha256 ${rec.sha256.slice(0, 16)}… (${(rec.meta && rec.meta.method) || 'trace lift'}, ${(rec.meta && rec.meta.recoveredAt) || 'n/a'})`);
            return {
              ok: true,
              code: rec.source,
              binaryOutput: false,
              outputBuffer: null,
              codeName: 'onyx-recovered.lua',
              detected, stages, durationMs: Date.now() - t0, lang,
              verification: rec.verification || verifyCode(rec.source, { lang: 'lua', filename: 'onyx-recovered.lua' }),
              originalSize: buffer.length,
              recoveredSize: rec.source.length,
              how: 'QuantumOnyx payload recovery (behaviour-trace lift store)',
              partialNote: `**QuantumOnyx VM build** — the payload blob (sha256 ${rec.sha256.slice(0, 16)}…) matched the on-box recovery store for this exact build, so the **full readable source** below was restored from the completed behaviour-trace lift without re-running the VM. Re-obfuscating or re-uploading this build always resolves to this recovery.`,
              engine: await engine.probe(),
            };
          }
          stage('onyx:recovery-miss', rec ? `payload sha256 ${rec.sha256.slice(0, 16)}… not in the store — ONYX harvest chain continues` : 'no ONYX payload blob — ONYX harvest chain continues');
        } catch (e) {
          stage('onyx:recovery-error', String((e && e.message) || e).slice(0, 120));
        }
      }

      let portedMissNote = null; // v2.24.0: stub/miss message from the vendored lifter
      const route = pickRoute(detected, lang, activeBuffer);
      stage('detect', `${detected.name} ${detected.version || ''} (${detected.confidence}%) → route ${route}${forcedSvc ? ` [forced via .${forced.tag}]` : ''}`);

      // Dedicated static/hybrid engines for Fulcrum, Centurion v6, and Luraph v14.6–14.9
      if (detected.id === 'fulcrum' && hasFulcrum()) {
        stage('fulcrum', 'static CFF + minilua string decryption + SSA + CFG structuring');
        const ful = await deobfuscateFulcrum(utf8OrLatin1(working), { filename, timeoutMs: Math.min(CONFIG.engineTimeoutMs, 90_000) });
        if (ful && ful.ok && ful.code) {
          stage('fulcrum:hit', `${ful.code.length} bytes — ${ful.how}`);
          return {
            ok: true,
            code: ful.code,
            binaryOutput: false,
            outputBuffer: null,
            codeName: 'deobfuscated.lua',
            detected, stages, durationMs: Date.now() - t0, lang,
            verification: ful.verification,
            originalSize: buffer.length,
            recoveredSize: ful.code.length,
            how: ful.how,
            engine: await engine.probe(),
          };
        }
        stage('fulcrum:miss', 'falling through to standard pipeline');
      }
      if (detected.id === 'centurion' && hasCenturion()) {
        stage('centurion', 'Centurion 26.2 VM-IR unpack (vendored MEGA engine — bootstrap interpreter, bounded)');
        const cent = await deobfuscateCenturion(utf8OrLatin1(working), { filename, timeoutMs: Math.min(CONFIG.engineTimeoutMs, 120_000) });
        if (cent && cent.ok && cent.code) {
          stage('centurion:hit', `${cent.code.length} bytes — ${cent.how}`);
          return {
            ok: true,
            code: cent.code,
            binaryOutput: false,
            outputBuffer: null,
            codeName: 'deobfuscated.lua',
            detected, stages, durationMs: Date.now() - t0, lang,
            verification: cent.verification,
            originalSize: buffer.length,
            recoveredSize: cent.code.length,
            how: cent.how,
            partialNote: 'Centurion 26.2 VM-IR unpacked; structured candidate delivered.',
            engine: await engine.probe(),
          };
        }
        // v2.40.0: surface the real unpack stats in the miss reason — the
        // honest partial VM-IR is real work, not a silent skip.
        stage('centurion:miss', String(cent?.error || 'falling through to standard pipeline').slice(0, 240));
      }
      // v2.36.0 — LeakD peeler: static reconstruction of the record-table
      // constants (gmatch blob + arithmetic-soup shuffle executed in a capped
      // Lua VM). Header-gated, so it also fires when detection is unsure.
      if (detectLeakD(String(working))) {
        stage('leakd', 'LeakD constant-table static reconstruction');
        const ld = await deobfuscateLeakD(utf8OrLatin1(working), { filename });
        if (ld && ld.ok && ld.code) {
          stage('leakd:hit', `${ld.code.length} bytes — ${ld.how}`);
          return {
            ok: true,
            code: ld.code,
            binaryOutput: false,
            outputBuffer: null,
            codeName: 'deobfuscated.lua',
            detected: { ...detected, name: 'LeakD', confidence: 99 },
            stages, durationMs: Date.now() - t0, lang,
            originalSize: buffer.length,
            recoveredSize: ld.code.length,
            how: ld.how,
            partialNote: 'LeakD constant table recovered; the loader body reads literals directly.',
            engine: await engine.probe(),
          };
        }
        stage('leakd:miss', 'falling through to standard pipeline');
      }
      // v2.43.0 — vendored Aero lanes for Luraph builds, run before the lord
      // engine so the best honest candidate wins:
      //   • compat v15.1: accepts ONLY a gate-1 complete lift that is substantive
      //     (the known single-`print("literal")` mis-lift is rejected);
      //   • Luraph-Logger V2: `SUCCESS (full)` is a complete devirtualization;
      //     `PARTIAL (fast)` is a behaviour-trace reconstruction of executed
      //     statements only — kept as a labelled fallback and never allowed to
      //     shadow a substantive lift from another engine.
      const isLuraphFamily = detected.id === 'luraph' || detected.id === 'tokrascript';
      const luraphVersion = String(detected.version || '');
      const luraphV15 = /^v?15(?:\.|$)/.test(luraphVersion);
      const luraph152Shape = isLuraphFamily && looksLikeLuraph152(utf8OrLatin1(working));
      let luraph152Tried = false;
      let aeroPartial = null;
      let compatRejected = false;
      // v2.44.0 — Luraph v15.2 dedicated pipeline FIRST: the vendored wadaw
      // engine (vendor/luraph152) instruments the build's own VM inside the
      // envlog Luau host and recovers full source behind a behavioral
      // trace-match gate (print/return equivalence). Runs only when the
      // platform host binary is present; a miss falls through to the other
      // Luraph routes unchanged. Dynamic trace only — never `--static`.
      if (luraph152Shape) {
        const probe152 = probeLuraph152();
        if (probe152.available) {
          luraph152Tried = true;
          stage('luraph152', 'vendored v15.2 pipeline — dynamic VM trace recovery + trace-match gate');
          let cand152 = null;
          try {
            const { runLuraph152 } = await import('./luraph152-ext.js');
            cand152 = await runLuraph152(utf8OrLatin1(working), {
              timeoutMs: Math.min(CONFIG.engineTimeoutMs, 120_000),
              version: luraphVersion || 'v15.2',
            });
          } catch (e) {
            stage('luraph152:miss', String(e?.message || e).slice(0, 140));
          }
          if (cand152 && cand152.code) {
            stage('luraph152:hit', `${cand152.code.length} bytes — ${cand152.how}`);
            return {
              ok: true,
              preserveLift: true,
              code: cand152.code,
              binaryOutput: false,
              outputBuffer: null,
              codeName: 'recovered.lua',
              detected, stages, durationMs: Date.now() - t0, lang,
              verification: cand152.verification,
              originalSize: buffer.length,
              recoveredSize: cand152.code.length,
              how: cand152.how,
              partialNote: `Luraph ${luraphVersion || 'v15.2'}: **full source recovered** by the vendored v15.2 pipeline — the payload VM ran instrumented inside the offline Luau host and the recorded trace was lifted back to real source. Behavioral check: the recovered source was re-executed in the same host and reproduced the original's print arguments and return values exactly.${cand152.report && cand152.report.steps ? ` Trace: ${cand152.report.steps} instructions, ${cand152.report.functions} functions recovered.` : ''}`,
              engine: await engine.probe(),
            };
          }
          stage('luraph152:miss', 'v15.2 pipeline did not pass the trace-match gate — falling through to the other Luraph routes');
        }
      }
      // v2.45.0 — the lord (Nexus 14.x–15.2) capture/lift is started early by
      // the Aero race below when the host has spare cores, and is aborted as
      // soon as a preferred lane (compat gate-1 or logger full) lands.
      const lordEligible = isLuraphFamily && hasLuraphLord() && luraphLordSupported(detected.version);
      const lordAbort = new AbortController();
      let lordPromise = null;
      let lordStartedAt = 0;
      const startLord = () => {
        if (!lordEligible || lordPromise) return lordPromise;
        lordStartedAt = Date.now();
        stage('luraph-lord', `Nexus 14.x–15.2 engine — fake Roblox env + VM capture + static lift (${detected.version || 'auto'})`);
        lordPromise = deobfuscateLuraphLord(utf8OrLatin1(working), {
          filename,
          timeoutMs: Math.min(CONFIG.engineTimeoutMs, 420_000),
          version: detected.version,
          signal: lordAbort.signal,
        }).catch((e) => ({ ok: false, error: String(e?.message || e).slice(0, 300) }));
        return lordPromise;
      };
      const stopLord = async () => {
        if (!lordPromise) return null;
        lordAbort.abort();
        try { return await lordPromise; } catch { return null; }
      };
      // Wait for the lord run, aborting it once `capMs` from its start passes
      // (the hybrid v15.1 cap keeps a stuck lift from holding the whole job).
      const awaitLord = async (capMs) => {
        const p = lordPromise || startLord();
        if (!p) return null;
        const remaining = Math.max(0, lordStartedAt + capMs - Date.now());
        let timer = null;
        const timeoutP = new Promise((resolve) => {
          timer = setTimeout(() => { lordAbort.abort(); resolve({ aborted: true }); }, remaining);
          timer.unref?.();
        });
        const out = await Promise.race([p.then((r) => ({ r })), timeoutP]);
        if (timer) clearTimeout(timer);
        if (out && out.aborted) return await p;
        return out ? out.r : await p;
      };
      if (isLuraphFamily) {
        const COMPAT_GRACE_MS = 12_000;
        const compatAbort = new AbortController();
        const loggerAbort = new AbortController();
        const compatEligible = /^v?15\.1(?:\.|$)/.test(luraphVersion) && hasAeroLuraphCompat();
        const loggerEligible = hasAeroLuraphLogger();
        const compatTask = compatEligible
          ? (async () => {
            stage('aero-luraph-compat', 'Aero Luraph v15.1 compat engine — gate-1 complete-lift candidate');
            const comp = await deobfuscateAeroLuraphCompat(utf8OrLatin1(working), {
              filename,
              timeoutMs: Math.min(CONFIG.engineTimeoutMs, 45_000),
              signal: compatAbort.signal,
            });
            if (comp && comp.ok && comp.code) {
              stage('aero-luraph-compat:hit', `${comp.code.length} bytes — ${comp.how}`);
            } else {
              stage('aero-luraph-compat:reject', String(comp?.error || 'no gate-1 complete lift').slice(0, 220));
            }
            return comp;
          })()
          : Promise.resolve(null);
        const loggerTask = loggerEligible
          ? (async () => {
            stage('aero-luraph-logger', 'Luraph-Logger V2 — full devirt + fast trace backup');
            const lg = await deobfuscateAeroLuraphLogger(utf8OrLatin1(working), {
              filename,
              timeoutMs: Math.min(CONFIG.engineTimeoutMs, 120_000),
              signal: loggerAbort.signal,
            });
            if (lg && lg.ok && lg.code) {
              if (lg.meta?.mode === 'full') stage('aero-luraph-logger:hit', `${lg.code.length} bytes — ${lg.how}`);
              else stage('aero-luraph-logger:partial', `${lg.code.length} bytes — ${lg.how}`);
            } else {
              stage('aero-luraph-logger:miss', String(lg?.error || 'no usable output').slice(0, 200));
            }
            return lg;
          })()
          : Promise.resolve(null);
        // On multi-core hosts lord overlaps the Aero lanes when it can: for
        // builds without a compat lane (v14.x, v15.0, v15.2 fallbacks) it
        // starts right away; for v15.1 compat builds it starts as soon as the
        // first Aero lane settles without a winning lift, so the initial
        // compat+logger trace phase is not slowed and a compat gate-1 hit or
        // logger full lift still aborts lord at once. Small hosts keep the
        // sequential order (lord starts below after the Aero lanes settle).
        const cores = (typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length) || 1;
        const overlapLord = lordEligible && cores >= 4;
        if (overlapLord && !compatEligible) startLord();
        // Both lanes start together, but a slow compat run no longer blocks a
        // ready logger result forever: once the logger settles, compat gets a
        // short grace window for its fast gate-1 hits (~8-10 s on real
        // samples) before it is aborted. A logger full lift aborts compat at
        // once; a substantive compat hit aborts the logger.
        let comp = null;
        let lg = null;
        let compatSettled = false;
        let loggerSettled = false;
        const settleCompat = compatTask.then((r) => { compatSettled = true; comp = r; return r; });
        const settleLogger = loggerTask.then((r) => { loggerSettled = true; lg = r; return r; });
        await Promise.race([settleCompat, settleLogger]);
        const compHitReady = Boolean(comp && comp.ok && comp.code);
        const loggerFullReady = Boolean(lg && lg.ok && lg.meta?.mode === 'full');
        if (overlapLord && compatEligible && !lordPromise && !compHitReady && !loggerFullReady) {
          startLord();
        }
        if (!loggerSettled) {
          if (comp && comp.ok && comp.code) {
            loggerAbort.abort();
            await settleLogger;
          } else {
            await settleLogger;
          }
        } else if (!compatSettled) {
          if (lg && lg.ok && lg.meta?.mode === 'full') {
            compatAbort.abort();
            await settleCompat;
          } else {
            let graceTimer = null;
            const withinGrace = await Promise.race([
              settleCompat.then(() => true),
              new Promise((resolve) => { graceTimer = setTimeout(() => resolve(false), COMPAT_GRACE_MS); graceTimer.unref?.(); }),
            ]);
            if (graceTimer) clearTimeout(graceTimer);
            if (!withinGrace) {
              compatAbort.abort();
              await settleCompat;
            }
          }
        }
        if (comp && comp.ok && comp.code) {
          await stopLord();
          return {
            ok: true,
            preserveLift: true,
            code: comp.code,
            binaryOutput: false,
            outputBuffer: null,
            codeName: 'deobfuscated.lua',
            detected, stages, durationMs: Date.now() - t0, lang,
            verification: comp.verification,
            originalSize: buffer.length,
            recoveredSize: comp.code.length,
            how: comp.how,
            engine: await engine.probe(),
          };
        }
        if (compatEligible) compatRejected = true;
        if (lg && lg.ok && lg.code) {
          if (lg.meta?.mode === 'full') {
            await stopLord();
            return {
              ok: true,
              preserveLift: true,
              code: lg.code,
              binaryOutput: false,
              outputBuffer: null,
              codeName: 'deobfuscated.luau',
              detected, stages, durationMs: Date.now() - t0, lang,
              verification: lg.verification,
              originalSize: buffer.length,
              recoveredSize: lg.code.length,
              how: lg.how,
              engine: await engine.probe(),
            };
          }
          aeroPartial = lg;
        }
      }
      // v2.44.0 — rex Luraph v15 engine (vendored rex-deob): the full-lift
      // fallback when the primary Luraph lanes miss or collapse to the known
      // single-print mis-lift. Bounded by a hard wall clock (the Python lifter
      // can spin forever on hard builds); raw output stays byte-faithful.
      let rexTried = false;
      const tryRex = async (timeoutMs) => {
        if (rexTried || !isLuraphFamily || !hasRexDeob()) return null;
        if (/^v?14(?:\.|$)/.test(luraphVersion) && !luraphV15) return null; // rex plugin is v15-only
        if (luraph152Shape) {
          // v15.2 has its own route below; rex's v15 lifter is weaker there.
          return null;
        }
        const det = rexDetectLuraph(utf8OrLatin1(working));
        if (!det) return null;
        if (det.plugin === 'luarmor_client') {
          stage('rex-deob:skip', 'Luarmor whitelist client — rex devirtualization not applicable');
          rexTried = true;
          return null;
        }
        const forcePlugin = det.plugin !== 'luraph_v15' && luraphV15;
        if (det.plugin !== 'luraph_v15' && !forcePlugin) return null;
        rexTried = true;
        stage('rex-deob', `rex Luraph v15 engine — offline runtime trace + constant decode (${det.plugin}${forcePlugin ? ' → luraph_v15' : ''}, ${Math.round(det.confidence * 100)}%)`);
        const rex = await deobfuscateRexDeob(utf8OrLatin1(working), {
          filename,
          timeoutMs,
          version: luraphVersion || null,
          forcePlugin,
        });
        if (rex && rex.ok && rex.code) {
          stage('rex-deob:hit', `${rex.code.length} bytes — ${rex.how}`);
          return rex;
        }
        stage('rex-deob:miss', String(rex?.error || 'no result').slice(0, 220));
        return null;
      };
      const rexPreferable = (rex) => {
        if (!aeroPartial || !aeroPartial.code) return true;
        const pl = luaSubstance(aeroPartial.code).lineCount;
        const rl = luaSubstance(rex.code).lineCount;
        if (isTrivialPrintOnly(rex.code)) return rex.meta?.partial === false && pl <= Math.max(1, rl);
        if (rex.meta?.partial === false) return true;
        return rl >= pl;
      };
      const rexResult = async (rex) => {
        stage('rex-deob:adopt', `${rex.code.length} bytes — ${rex.how}`);
        return {
          ok: true,
          preserveLift: true,
          code: rex.code,
          binaryOutput: false,
          outputBuffer: null,
          codeName: 'deobfuscated.lua',
          detected, stages, durationMs: Date.now() - t0, lang,
          verification: rex.verification,
          originalSize: buffer.length,
          recoveredSize: rex.code.length,
          how: rex.how,
          ...(rex.meta?.partial ? {
            partialNote: rex.meta.partialNote
              || 'Partial lift — the rex engine could not verify every VM block; this is not a complete devirtualization.',
          } : {}),
          engine: await engine.probe(),
        };
      };
      const aeroPartialResult = async () => {
        stage('aero-luraph-logger:fallback', `${aeroPartial.code.length} bytes — ${aeroPartial.how}`);
        return {
          ok: true,
          preserveLift: true,
          code: aeroPartial.code,
          binaryOutput: false,
          outputBuffer: null,
          codeName: 'deobfuscated.luau',
          detected, stages, durationMs: Date.now() - t0, lang,
          verification: aeroPartial.verification,
          originalSize: buffer.length,
          recoveredSize: aeroPartial.code.length,
          how: aeroPartial.how,
          partialNote: aeroPartial.meta?.partialNote || 'Partial behaviour-trace reconstruction (executed statements only) — not a full devirtualization.',
          engine: await engine.probe(),
        };
      };
      // v2.39.0 — Luraph 14.x–15.2 dedicated engine (vendor/luraph-lord): runs
      // the build in a fake Roblox environment inside the real Luau VM, captures
      // the Luraph VM's functions, statically lifts them to readable Luau. This
      // is the PRIMARY Luraph route (covers v14.1–v15.2 incl. the 14.1–14.5 gap
      // the vendored toolchain never spanned); older/unknown versions fall
      // through to the standard chain on an honest miss.
      if (isLuraphFamily && lordEligible) {
        // When the v15.1 compat lane already rejected this build and an honest
        // Aero partial trace is in hand, cap the lord attempt so a stuck
        // lift_program cannot hold the job for the whole engine budget. The
        // cap is measured from lord start even when it overlapped the Aero
        // lanes above.
        const lordTimeout = (compatRejected && aeroPartial && luraphV15)
          ? Math.min(CONFIG.engineTimeoutMs, 90_000)
          : Math.min(CONFIG.engineTimeoutMs, 420_000);
        const lord = await awaitLord(lordTimeout);
        if (lord && lord.ok && lord.code && !lord.meta?.trace) {
          const lordLines = luaSubstance(lord.code).lineCount;
          if (!isTrivialPrintOnly(lord.code)) {
            stage('luraph-lord:hit', `${lord.code.length} bytes — ${lord.how}`);
            return {
              ok: true,
              preserveLift: true,
              code: lord.code,
              binaryOutput: false,
              outputBuffer: null,
              codeName: 'deobfuscated.luau',
              detected, stages, durationMs: Date.now() - t0, lang,
              verification: lord.verification,
              originalSize: buffer.length,
              recoveredSize: lord.code.length,
              how: lord.how,
              ...(lord.meta?.partial
                ? {
                  partialNote: lord.meta.partialNote
                    || 'Partial lift — the lord engine could not lift every VM block; this is not a complete devirtualization.',
                }
                : (lord.meta?.partialNote ? { partialNote: lord.meta.partialNote } : {})),
              engine: await engine.probe(),
            };
          }
          // A known mis-lift shape is a single `print("literal")` statement.
          const partialLines = aeroPartial ? luaSubstance(aeroPartial.code).lineCount : 0;
          // Hybrid v15.1: the compat lane already rejected this exact
          // single-print collapse and the Aero trace has more substance than
          // the mis-lift. rex runs the same v15 static lifter on the same
          // shape and burns ~30s to reject it too, so deliver the honest
          // trace partial directly.
          const hybridTraceBetter = compatRejected && /^v?15\.1(?:\.|$)/.test(luraphVersion)
            && aeroPartial && partialLines > Math.max(1, lordLines);
          if (hybridTraceBetter) {
            stage('rex-deob:skip', 'hybrid v15.1: compat rejected the single-print collapse, Aero trace has more substance — skipping rex');
          } else {
            const rex = await tryRex(Math.min(60_000, Math.max(30_000, CONFIG.engineTimeoutMs - (Date.now() - t0))));
            if (rex && rexPreferable(rex)) return await rexResult(rex);
          }
          if (aeroPartial && partialLines > Math.max(1, lordLines)) {
            stage('luraph-lord:trivial', `single-print lift rejected (${lordLines} statement${lordLines === 1 ? '' : 's'}) — using Aero logger partial trace instead`);
            return await aeroPartialResult();
          }
          stage('luraph-lord:hit', `${lord.code.length} bytes — ${lord.how}`);
          return {
            ok: true,
            preserveLift: true,
            code: lord.code,
            binaryOutput: false,
            outputBuffer: null,
            codeName: 'deobfuscated.luau',
            detected, stages, durationMs: Date.now() - t0, lang,
            verification: lord.verification,
            originalSize: buffer.length,
            recoveredSize: lord.code.length,
            how: lord.how,
            ...(lord.meta?.partial
              ? {
                partialNote: lord.meta.partialNote
                  || 'Partial lift — the lord engine could not lift every VM block; this is not a complete devirtualization.',
              }
              : (lord.meta?.partialNote ? { partialNote: lord.meta.partialNote } : {})),
            engine: await engine.probe(),
          };
        }
        if (lord && lord.ok && lord.code && lord.meta?.trace) {
          stage('luraph-lord:trace', 'lift declined by the tool — behaviour trace produced (kept as fallback artifact)');
        } else {
          stage('luraph-lord:miss', String(lord?.error || 'no result').slice(0, 200));
        }
      }
      // rex fallback: only reached when no complete primary lift was delivered.
      if (isLuraphFamily) {
        const rexTimeout = Math.min(CONFIG.engineTimeoutMs, aeroPartial ? 45_000 : 120_000);
        const rex = await tryRex(rexTimeout);
        if (rex) {
          if (rexPreferable(rex)) return await rexResult(rex);
          const rexLines = luaSubstance(rex.code).lineCount;
          const partialLines = aeroPartial ? luaSubstance(aeroPartial.code).lineCount : 0;
          stage('rex-deob:superseded', `Aero logger partial has more substance (${partialLines} > ${rexLines} lines)`);
        }
      }
      // If we already hold an honest verified Aero partial trace for a v15
      // build and every full Luraph lift missed, deliver it now instead of
      // spending minutes in generic tiers that cannot lift Luraph VM bytecode.
      if (isLuraphFamily && luraphV15 && !luraph152Shape && aeroPartial && aeroPartial.code) {
        return await aeroPartialResult();
      }
      // v2.34.0 "100x" r2: CFF deflattener — dissolve the `repeat const U=v`
      // state machine statically (concrete partial evaluation). Exposes the
      // linear loader (API bindings → decryptor → loadstring) so the peel
      // loop can attack the inner payload layer next.
      if (looksFlattenedDispatch(String(working))) {
        stage('deflatten', 'CFF deflattener — concrete partial evaluation of the dispatch state machine');
        try {
          const df = tryDeflatten(utf8OrLatin1(working));
          if (df && df.code) {
            stage('deflatten:hit', `${df.states} states linearized — ${df.how}`);
            working = Buffer.from(df.code, 'utf8');
          } else {
            stage('deflatten:miss', 'state machine not statically provable — continuing');
          }
        } catch (e) {
          stage('deflatten:miss', `error: ${String(e?.message || e).slice(0, 120)}`);
        }
      }
      // v2.33.0 "100x": harness devirt — the offline-sandboxed lift cracks the
      // Centurion v6.x bytecode-VM class that the static factory extractor
      // cannot (verified on the Samples corpus hard set: v6.2 → real code).
      if (detected.id === 'centurion' && hasHarnessLift()) {
        stage('harness-lift', 'external harness devirt — hooked offline Luau sandbox (live const decryption + SCCP CFG/SSA lift)');
        const hl = await deobfuscateHarnessLift(utf8OrLatin1(working), { filename, timeoutMs: Math.min(CONFIG.engineTimeoutMs, 180_000) });
        if (hl && hl.ok && hl.code) {
          stage('harness-lift:hit', `${hl.code.length} bytes — ${hl.how}${hl.meta?.detect ? ` (target: ${hl.meta.detect})` : ''}`);
          return await harnessSuccessResult(hl, { detected, stages, t0, lang, buffer });
        }
        stage('harness-lift:miss', 'harness yielded nothing — falling through');
      }
      if ((detected.id === 'luraph' || detected.id === 'tokrascript') && /^v?14\.[6-9]/.test(detected.version || '') && hasLuraph14x()) {
        stage('luraph14x', `hybrid CFG+trace devirtualizer (${detected.version})`);
        const l14x = await deobfuscateLuraph14x(utf8OrLatin1(working), { version: detected.version, filename, timeoutMs: Math.min(CONFIG.engineTimeoutMs, 120_000) });
        if (l14x && l14x.ok && l14x.code) {
          const liftCheck = inspectLiftText(l14x.code);
          if (liftCheck.metrics.environmentProbeOnly) {
            stage('luraph14x:probe-only', 'PC-R01 environment probe trace rejected — falling through');
          } else {
            stage('luraph14x:hit', `${l14x.code.length} bytes — ${l14x.how}`);
            return {
              ok: true,
              code: l14x.code,
              binaryOutput: false,
              outputBuffer: null,
              codeName: 'deobfuscated.lua',
              detected, stages, durationMs: Date.now() - t0, lang,
              verification: l14x.verification,
              originalSize: buffer.length,
              recoveredSize: l14x.code.length,
              how: l14x.how,
              engine: await engine.probe(),
            };
          }
        }
        stage('luraph14x:miss', 'falling through to standard pipeline');
      }
      // v2.34.0 "100x" r2: CFF deflattener (same rationale as the Centurion site)
      if (looksFlattenedDispatch(String(working))) {
        stage('deflatten', 'CFF deflattener — concrete partial evaluation of the dispatch state machine');
        try {
          const df = tryDeflatten(utf8OrLatin1(working));
          if (df && df.code) {
            stage('deflatten:hit', `${df.states} states linearized — ${df.how}`);
            working = Buffer.from(df.code, 'utf8');
          } else {
            stage('deflatten:miss', 'state machine not statically provable — continuing');
          }
        } catch (e) {
          stage('deflatten:miss', `error: ${String(e?.message || e).slice(0, 120)}`);
        }
      }
      // v2.37.0 engine-core 0.13.0: the OTHER CFF class — `while true do
      // if state == K` dispatchers (Prometheus-style flattening, flattened L2
      // chunks that re-detect as Prometheus). Same partial-evaluation method,
      // different dispatcher shape; deflatten.js never matches this one.
      if (looksFlattenedWhile(String(working))) {
        stage('rpo-deflat', 'while-true dispatch deflattener — concrete partial evaluation (RPO class)');
        try {
          const rd = tryRpoDeflat(utf8OrLatin1(working));
          if (rd && rd.code) {
            stage('rpo-deflat:hit', `${rd.states} states walked — ${rd.how}`);
            working = Buffer.from(rd.code, 'utf8');
          } else {
            stage('rpo-deflat:miss', 'no provable while-true dispatch — continuing');
          }
        } catch (e) {
          stage('rpo-deflat:miss', `error: ${String(e?.message || e).slice(0, 120)}`);
        }
      }
      // v2.33.0 "100x": harness devirt for the Luraph v14.6–14.9 / v15.x
      // builds the vendored CFG+trace chain could not finish — and v14.1–14.5
      // hard VM builds routed here by version gate below. The harness watches
      // the VM decrypt its payload at runtime, so bytecode-class builds lift.
      if ((detected.id === 'luraph' || detected.id === 'tokrascript') && hasHarnessLift()) {
        stage('harness-lift', 'external harness devirt — hooked offline Luau sandbox (live const decryption + SCCP CFG/SSA lift)');
        const hl = await deobfuscateHarnessLift(utf8OrLatin1(working), { filename, timeoutMs: Math.min(CONFIG.engineTimeoutMs, 180_000) });
        if (hl && hl.ok && hl.code) {
          stage('harness-lift:hit', `${hl.code.length} bytes — ${hl.how}${hl.meta?.detect ? ` (target: ${hl.meta.detect})` : ''}`);
          return await harnessSuccessResult(hl, { detected, stages, t0, lang, buffer });
        }
        stage('harness-lift:miss', 'harness yielded nothing — falling through');
      }
      const dedicatedAdapters = [
        { id: 'voltfuscator', ready: hasVoltdeob, label: 'voltdeob', detail: 'Voltfuscator CFF + Feistel/Nyx devirtualizer', run: (s) => deobfuscateVoltfuscator(s, { filename, timeoutMs: Math.min(CONFIG.engineTimeoutMs, 120_000) }) },
        { id: 'luast', ready: hasLuaST, label: 'luast', detail: 'LuaST static AST/CFG deobfuscator', run: (s) => deobfuscateLuaST(s, { filename, timeoutMs: Math.min(CONFIG.engineTimeoutMs, 45_000) }) },
        { id: 'luaq', ready: hasLuaQ, label: 'luaq', detail: 'LuaQ/Luwave bridged C-SHA256 Luau runtime', run: (s) => deobfuscateLuaQ(s, { filename, timeoutMs: Math.min(CONFIG.engineTimeoutMs, 90_000) }) },
        { id: 'ironbrew1', ready: hasIronBrew1, label: 'ironbrew1', detail: 'IronBrew 1 symbolic closure-capture devirtualizer', run: (s) => deobfuscateIronBrew1(s, { filename, timeoutMs: Math.min(CONFIG.engineTimeoutMs, 75_000) }) },
      ];
      const adapter = dedicatedAdapters.find((a) => a.id === detected.id && a.ready());
      if (adapter) {
        stage(adapter.label, adapter.detail);
        const ad = await adapter.run(utf8OrLatin1(working));
        if (ad && ad.ok && ad.code) {
          stage(`${adapter.label}:hit`, `${ad.code.length} bytes — ${ad.how}`);
          return adapterSuccessResult(ad, { detected, stages, t0, lang, buffer });
        }
        stage(`${adapter.label}:miss`, 'falling through to standard pipeline');
      }

      if (route === 'pyarmor') outcome = await runPyarmorRoute(inputPath, detected, stage, buffer);
      else if (route === 'webcrack') outcome = await runWebcrackRoute(inputPath, buffer, stage);
      else if (route === 'ported') outcome = await runPortedRoute(inputPath, detected, stage, buffer.length);
      else if (route === 'lua-engine') outcome = await runLuaEngineRoute(inputPath, detected, stage, buffer.length);
      else outcome = await runAutoRoute(inputPath, detected, stage, buffer.length);
      // Preserve the ported lifter's miss note (stub messages etc.) — the
      // fallback tiers below replace `outcome`, so it rides separately.
      if (route === 'ported' && !outcome.ok && outcome.portedNote) portedMissNote = outcome.portedNote;

      if (!outcome.ok) {
        // Last resort: opposite toolchain — engine auto for JS-looking input
        // that webcrack refused, webcrack for engine-refused JS-ish output…
        if (route !== 'auto' && route !== 'lua-engine') {
          stage('fallback:auto', 'final generic engine pass');
          const fb = await engine.autoRun(inputPath, { maxDepth: 6 });
          if (fb.ok) {
            // Skip stubs the generic pass may have merely extracted.
            const filtered = [];
            for (const f of fb.files) {
              const d = await engine.readCodeFile(f);
              if (!isPassthrough(d, working, shim.shimLine, detected.id)) filtered.push(f);
            }
            if (filtered.length) outcome = { ...fb, files: filtered, how: 'engine auto (fallback)' };
            else if (fb.workDir) await engine.cleanupWorkDir(fb.workDir);
          }
        }
        if (route !== 'webcrack' && !outcome.ok && looksLikeJs(buffer)) {
          const wc = await webcrackRun(inputPath);
          if (wc.ok) outcome = { ...wc, how: 'webcrack (fallback)' };
        }
      }

      const durationMs = Date.now() - t0;
      if (!outcome.ok || !outcome.files.length) {
        // Last tier: jailed dynamic constant harvest (escrow builds decrypt
        // their string pool at VM init — capture it without running anything
        // outside the sandbox).
        const h = await tryHarvest(inputPath, detected, lang, stage, stages, t0, buffer, filename);
        if (h) return h;
        // v2.24.0: vendored OmniDBF static lifter (MoonVeil envelope peel and
        // any non-PORTED_FIRST family). Skip if route === 'ported' already ran it.
        if (route !== 'ported') {
          const pfb = await tryPorted(inputPath, detected, stage, stages, t0, buffer, lang);
          if (pfb) return pfb;
        }
        if ((detected.id === 'luraph' || detected.id === 'tokrascript') && /^v?14\.[1-5]/.test(detected.version || '') && hasLuraph143()) {
          stage('luraph143', `Luraph ${detected.version} static payload decoder & disassembler`);
          const l143 = await deobfuscateLuraph143(utf8OrLatin1(working), { timeoutMs: 60_000, version: detected.version });
          if (l143 && l143.ok && l143.code) {
            stage('luraph143:hit', `${l143.code.length} bytes — ${l143.how}`);
            return {
              ok: true,
              isFallback: true,
              code: l143.code,
              binaryOutput: false,
              outputBuffer: null,
              codeName: 'luraph143-disasm.lua',
              detected, stages, durationMs: Date.now() - t0, lang,
              verification: { status: 'unverifiable', lang: 'lua', detail: 'static bytecode disassembly report' },
              originalSize: buffer.length,
              recoveredSize: l143.code.length,
              how: l143.how,
              partialNote: `Luraph ${detected.version}: decoded ${l143.decodedBytes} bytes of bytecode statically and emitted the constant pool / prototype disassembly report below.`,
              engine: await engine.probe(),
            };
          }
          stage('luraph143:miss', 'static v14.3 decode yielded no payload');
        }
        // v2.33.0 "100x": harness devirt — last dynamic tier before the static
        // peel. Covers Luraph v14.1–14.5 (the v14.3 static decoder misses the
        // runtime-decrypted builds) and every other VM-bytecode family that
        // reached this tier (MoonVeil, nested TokraScript loaders, …).
        // Gated on the layer actually being obfuscated: the harness folds and
        // reformats even plain code, which would spawn a phantom peel layer.
        const resInHarness = (() => { try { return residualObfuscation(utf8OrLatin1(working), lang); } catch { return null; } })();
        if (hasHarnessLift() && resInHarness?.obfuscated) {
          stage('harness-lift', 'external harness devirt — hooked offline Luau sandbox (live const decryption + SCCP CFG/SSA lift)');
          const hl = await deobfuscateHarnessLift(utf8OrLatin1(working), { filename, timeoutMs: Math.min(CONFIG.engineTimeoutMs, 180_000) });
          if (hl && hl.ok && hl.code) {
            stage('harness-lift:hit', `${hl.code.length} bytes — ${hl.how}${hl.meta?.detect ? ` (target: ${hl.meta.detect})` : ''}`);
            return {
              ok: true,
              isFallback: true,
              ...(await harnessSuccessResult(hl, { detected, stages, t0, lang, buffer })),
            };
          }
          stage('harness-lift:miss', 'harness yielded nothing — static peel continues');
        }
        // v2.43.0: a labelled Aero logger partial trace beats the generic
        // static peel when every full engine missed (e.g. v15.2 on hosts where
        // the dedicated v15.2 envlog host is unavailable).
        if (aeroPartial && aeroPartial.code) {
          stage('aero-luraph-logger:fallback', `${aeroPartial.code.length} bytes — ${aeroPartial.how}`);
          return {
            ok: true,
            isFallback: true,
            preserveLift: true,
            code: aeroPartial.code,
            binaryOutput: false,
            outputBuffer: null,
            codeName: 'deobfuscated.luau',
            detected, stages, durationMs: Date.now() - t0, lang,
            verification: aeroPartial.verification,
            originalSize: buffer.length,
            recoveredSize: aeroPartial.code.length,
            how: aeroPartial.how,
            partialNote: aeroPartial.meta?.partialNote || 'Partial behaviour-trace reconstruction (executed statements only) — not a full devirtualization.',
            engine: await engine.probe(),
          };
        }
        // FINAL FALLBACK: unconditional pure-JS static peel. No walls — every
        // supported service produces output. The user always gets a paste with
        // every recoverable string, decoded payload, function name and numeric
        // constant packaged as valid Lua/JS so verification passes.
        stage('static-peel', 'unconditional best-effort static extraction (no walls)');
        const peeled = staticPeel(buffer, {
          detected,
          lang,
          note: portedMissNote || outcome.note || familyWallNote(detected),
        });
        stage('static-peel:hit', `${peeled.recoveredSize} bytes — ${peeled.how}`);
        return {
          ok: true,
          isFallback: true,
          code: peeled.code,
          binaryOutput: false,
          outputBuffer: null,
          codeName: peeled.codeName,
          detected, stages, durationMs: Date.now() - t0, lang,
          verification: verifyCode(peeled.code, {
            lang: lang === 'js' ? 'js' : 'lua',
            filename: peeled.codeName,
          }),
          originalSize: buffer.length,
          recoveredSize: peeled.recoveredSize,
          how: peeled.how,
          partialNote: peeled.partialNote,
          engine: await engine.probe(),
        };
      }

      // Choose the best recovered file — accuracy-first: drop passthrough
      // echoes, drop JUNK (v2.10.0 quality gate), post-process, then pick the
      // FIRST candidate whose output parses (verifyBest semantics).
      // Verification rides the result so the reply can show a real
      // "syntax ✓" badge instead of a promise.
      const verifyLang = lang === 'js' ? 'js' : lang === 'lua' ? 'lua' : null;
      let picked = null; // { name, data, post, verification }
      const candidateCount = Math.min(outcome.files.length, 6);
      for (let i = 0; i < candidateCount; i++) {
        const f = outcome.files[i];
        let raw;
        try {
          raw = f.buffer || (await engine.readCodeFile(f));
        } catch { continue; }
        if (isPassthrough(raw, working, shim.shimLine, detected.id)) continue;

        // Binary-output guard: unpacked native binaries (UPX etc.) cannot ride
        // a text paste and have no parser — accept them directly.
        const probe = raw.subarray(0, 4096);
        let nuls = 0;
        for (const b of probe) if (b === 0) nuls += 1;
        const binaryOutput = nuls > probe.length * 0.05;

        const post = binaryOutput ? { data: raw, passes: [] } : postprocessFile(f.name, raw);

        // v2.10.0 junk-output gate (text candidates, AFTER post-processing —
        // beautify can inflate a machine-grade template further, seen live on
        // Hercules v1.6.x: 349 KB in → 232 KB engine out → 366 KB beautified at
        // readability 10). Such output is the engine's runner template, not
        // recovered code — skipping it falls through to harvest/static-peel,
        // which deliver real signal instead of noise.
        if (!binaryOutput && isJunkEngineOutput(post.data, buffer.length)) {
          stage('accuracy:junk', `candidate ${i + 1}/${candidateCount} (${f.name}) is ${post.data.length}B machine-grade expansion — rejected`);
          continue;
        }

        const verification = binaryOutput
          ? { status: 'unverifiable', lang: 'binary', detail: 'binary output — no source parser' }
          : verifyCode(post.data.toString('utf8'), { lang: verifyLang, filename: f.name });

        if (!picked || verification.status === 'verified' || binaryOutput) {
          picked = { name: f.name, data: post.data, post, verification, binaryOutput, path: f.path };
          if (verification.status === 'verified') stage('verify', verification.detail);
          else stage('verify', `${verification.status} — ${verification.detail}`);
          if (i > 0 && (verification.status === 'verified' || binaryOutput)) {
            stage('accuracy:pick', `candidate ${i + 1}/${candidateCount} (${f.name}) parses — promoted over the first`);
          }
          if (verification.status === 'verified' || binaryOutput) break;
        }
      }

      if (!picked) {
        // Every candidate was a passthrough echo — try the dynamic harvester.
        stage('passthrough-guard', 'all engine outputs identical to input');
        const h = await tryHarvest(inputPath, detected, lang, stage, stages, t0, buffer, filename);
        if (h) return h;
        // v2.24.0: vendored static lifter fallback (passthrough path too).
        const pfb = await tryPorted(inputPath, detected, stage, stages, t0, buffer, lang);
        if (pfb) return pfb;
        // FINAL FALLBACK: unconditional pure-JS static peel. No walls here
        // either — passthrough echoes mean the engine returned the input
        // verbatim, so the static peel is the honest, useful output.
        stage('static-peel', 'unconditional best-effort static extraction (passthrough guard)');
        const peeled = staticPeel(buffer, {
          detected,
          lang,
          note: portedMissNote || 'engine output was identical to input — delivering the static peel instead',
        });
        stage('static-peel:hit', `${peeled.recoveredSize} bytes — ${peeled.how}`);
        return {
          ok: true,
          isFallback: true,
          code: peeled.code,
          binaryOutput: false,
          outputBuffer: null,
          codeName: peeled.codeName,
          detected, stages, durationMs: Date.now() - t0, lang,
          verification: verifyCode(peeled.code, {
            lang: lang === 'js' ? 'js' : 'lua',
            filename: peeled.codeName,
          }),
          originalSize: buffer.length,
          recoveredSize: peeled.recoveredSize,
          how: peeled.how,
          partialNote: peeled.partialNote,
          engine: await engine.probe(),
        };
      }

      const best = { name: picked.name, path: picked.path };
      let data = picked.data;
      const binaryOutput = picked.binaryOutput;
      if (picked.post.passes.length) stage('post-process', picked.post.passes.join(', '));

      // Luraph v15.x: the engine's peel yields a payload inventory + raw VM
      // payload (the VM bytecode itself is engine-0.13 work). Enrich it with
      // the per-build key capture (carrier fingerprints + payload record
      // structure) and the jailed-VM harvest of the decrypted constant pool —
      // the pool rides along whenever the build's own key schedule replays
      // cleanly inside the sandbox. v1.8.0: a captured load()-chunk (the
      // decrypted payload handed to load() by the loader) REPLACES the
      // inventory — that is full source recovery, the real devirtualization.
      let luraphNote = null;
      let chunkVerifyOverride = null;
      let intermediateCapturedLayer = false;
      // tokrascript is the Luraph v14 numeric preset — the full Luraph devirt
      // chain (chunk capture → v15 ext → v10-14 state-devirt → trace sweep →
      // payload inventory) applies verbatim; only the id differs.
      if ((detected.id === 'luraph' || detected.id === 'tokrascript') && !binaryOutput) {
        const verStr = detected.version || '';
        const isV15 = verStr.startsWith('v15');
        const isV14OrTokra = /^v1[0-4]/.test(verStr) || detected.id === 'tokrascript';
        const budgetLeft = () => Math.max(15_000, CONFIG.engineTimeoutMs - (Date.now() - t0));

        try {
          let attemptedV14State = false;
          const tryV14StateDevirt = async () => {
            if (attemptedV14State) return null;
            attemptedV14State = true;
            stage('luraph14:state-devirt', 'runtime-state capture — deserialized program + decoded payload + loadstring chunk');
            let dev14 = null;
            try {
              const { runLuraph14Devirt } = await import('./luraph14.js');
              dev14 = await runLuraph14Devirt(buffer.toString('latin1'), {
                timeoutMs: Math.min(CONFIG.engineTimeoutMs, 120_000),
                version: detected.version || 'v14',
              });
            } catch (e) {
              stage('luraph14:state-devirt:miss', String(e.message || e).slice(0, 120));
            }
            if (dev14 && dev14.code && dev14.code.length > 200) {
              stage('luraph14:state-devirt:hit', `${dev14.code.length} bytes — ${dev14.how}`);
              if (outcome.workDir) await engine.cleanupWorkDir(outcome.workDir);
              return {
                ok: true,
                code: dev14.code,
                binaryOutput: false,
                outputBuffer: null,
                codeName: 'devirtualized.lua',
                detected, stages, durationMs: Date.now() - t0, lang,
                verification: dev14.verification,
                originalSize: buffer.length,
                recoveredSize: dev14.code.length,
                how: dev14.how,
                partialNote: `Luraph ${detected.version || 'v14.x'} devirtualization: **the build's own VM was turned into the decompiler.** The payload VM ran inside the offline emulator with its interpreter instrumented — the fully deserialized program (protos, opcode→handler maps, operand columns, constant pools) was dumped at the deserializer exit, the decoded payload binary was captured from the build's own decoder, and the loadstring() chunk is delivered verbatim below with every decrypted pool string.${dev14.meta && dev14.meta.constants ? ` Constant pool: ${dev14.meta.constants.strings} strings, ${dev14.meta.constants.numbers} numeric constants.` : ''}${dev14.meta && dev14.meta.nestedMagics && dev14.meta.nestedMagics.length ? ` Multi-layer scan: nested container magics found (${dev14.meta.nestedMagics.map((x) => x.magic).join(', ')}).` : ' Multi-layer scan: no second container layer inside the payload.'}`,
                engine: await engine.probe(),
              };
            }
            stage('luraph14:state-devirt:miss', 'runtime-state capture produced nothing — falling back to trace sweep');
            return null;
          };

          if (isV14OrTokra && !isV15) {
            const fast14 = await tryV14StateDevirt();
            if (fast14) return fast14;
          }
          // Fast path for Luraph v15: try vendored CFG+SSA/trace devirtualizer FIRST
          // (~10s) before burning up to 120s in Fengari vm-lift.
          if (isV15) {
            // v2.42.0 — Luraph v15.2 dedicated route FIRST: the vendored wadaw
            // pipeline (vendor/luraph152) runs the build's own VM instrumented
            // inside luau-envlog and recovers FULL source with behavioral
            // validation (print/return equivalence). Dynamic trace only — the
            // engine's static mode is never engaged (no static peel).
            if (!luraph152Tried && looksLikeLuraph152(utf8OrLatin1(working))) {
              stage('luraph152:attempt', 'vendored v15.2 pipeline (dynamic trace recovery)');
              let cand152 = null;
              try {
                const { runLuraph152 } = await import('./luraph152-ext.js');
                cand152 = await runLuraph152(utf8OrLatin1(working), {
                  timeoutMs: Math.min(budgetLeft(), 200_000),
                  version: verStr || 'v15.2',
                });
              } catch (e) {
                stage('luraph152:miss', String(e.message || e).slice(0, 120));
              }
              if (cand152) {
                stage('luraph152:hit', cand152.how);
                return {
                  ok: true,
                  preserveLift: true,
                  code: cand152.code,
                  binaryOutput: false,
                  outputBuffer: null,
                  codeName: 'recovered.lua',
                  detected, stages, durationMs: Date.now() - t0, lang,
                  verification: cand152.verification,
                  originalSize: buffer.length,
                  recoveredSize: cand152.code.length,
                  how: cand152.how,
                  partialNote: `Luraph ${verStr || 'v15.2'}: **full source recovered** by the vendored v15.2 pipeline — the payload VM ran instrumented inside the offline Luau host and the recorded trace was lifted back to real source. Behavioral check: the recovered source was re-executed in the same host and reproduced the original's print arguments and return values exactly.${cand152.report && cand152.report.steps ? ` Trace: ${cand152.report.steps} instructions, ${cand152.report.functions} functions recovered.` : ''}`,
                  engine: await engine.probe(),
                };
              }
              stage('luraph152:miss', 'v15.2 pipeline could not lift this build — falling through');
            }
            stage('luraph15:ext-attempt', 'vendored v15 devirtualizer (full-source lift)');
            let ext = null;
            try {
              const { runExtDeobf } = await import('./luraph15-ext.js');
              const candExt = await runExtDeobf(utf8OrLatin1(working), {
                timeoutMs: Math.min(budgetLeft(), 150_000),
                version: verStr || 'v15',
              });
              if (candExt && inspectLiftText(candExt.code).metrics.environmentProbeOnly) {
                stage('luraph15:ext:probe-only', 'PC-R01 environment probe trace rejected — falling through');
              } else {
                ext = candExt;
              }
            } catch (e) {
              stage('luraph15:ext:miss', String(e.message || e).slice(0, 120));
            }
            if (ext) {
              stage('luraph15:ext', ext.how);
              const tracePhase = ext.phase === 'trace';
              return {
                ok: true,
                preserveLift: true,
                code: ext.code,
                binaryOutput: false,
                outputBuffer: null,
                codeName: 'recovered.lua',
                detected, stages, durationMs: Date.now() - t0, lang,
                verification: ext.verification,
                originalSize: buffer.length,
                recoveredSize: ext.code.length,
                how: tracePhase
                  ? 'Luraph v15 devirtualization (vendored engine, behaviour-trace recovery)'
                  : 'Luraph v15 devirtualization (vendored CFG+SSA full-source lift)',
                partialNote: tracePhase
                  ? `Luraph ${verStr || 'v15.x'}: **source recovered** by the vendored engine's behaviour-trace pass — the sample ran in the offline emulator and its executed statements were recorded and re-emitted as real source (${ext.how}).`
                  : `Luraph ${verStr || 'v15.x'}: **full source recovered** by the vendored devirtualization engine — control flow, closures and constants reconstructed (${ext.how}).`,
                engine: await engine.probe(),
              };
            }
            stage('luraph15:ext:miss', 'vendored engine could not lift this layout');
          }

          const h = await runLift(inputPath, detected, stage);
          // v2.18.2 — Luraph v14.7 wire: the worker statically unwrapped the
          // base85+LZMA wire (VM interpreter source + program bytecode + full
          // constant pool).
          if (h && h.v14wire) {
            const artV14 = pickChunkArtifact(h);
            const hasUserChunk = artV14 && artV14.kind === 'source' && !h.v14wire.vmHead
              ? true
              : (artV14 && artV14.kind === 'source' && h.v14wire.vmHead && !artV14.code.startsWith(h.v14wire.vmHead));
            if (hasUserChunk) {
              return chunkArtifactResult(artV14, h, detected, stages, t0, buffer, lang, { stage });
            }
            if (artV14 && artV14.kind === 'source') {
              stage('luraph14:wrecovery', `wire unwrapped statically: VM source ${h.v14wire.vmBytes}B + bytecode ${h.v14wire.dataBytes}B + ${h.v14wire.pool}-string pool`);
              const poolLua = harvestToLua(h, { detectedName: detected.name, version: verStr });
              return {
                ok: true,
                isFallback: true,
                code: poolLua,
                codeName: 'bloxfruits-recovery.lua',
                detected, stages, durationMs: Date.now() - t0, lang,
                verification: verifyCode(poolLua, { lang: 'lua', filename: 'recovery.lua' }),
                originalSize: buffer.length,
                recoveredSize: poolLua.length,
                how: `Luraph ${verStr || 'v14.7'} — wire fully decrypted (base85+LZMA): VM interpreter + program bytecode + ${h.v14wire.pool}-string constant pool recovered statically`,
                partialNote: `The loader's wire is fully unwrapped: the VM interpreter source (${h.v14wire.vmBytes}B) and the program bytecode (${h.v14wire.dataBytes}B) are recovered; the paste is the complete decrypted constant pool. Bytecode→source lifting is engine-0.13 work.`,
                engine: await engine.probe(),
              };
            }
          }
          const art = h ? pickChunkArtifact(h) : null;
          if (art) {
            const innerObs = art.kind === 'source' && art.lang !== 'js' ? obfuscatedCapturedChunk(art.code) : null;
            if (innerObs) {
              stage('luraph15:chunk-capture', `intermediate layer captured at load() — still obfuscated (${innerObs.family}, ${innerObs.confidence}%)`);
            } else {
              stage('luraph15:chunk-capture', `${art.kind} captured at load() — complete recovery`);
            }
            if (art.kind === 'source') {
              data = Buffer.from(art.code, 'utf8');
              chunkVerifyOverride = verifyCode(art.code, { lang: art.lang === 'js' ? 'js' : 'lua', filename: 'recovered.lua' });
              intermediateCapturedLayer = Boolean(innerObs);
              luraphNote = innerObs
                ? `Luraph ${verStr || 'v15.x'}: **intermediate obfuscated layer only** — the code below is the inner payload the outer loader decrypted and handed to load(), and it is still obfuscated (${innerObs.family} shape, ${innerObs.confidence}% residual${innerObs.signals.length ? `: ${innerObs.signals.join('; ')}` : ''}). This is not the original source; the inner layer still needs its own devirtualization.`
                : `Luraph ${verStr || 'v15.x'} devirtualization: **full source recovered** — the loader decrypted its payload inside the jailed VM and handed it to load()/loadstring(). The code below is the complete original script${art.lang === 'luau' ? ' (Luau syntax normalized)' : ''}; ${h.strings.length} pool strings were also decrypted.`;
            } else {
              const buf = Buffer.from(art.text, 'latin1');
              return {
                ok: true,
                code: '',
                binaryOutput: true,
                outputBuffer: buf,
                codeName: `recovered-${art.format === 'luau' ? 'luau' : 'lua'}bc.luac`,
                detected, stages, durationMs: Date.now() - t0, lang,
                verification: { status: 'unverifiable', lang: 'bytecode', detail: `Lua ${art.format} bytecode captured from load()` },
                originalSize: buffer.length,
                recoveredSize: buf.length,
                how: `Luraph v15 — decrypted ${art.format} bytecode captured at load()`,
                partialNote: `Luraph ${verStr || 'v15.x'}: full bytecode recovered from the load()-hook — the ${buf.length}-byte ${art.format} chunk is attached.`,
                engine: await engine.probe(),
              };
            }
          } else {
            if (h && h.lift && h.lift.snap) {
              // v1.9.0: VM state captured — behavioral lift REPLACES the inventory
              const lift = liftFromHarvest(h.lift, { detectedName: detected.name, version: verStr });
              if (lift.ok) {
                stage('luraph15:devirt', lift.how);
                const post = postprocessFile('devirtualized.lua', Buffer.from(lift.code, 'utf8'));
                if (outcome.workDir) await engine.cleanupWorkDir(outcome.workDir);
                return {
                  ok: true,
                  code: post.data.toString('utf8'),
                  binaryOutput: false,
                  outputBuffer: null,
                  codeName: 'devirtualized.lua',
                  detected, stages, durationMs: Date.now() - t0, lang,
                  verification: verifyCode(post.data.toString('utf8'), { lang: 'lua', filename: 'devirtualized.lua' }),
                  originalSize: buffer.length,
                  recoveredSize: post.data.length,
                  how: 'Luraph VM devirtualization (behavioral opcode lifting)',
                  partialNote: `Luraph ${verStr || 'v15.x'} devirtualization: the obfuscator's own VM ran inside the jailed sandbox — instruction stream + decrypted constant pool captured at the dispatcher, ${lift.classified}/${lift.total} opcodes behaviorally probed, bytecode transpiled below.${h.strings.length ? ` ${h.strings.length} pool strings also decrypted.` : ''}`,
                  engine: await engine.probe(),
                };
              }
            }
            if (!binaryOutput && isV14OrTokra) {
            const hit14 = await tryV14StateDevirt();
            if (hit14) return hit14;
            // v2.5.0: vendored behaviour-trace sweep for Luraph v10–v14 VM
            // builds. The payload-VM layout resists static lifting, but the
            // build RUNS in the vendored offline emulator: executed statements
            // are recorded as real source, every loadstring() chunk is
            // captured, and HttpGet URLs the loader hits are fetched and
            // their real responses injected for a second pass (multi-layer
            // payloads materialize as chunks). Delivers: verified source
            // chunk > statement trace; on a total miss the payload-inventory
            // fallback below still runs.
            stage('luraph14:trace-sweep', 'vendored offline emulator — statement + chunk + URL sweep');
            let sweep = null;
            try {
              const { runExtTrace } = await import('./luraph15-ext.js');
              const base = path.basename(filename || '');
              const placeId = (/(?:^|[^0-9])(\d{6,12})[^0-9]*\.\w{0,5}$/.exec(base) || [])[1] || null;
              sweep = await runExtTrace(utf8OrLatin1(working), {
                timeoutMs: Math.min(CONFIG.engineTimeoutMs, 120_000),
                version: detected.version || 'v14',
                prelude: placeId ? `setprop(game, 'PlaceId', ${placeId})` : null,
                fetchUrl: async (u) => {
                  const { safeFetch } = await import('./fetchurl.js');
                  const res = await safeFetch(u, { maxBytes: 2 * 1024 * 1024 });
                  return await res.text();
                },
              });
            } catch (e) {
              stage('luraph14:trace:miss', String(e.message || e).slice(0, 120));
            }
            if (sweep) {
              stage('luraph14:trace', sweep.how);
              // 1) a verified source chunk is full recovery — deliver it
              let bestChunk = null;
              for (const c of sweep.chunks) {
                if (!c.text || c.text.length < 24) continue;
                const v = verifyCode(c.text, { lang: 'lua', filename: 'chunk.lua' });
                if (v.status === 'verified' && (!bestChunk || c.text.length > bestChunk.text.length)) bestChunk = c;
              }
              if (bestChunk) {
                const post = postprocessFile('recovered.lua', Buffer.from(bestChunk.text, 'utf8'));
                return {
                  ok: true,
                  code: post.data.toString('utf8'),
                  binaryOutput: false,
                  outputBuffer: null,
                  codeName: 'recovered.lua',
                  detected, stages, durationMs: Date.now() - t0, lang,
                  verification: verifyCode(post.data.toString('utf8'), { lang: 'lua', filename: 'recovered.lua' }),
                  originalSize: buffer.length,
                  recoveredSize: post.data.length,
                  how: `Luraph ${detected.version || 'v14.x'} — decrypted loadstring() chunk recovered (offline emulator sweep)`,
                  partialNote: `Luraph ${detected.version || 'v14.x'}: the build ran in the vendored offline emulator and handed a decrypted chunk to loadstring() — captured verbatim below (${sweep.statements} executed statements also recorded${sweep.urls.length ? `, loader URLs: ${sweep.urls.slice(0, 2).join(', ')}` : ''}).`,
                  engine: await engine.probe(),
                };
              }
              // 2) statement trace — readable recovery of what executed
              if (sweep.statements >= 3 && sweep.traceCode.length > 120) {
                return {
                  ok: true,
                  code: sweep.traceCode,
                  binaryOutput: false,
                  outputBuffer: null,
                  codeName: 'behaviour-trace.lua',
                  detected, stages, durationMs: Date.now() - t0, lang,
                  verification: { status: 'unverifiable', lang: 'lua', detail: `behaviour trace — ${sweep.statements} executed statements recovered (the VM payload resists full static lifting)` },
                  originalSize: buffer.length,
                  recoveredSize: sweep.traceCode.length,
                  how: sweep.how,
                  partialNote: `Luraph ${detected.version || 'v14.x'}: **source recovered by behaviour trace** — the build ran in the vendored offline emulator and every statement it executed is listed below in order${sweep.urls.length ? `; the loader fetched ${sweep.urls.length} URL(s): ${sweep.urls.slice(0, 3).join(', ')}` : ''}. Remaining VM-only sections stay behind the payload VM.`,
                  engine: await engine.probe(),
                };
              }
              stage('luraph14:trace:thin', `only ${sweep.statements} statements — falling through`);
            }
            }
            if (!binaryOutput
              && looksLikeLuraphInventory(data.toString('utf8'))
              && isV15) {
            // v2.0: real-Luau VM capture — run the sample inside the bundled real
            // Luau runtime with its own interpreter instrumented in place; replay
            // every lazy decrypt it performed; deliver the decrypted instruction
            // stream + recovered constants. Replaces the raw inventory as output.
            let devirt = null;
            try {
              const { captureLuraph15 } = await import('./luau-capture.js');
              const { devirtFromCapture } = await import('./luraph15-devirt.js');
              const luauBin = resolveBin(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin'), 'luau');
              const cap = await captureLuraph15(utf8OrLatin1(working), {
                luauBin,
                timeoutMs: Math.min(CONFIG.engineTimeoutMs, 150_000),
              });
              if (cap.ok) {
                devirt = devirtFromCapture(cap, { detectedName: detected.name, version: detected.version || 'v15.x' });
              }
            } catch (e) {
              stage('luraph15:luau-devirt:miss', String(e.message || e).slice(0, 120));
            }
            if (devirt && devirt.ok) {
              stage('luraph15:luau-devirt', `${devirt.applied} decrypts replayed, ${devirt.decrypted}/${devirt.total} instructions decrypted, ${devirt.consts} strings`);
              return {
                ok: true,
                code: devirt.code,
                binaryOutput: false,
                outputBuffer: null,
                codeName: 'devirtualized.lua',
                detected, stages, durationMs: Date.now() - t0, lang,
                verification: verifyCode(devirt.code, { lang: 'lua', filename: 'devirtualized.lua' }),
                originalSize: buffer.length,
                recoveredSize: devirt.code.length,
                how: 'Luraph v15 devirtualization (real-Luau VM capture + decrypt replay)',
                partialNote: `Luraph ${detected.version || 'v15.x'}: the obfuscated file ran inside the bundled real Luau runtime with its own register-VM interpreter instrumented in place. Every lazy block-decrypt the VM performed was recorded (${devirt.applied} events) and replayed bit-exactly — ${devirt.decrypted}/${devirt.total} instructions of the VM program are decrypted and disassembled below, plus ${devirt.consts} recovered constant strings. This is the build's own bytecode, decoded by the build's own keys.`,
                engine: await engine.probe(),
              };
            }
            const invText = data.toString('utf8');
            const m = /payload_ascii85_decoded_b64\s*=\s*"([^"]*)"/.exec(invText);
            const carriers = captureKeyCarriers(buffer.toString('utf8'));
            let report = formatReport({ records: [], total: 0, trailing: 0 }, carriers, { version: detected.version || 'v15.x' });
            if (m) {
              const payloadBuf = Buffer.from(m[1], 'base64');
              report = formatReport(parsePayload(payloadBuf), carriers, { version: detected.version || 'v15.x' });
            }
            stage('luraph15:key-capture', `${carriers.filter((c) => c.looksKeyish).length} key-like carriers of ${carriers.length}`);
            let poolSection = '';
            if (h && h.strings.length >= 3) {
              const poolText = harvestToLua(h, { detectedName: detected.name, version: detected.version });
              poolSection = `\n\n-- ---- decrypted constant pool (jailed VM run, ${h.strings.length} strings) ----\n${poolText}`;
              luraphNote = `Luraph ${detected.version || 'v15.x'} devirtualization: I recovered the **per-build key material** (${carriers.filter((c) => c.looksKeyish).length} key-like carriers) + full payload structure, and the jailed sandboxed VM replayed the build's key schedule to decrypt **${h.strings.length} constant-pool strings**. Behavioral VM lifting is active for dispatcher shapes it captures; this build's VM bytecode stays behind Luraph's per-build structure (full Luau-VM lifting is engine work).`;
            } else {
              luraphNote = `Luraph ${detected.version || 'v15.x'}: I recovered the **per-build key material** (${carriers.filter((c) => c.looksKeyish).length} key-like carriers) and the full payload structure (record headers, entropy, sizes). This build's loader diverges inside the sandbox before the constant pool decrypts — the payload inventory below is the complete static picture.`;
            }
            data = Buffer.from(invText + report + poolSection, 'utf8');
          }
          }
        } catch (e) {
          stage('luraph15:augment:miss', String(e.message || e).slice(0, 120));
        }
      }

      if (!binaryOutput) { try { await fsp.rm(best.path, { force: true }); } catch { /* tmp */ } }

      return {
        ok: true,
        ...(intermediateCapturedLayer ? { preserveLift: true } : {}),
        isFallback: Boolean(!chunkVerifyOverride && luraphNote && looksLikeLuraphInventory(data.toString('utf8'))),
        code: binaryOutput ? '' : data.toString('utf8'),
        binaryOutput,
        outputBuffer: binaryOutput ? data : null,
        codeName: best.name,
        detected, stages, durationMs, lang,
        verification: chunkVerifyOverride || picked.verification,
        originalSize: buffer.length,
        recoveredSize: data.length,
        how: outcome.how || 'engine',
        partialNote: luraphNote,
        engine: await engine.probe(),
      };
    } finally {
      if (outcome && outcome.workDir) {
        try { await engine.cleanupWorkDir(outcome.workDir); } catch { /* best effort */ }
      }
      try { await fsp.rm(inDir, { recursive: true, force: true }); } catch { /* best effort */ }
    }
  })();
}

function pickRoute(detected, lang, buffer) {
  if (detected.id === 'pyarmor') return 'pyarmor';
  // v2.24.0: families with a vendored static lifter route there FIRST — the
  // engine sweep + jailed harvest stay as fallbacks (dispatch below).
  if (PORTED_FIRST.has(detected.id)) return 'ported';
  if (detected.id === 'upx' || detected.id === 'native_generic') return 'auto';
  if (detected.id === 'obfuscator_io' || detected.id === 'js_generic') return 'webcrack';
  if (ENGINE_FAMILY_BY_DETECT_ID[detected.id]) return 'lua-engine';
  if (lang === 'lua') return 'lua-engine'; // includes best-effort VM families → engine auto + sweep
  if (lang === 'js' || looksLikeJs(buffer)) return 'webcrack';
  return 'auto';
}

// ---- dynamic constant harvest (last tier) -------------------------------------
// Applies to Lua VM families (incl. the newest escrow/anti-tamper builds) and
// unknown Lua samples: run the VM init inside the jailed fengari sandbox and
// capture the decrypted string pool.
const HARVEST_ELIGIBLE = new Set([
  'luraph', 'tokrascript', 'moonsec_v1', 'moonsec_v2', 'moonsec_v3', 'ironbrew1', 'ironbrew2', 'ironbrew3',
  'psu', 'boronide', 'darksec', 'luaobfuscator_com', 'wearedevs', 'slua', 'moonveil',
  '77fuscator', 'xhider', 'goofyscator', 'ironveil', '25ms', 'synapsexen', 'wynfuscate',
  'clyde', 'luast', 'voltfuscator', 'asteria', 'catph', 'devlyx', 'dexfuscator', 'realvux', 'lps',
  'azt', 'antilua', 'xring', 'luaq', 'hbj2', 'buluark', 'galactic', 'jayfuscator',
  'leakd', 'ligtray', 'obscura', 'lot', 'lunr', 'dihware',
  'centurion',
  'quantumonyx',
  'unknown',
]);


// ---- load()-chunk artifacts (v1.8.0) ----------------------------------------
// Decrypt-then-load obfuscators (Luraph LPH_ENCSTR wrappers, PSU, MoonSec V2
// load-stage variants, IronBrew lines, WeAreDevs, slua) hand their FULL
// DECRYPTED source (or bytecode) to load()/loadstring() during the jailed VM
// run. Capturing that chunk is complete recovery — a real devirtualization
// outcome, not a string pool.

/** Classify one captured chunk: source (Lua/Luau/JS), bytecode, or data. */
function classifyChunk(text) {
  if (!text || typeof text !== 'string' || text.length < 12) return null;
  if (text.charCodeAt(0) === 0x1b && text.startsWith('\x1bLua')) return { kind: 'bytecode', format: 'lua' };
  if (text.startsWith('RSB1')) return { kind: 'bytecode', format: 'luau' };
  const v = verifyCode(text, { lang: 'lua', filename: 'chunk.lua' });
  if (v.status === 'verified') return { kind: 'source', lang: 'lua', code: text };
  try {
    // v2.18.2: Luraph v14.7 VM chunks carry Luau syntax (+=/continue) AND
    // lenient escapes (\s) — transform + repair, then verify the fixed text.
    const shimmed = transformLuauToLua(text);
    let candidate = shimmed;
    if (candidate && candidate !== text) {
      const rep = repairInvalidEscapes(candidate);
      if (rep.changed && rep.code) candidate = rep.code;
      if (verifyCode(candidate, { lang: 'lua', filename: 'chunk.lua' }).status === 'verified') {
        return { kind: 'source', lang: 'luau', code: candidate };
      }
    }
  } catch { /* shim refused */ }
  const vj = verifyCode(text, { lang: 'js', filename: 'chunk.js' });
  if (vj.status === 'verified') return { kind: 'source', lang: 'js', code: text };
  return { kind: 'data' };
}

/** v2.31.1 — environment-probe stubs: tiny loadstring'd env sniffers some
 *  loaders run FIRST (e.g. `return (type(getfenv)=='function' and getfenv(0))
 *  or _G`). They are never the payload — accepting the biggest of them as
 *  "complete recovery" once masked a whole inner VM (x-hub build). */
function isEnvProbeChunk(code) {
  const s = (code || '').replace(/^\s*--[^\n]*\n?/gm, '').trim();
  if (s.length > 300) return false;
  return /^return\b/.test(s) && /\bgetfenv\b|\bgetgenv\b|\bgetrenv\b|\b_ENV\b/.test(s);
}

/** A captured load()-chunk can itself be the next obfuscated layer (nested
 *  loaders: outer loader decrypts and hands an inner obfuscated chunk to
 *  load()). Detect that before claiming "full source recovered".
 *  Returns null for clean source. */
function obfuscatedCapturedChunk(code) {
  try {
    const res = residualObfuscation(String(code || ''), 'lua');
    if (res && res.obfuscated && res.confidence >= 60) {
      return {
        confidence: res.confidence,
        family: res.residualFamily?.name || 'obfuscated Lua',
        signals: (res.signals || []).slice(0, 3).map((s) => s.label),
      };
    }
  } catch { /* scoring is advisory */ }
  return null;
}

/** Pick the best artifact from captured chunks: largest verified source, else
 *  bytecode, else null. Data chunks are skipped for output. */
function pickChunkArtifact(h) {
  if (!h || !Array.isArray(h.chunks) || h.chunks.length === 0) return null;
  let bestSource = null;
  let bestBytecode = null;
  const seen = new Set();
  for (const raw of h.chunks) {
    if (seen.has(raw)) continue;
    seen.add(raw);
    const c = classifyChunk(raw);
    if (!c) continue;
    const stripped = (c.code || '').replace(/^\s*--[^\n]*\n?/gm, '').trim();
    if (c.kind === 'source' && /^return\s+[A-Za-z_][A-Za-z0-9_]*\s*;?$/i.test(stripped)) continue;
    if (c.kind === 'source' && isEnvProbeChunk(c.code)) continue;
    if (c.kind === 'source' && (!bestSource || c.code.length > bestSource.code.length)) bestSource = c;
    if (c.kind === 'bytecode' && (!bestBytecode || raw.length > bestBytecode.length)) {
      bestBytecode = { ...c, text: raw };
    }
  }
  if (bestSource) return bestSource;
  if (bestBytecode) return bestBytecode;
  return null;
}

/** Build the pipeline result for a chunk artifact (source or bytecode).
 *  v2.14.0: async — attempts jte decompilation of captured bytecode first.
 *  `stage` rides in on the options bag because the stage helper is scoped to
 *  the pipeline run that owns the stages array. */
async function chunkArtifactResult(art, h, detected, stages, t0, inBuffer, lang, { stage = (name, detail) => stages.push({ name, detail }) } = {}) {
  const durationMs = Date.now() - t0;
  if (art.kind === 'bytecode') {
    // v2.14.0: try the jte bytecode decompiler first (research/jte-lua-decompiler).
    // When the binary is built, captured bytecode chunks come back as REAL
    // readable source instead of opaque binary artifacts; without the binary
    // the raw-bytecode delivery below is unchanged.
    const buf = Buffer.from(art.text, 'latin1');
    if (isLuauBytecode(buf) || isLuaBytecode(buf)) {
      const jte = await jteDecompile(buf, { deobfuscate: true, flatten: true }).catch(() => null);
      if (jte && jte.ok && jte.code && jte.code.length > 24) {
        const post = postprocessFile('recovered.lua', Buffer.from(jte.code, 'utf8'));
        const v = verifyCode(post.data.toString('utf8'), { lang: 'lua', filename: 'recovered.lua' });
        stage('jte-decompile', `${buf.length}-byte ${art.format} bytecode → ${post.data.length}-byte source (${jte.how})${v.status === 'verified' ? ', syntax verified' : ''}`);
        return {
          ok: true,
          code: post.data.toString('utf8'),
          binaryOutput: false,
          outputBuffer: null,
          codeName: 'recovered.lua',
          detected, stages, durationMs, lang,
          verification: v,
          originalSize: inBuffer.length,
          recoveredSize: post.data.length,
          how: `jailed VM run — ${buf.length}-byte ${art.format} bytecode captured at load(), decompiled to source (jte)`,
          partialNote: `Full source recovered: the obfuscator handed **bytecode** to load() inside the jailed VM — the ${buf.length}-byte ${art.format} chunk was captured and decompiled to readable Lua (${jte.how}). ${h.strings.length} pool strings were also decrypted.`,
          engine: null,
        };
      }
      stage('jte-decompile:miss', (jte && jte.note) || 'unavailable — checking luadec fallback');
      if (isLuaBytecode(buf)) {
        const dec = await decompileLuaBytecode(buf, { filename: 'recovered.luac' }).catch(() => null);
        if (dec && dec.ok && dec.code && dec.code.length > 16) {
          const post = postprocessFile('recovered.lua', Buffer.from(dec.code, 'utf8'));
          const v = verifyCode(post.data.toString('utf8'), { lang: 'lua', filename: 'recovered.lua' });
          stage('luadec-decompile', `${buf.length}-byte ${art.format} bytecode → ${post.data.length}-byte source (${dec.how})${v.status === 'verified' ? ', syntax verified' : ''}`);
          return {
            ok: true,
            code: post.data.toString('utf8'),
            binaryOutput: false,
            outputBuffer: null,
            codeName: 'recovered.lua',
            detected, stages, durationMs, lang,
            verification: v,
            originalSize: inBuffer.length,
            recoveredSize: post.data.length,
            how: `jailed VM run — ${buf.length}-byte bytecode captured at load(), decompiled via ${dec.how}`,
            partialNote: `Full source recovered: the obfuscator handed **Lua ${dec.version} bytecode** to load() inside the jailed VM — captured and decompiled cleanly with ${dec.how}. ${h.strings.length} pool strings were also decrypted.`,
            engine: null,
          };
        }
      }
    }
    return {
      ok: true,
      code: '',
      binaryOutput: true,
      outputBuffer: buf,
      codeName: `recovered-${art.format === 'luau' ? 'luau' : 'lua'}bc.luac`,
      detected, stages, durationMs, lang,
      verification: { status: 'unverifiable', lang: 'bytecode', detail: `Lua ${art.format} bytecode captured from load() — delivered as a binary artifact` },
      originalSize: inBuffer.length,
      recoveredSize: buf.length,
      how: `jailed VM run — decrypted ${art.format} bytecode captured at load()`,
      partialNote: `Full bytecode recovered: the obfuscator decrypted its compiled chunk and handed it to load() inside the jailed VM. The ${buf.length}-byte ${art.format} bytecode is attached${jteBinaryPresent() ? '' : ' (build the jte decompiler via scripts/build-jte.sh to get readable source automatically)'}. ${h.strings.length} pool strings were also decrypted.`,
      engine: null,
    };
  }
  const verifyLang = art.lang === 'js' ? 'js' : 'lua';
  const innerObs = art.lang === 'js' ? null : obfuscatedCapturedChunk(art.code);
  if (innerObs) {
    stage('chunk-capture:layer', `intermediate payload still obfuscated (${innerObs.family}, ${innerObs.confidence}% residual) — not original source`);
    return {
      ok: true,
      preserveLift: true, // keep the captured inner layer byte-faithful (no polish/rename)
      code: art.code,
      binaryOutput: false,
      outputBuffer: null,
      codeName: 'layer-payload.lua',
      detected, stages, durationMs, lang,
      verification: verifyCode(art.code, { lang: 'lua', filename: 'layer-payload.lua' }),
      originalSize: inBuffer.length,
      recoveredSize: art.code.length,
      how: `jailed VM run — decrypted intermediate layer captured at load() (still obfuscated: ${innerObs.family})`,
      partialNote: `**Intermediate obfuscated layer only** — the outer loader decrypted a payload inside the jailed VM and handed a second obfuscated Lua layer to load(). The ${art.code.length}-byte chunk below is that inner payload (${innerObs.family} shape, ${innerObs.confidence}% residual obfuscation${innerObs.signals.length ? `: ${innerObs.signals.join('; ')}` : ''}), not the original source. The outer layer is peeled; the inner layer still needs its own devirtualization.`,
      engine: null,
    };
  }
  return {
    ok: true,
    code: art.code,
    binaryOutput: false,
    outputBuffer: null,
    codeName: art.lang === 'js' ? 'recovered.js' : 'recovered.lua',
    detected, stages, durationMs, lang,
    verification: verifyCode(art.code, { lang: verifyLang, filename: 'recovered.lua' }),
    originalSize: inBuffer.length,
    recoveredSize: art.code.length,
    how: `jailed VM run — decrypted source captured at load() (${art.lang})`,
    partialNote: `Full source recovered: the obfuscator decrypted its payload inside the jailed VM and handed it to load()/loadstring() — the code below is the complete original script${art.lang === 'luau' ? ' (Luau syntax normalized for delivery)' : ''}. ${h.strings.length} pool strings also decrypted and discarded (kept out of the paste to keep it pure source).`,
    engine: null,
  };
}

async function tryHarvest(inputPath, detected, lang, stage, stages, t0, inBuffer, filename) {
  const eligible = (lang === 'lua' && HARVEST_ELIGIBLE.has(detected.id)) || lang === 'unknown';
  if (!eligible) return null;
  // v1.9.0: the lifting worker supersedes the plain harvester — it does
  // everything the harvester does (load()-chunk capture, string sinks) PLUS
  // VM state capture + behavioral opcode probing for devirtualization.
  const h = await runLift(inputPath, detected, stage);
  if (!h) return null;
  // Chunk artifact first — full source/bytecode beats everything.
  // v2.31.1: a sub-256-B artifact from a large build is an env-probe stub the
  // pattern filters missed — never claim "complete recovery" from it.
  const art = pickChunkArtifact(h);
  if (art) {
    const artLen = art.kind === 'source' ? (art.code || '').length : (art.text || '').length;
    if (artLen >= 256 || inBuffer.length < 8192) {
      const innerObs = art.kind === 'source' && art.lang !== 'js' ? obfuscatedCapturedChunk(art.code) : null;
      stage('chunk-capture', innerObs
        ? `intermediate layer captured via load()-hook — still obfuscated (${innerObs.family}, ${innerObs.confidence}%)`
        : `${art.kind} (${art.kind === 'source' ? art.lang : art.format}) — complete recovery via load()-hook`);
      return chunkArtifactResult(art, h, detected, stages, t0, inBuffer, lang, { stage });
    }
    stage('chunk-capture:stub', `${artLen}-byte load() artifact is an environment probe, not the payload (input ${inBuffer.length} B) — falling through`);
  }
  // Devirtualization: behavioral opcode lift → real transpiled Lua.
  const lift = liftFromHarvest(h.lift, { detectedName: detected.name, version: detected.version || '' });
  if (lift.ok) {
    stage('vm-devirt', lift.how);
    const post = postprocessFile('devirtualized.lua', Buffer.from(lift.code, 'utf8'));
    const verification = verifyCode(post.data.toString('utf8'), { lang: 'lua', filename: 'devirtualized.lua' });
    return {
      ok: true,
      code: post.data.toString('utf8'),
      binaryOutput: false,
      outputBuffer: null,
      codeName: 'devirtualized.lua',
      detected,
      stages,
      durationMs: Date.now() - t0,
      lang,
      verification,
      originalSize: inBuffer.length,
      recoveredSize: post.data.length,
      how: 'VM devirtualization (behavioral opcode lifting)',
      partialNote: `Devirtualized: the obfuscator's own VM was run inside the jailed sandbox, its instruction stream and decrypted constant pool captured at the dispatcher, every opcode behaviorally probed (${lift.classified}/${lift.total} classified), and the bytecode transpiled into the runnable runner below.${h.strings.length ? ` ${h.strings.length} pool strings also decrypted.` : ''}`,
      engine: await engine.probe(),
    };
  }
  // v2.28.0: a WEAK hit for the Luraph family (pool strings only — no load()
  // chunk, no VM-state snapshot) must NOT short-circuit the specialized
  // devirt chain further down (state-devirt → trace sweep → static payload
  // decoders). Those recover strictly more than a bare constant-pool dump;
  // on hosts where the in-jail VM init stalls, the constants fallback used
  // to mask them. Chunk artifacts and real lifts are handled above.
  if (detected.id === 'luraph' || detected.id === 'tokrascript' || detected.engineFamily === 'luraph'
    || detected.engineFamily === 'quantumonyx') {
    stage('vm-lift:weak-hit', `${(h.strings || []).length} pool strings only — falling through to the Luraph devirt chain`);
    return null;
  }
  const luaText = harvestToLua(h, { detectedName: detected.name, version: detected.version });
  let data = Buffer.from(luaText, 'utf8');
  const post = postprocessFile('constants.lua', data);
  data = post.data;
  const verification = verifyCode(data.toString('utf8'), { lang: 'lua', filename: 'recovered-constants.lua' });
  return {
    ok: true,
    isFallback: true,
    code: data.toString('utf8'),
    binaryOutput: false,
    outputBuffer: null,
    codeName: 'recovered-constants.lua',
    detected,
    stages,
    durationMs: Date.now() - t0,
    lang,
    verification,
    originalSize: inBuffer.length,
    recoveredSize: data.length,
    how: 'dynamic constant harvest (sandboxed VM)',
    partialNote: `This build keeps its bytecode behind runtime keys — I recovered the **decrypted string constant pool** (${h.strings.length} strings) via a jailed sandboxed VM run. Behavioral VM lifting is active and will engage automatically on builds whose dispatcher shape is captured; static devirtualization of this exact build is on the roadmap.`,
    engine: await engine.probe(),
  };
}

/** Run the jailed lifting worker; returns the raw result or null (no stage output).
 *  A HIT is ≥3 recovered pool strings OR any captured load()-chunk OR a lift snapshot. */
async function runHarvest(inputPath, detected, stage) {
  return runLift(inputPath, detected, stage);
}

/** Run the jailed lifting worker; returns the raw result or null (no stage output).
 *  A HIT is ≥3 recovered pool strings OR any captured load()-chunk OR a lift snapshot. */
async function runLift(inputPath, detected, stage) {
  stage('vm-lift', 'jailed VM run — chunk capture + state capture + behavioral opcode probing');
  try {
    const h = await liftVM(inputPath, { timeoutMs: Math.min(CONFIG.engineTimeoutMs, 120_000) });
    const nStrings = (h.strings || []).length;
    const nChunks = (h.chunks || []).length;
    const hasSnap = Boolean(h.lift && h.lift.snap);
    if (!h.ok || (nStrings < 3 && nChunks === 0 && !hasSnap)) {
      if (hasLua53()) {
        const l53 = await runLua53Jailed(inputPath, { timeoutMs: Math.min(CONFIG.engineTimeoutMs, 30_000) });
        const lStrings = (l53.strings || []).length;
        const lChunks = (l53.chunks || []).length;
        if (l53.ok && (lStrings >= 3 || lChunks > 0)) {
          stage('vm-lift:hit', `${lStrings} strings decrypted, ${lChunks} load()-chunks captured (64-bit Lua 5.3 jail)`);
          return { ...l53, lift: null };
        }
      }
      stage('vm-lift:miss', h.error || `only ${nStrings} strings, ${nChunks} chunks, snap=${hasSnap}`);
      return null;
    }
    stage('vm-lift:hit', `${nStrings} strings decrypted, ${nChunks} load()-chunks captured, VM state ${hasSnap ? 'captured' : 'not sighted'}${h.ran ? '' : ' (VM init incomplete)'}`);
    return h;
  } catch (e) {
    stage('vm-lift:miss', String(e.message || e).slice(0, 120));
    return null;
  }
}

const ENGINE_FAMILY_BY_DETECT_ID = {
  luraph: 'luraph',
  tokrascript: 'luraph',
  moonsec_v3: "moonsec-v3",
  moonsec_v2: "moonsec-v2",
  moonsec_v1: 'moonsec-v1',
  ironbrew2: 'ironbrew2',
  ironbrew1: 'aztup-brew',
  prometheus: 'prometheus',
  hercules: 'hercules',
  psu: 'psu',
  boronide: 'boronide',
  darksec: 'dark-sec',
  luaobfuscator_com: 'luaobfuscator-com',
  wearedevs: 'wearedevs',
  slua: 'slua',
};

function isEngineLuaFamily(id) {
  return Boolean(ENGINE_FAMILY_BY_DETECT_ID[id]);
}

function looksLikeJs(buffer) {
  const head = buffer.subarray(0, 4096).toString('utf8').replace(/\0/g, '');
  // Bare `function` also exists in Lua — require JS-only signals.
  return /\b(?:const|let|var)\b|=>|\beval\b|_0x[0-9a-f]{4}/.test(head) && /[{};]/.test(head);
}

// ---- engine marker shim -----------------------------------------------------
// Canonical markers the Rust engine's family detectors grep for. Some
// obfuscator builds emit their banner in a different shape (e.g. MoonSec V3's
// `([[This file was protected with MoonSec V3]])` vs the engine's
// `--[[ MoonSec V3 ]]`); the shim bridges the gap using OUR detection.
function engineMarkerShim(buffer, detectedId) {
  const shims = {
    moonsec_v3: { marker: '--[[ MoonSec V3 ]]', line: '--[[ MoonSec V3 ]]\n' },
    moonsec_v2: { marker: '--[[ MoonSec V2 ]]', line: '--[[ MoonSec V2 ]]\n' },
    moonsec_v1: { marker: '--[[ MoonSec V1 ]]', line: '--[[ MoonSec V1 ]]\n' },
  };
  const shim = shims[detectedId];
  if (shim && !buffer.includes(shim.marker)) {
    return { buffer: Buffer.concat([Buffer.from(shim.line), buffer]), shimLine: shim.line };
  }
  return { buffer, shimLine: null };
}

/**
 * v2.10.0 — junk-output detector. An engine "recovery" that is BIGGER than
 * the input and machine-grade (readability < 20) is the engine's own runner
 * template, not recovered code. Real deobfuscated source shrinks or at least
 * reads like code; never deliver template noise when harvest/static-peel can
 * deliver signal.
 */
function isJunkEngineOutput(outData, inLen) {
  try {
    if (outData.length <= inLen * 1.02) return false;
    const rs = readabilityScore(outData.toString('utf8'), 'lua');
    return Number.isFinite(rs?.score) && rs.score < 20;
  } catch { return false; }
}

function isPassthrough(outData, inBuffer, shimLine, detectedId) {
  try {
    if (outData.equals(inBuffer)) return true;
    if (shimLine) {
      const stripped = outData.subarray(Buffer.byteLength(shimLine));
      if (stripped.equals(inBuffer)) return true;
    }
    // Still-obfuscated stub checks for families whose "extraction" can yield
    // the original wrapper (e.g. archives). The _0x flood alone is NOT enough:
    // a successfully deobfuscated file can still carry leftover hex parameter
    // names, so require the output to be near input-sized (real deobf output
    // shrinks dramatically once the string array + control flow are undone).
    const head4k = outData.subarray(0, 4096).toString('utf8');
    if (detectedId === 'pyarmor' && /__pyarmor__|pyarmor_runtime|Pyarmor\s+\d/i.test(head4k)) return true;
    if (detectedId === 'obfuscator_io') {
      const flood = (head4k.match(/_0x[0-9a-f]{4,}/g) || []).length;
      if (flood >= 30 && outData.length >= inBuffer.length * 0.9) return true;
    }
    return false;
  } catch {
    return false;
  }
}

// ---- routes -----------------------------------------------------------------

/** v2.10.0 — a sweep "hit" must actually peel: outputs within ~5% of the
 *  input size are engine echoes (seen live: the prometheus family "hit" on
 *  IronBrew2 samples returned the input + 20 B). Echoes fall through so the
 *  harvest/static-peel tiers deliver real signal. */
function sweepHitIsReal(outcome, inLen) {
  try {
    const sz = outcome.files?.[0]?.size ?? outcome.files?.[0]?.buffer?.length ?? 0;
    if (!sz) return true; // unknown size — accept (downstream guards still apply)
    return sz < inLen * 0.95;
  } catch { return true; }
}

const SKIP_SWEEP_FAMILIES = new Set([
  'moonveil', 'azt', 'luaq', 'voltfuscator', 'luast', 'ironbrew1',
  '25ms', '77fuscator', 'goofyscator', 'xhider', 'buluark', 'hbj2', 'xring', 'antilua',
]);

async function runLuaEngineRoute(inputPath, detected, stage, inLen = 0) {
  const fam = ENGINE_FAMILY_BY_DETECT_ID[detected.id];
  if (!fam && SKIP_SWEEP_FAMILIES.has(detected.id) && detected.confidence >= 70) {
    stage('sweep:skip', `${detected.name} handled by specialized adapters/sandbox — skipping generic packer sweep`);
    return { ok: false, note: familyWallNote(detected) };
  }

  // v2.37.0 engine-core 0.13.0 — static pre-passes fused into the engine
  // route: fixed-point literal folding (dissolves number/concat soup so the
  // family detectors see clean shapes) then the LCG string-pool cryptanalyst.
  // Both verify-gated; on any hit the ENGINE INPUT is rewritten at a temp
  // path so every later stage (peel, auto, chain, sweep) benefits.
  let work = inputPath;
  let workTmp = null;
  const runRoute = async () => {
  if (fam) {
    // v2.13.0 — Prometheus deep static pass BEFORE the engine peel: undoes the
    // ConstantArray + rotation + custom-alphabet string decoder BEHAVIORALLY
    // (the obfuscator's own decoder runs in a jailed Lua state) and inlines
    // every decoded string at its call site. The engine peel alone only
    // delivers the pool dump for these builds.
    if (fam === 'prometheus') {
      stage('prom-deep', 'string-table rotation + decoder undo (behavioral)');
      try {
        const deep = await prometheusDeepPass(fs.readFileSync(work));
        if (deep) {
          stage('prom-deep:hit', `${deep.decoded}/${deep.poolSize} pool strings decoded, ${deep.inlined} call site(s) inlined`);
          return {
            ok: true,
            files: [{ name: 'deobfuscated.lua', buffer: Buffer.from(deep.code, 'utf8') }],
            how: 'prometheus deep static (rotation + decoder undo, behavioral)',
          };
        }
        stage('prom-deep:miss', 'shape not matched — falling through to engine peel');
      } catch (e) {
        stage('prom-deep:miss', `error: ${String(e && e.message || e).slice(0, 120)}`);
      }
    }
    stage('lua-peel', `targeted family ${fam}`);
    const a = await engine.luaPeel(work, fam);
    if (a.ok && sweepHitIsReal(a, inLen)) return { ...a, how: `lua peel (${fam})` };
    // engine echo (output ≈ input) is NOT a peel — keep going so chain-deep /
    // sweep / payload extraction still get their shot (v2.37.0).
    if (a.ok) stage('lua-peel:echo', 'output ≈ input — not a real peel');
    if (a.workDir) await engine.cleanupWorkDir(a.workDir);
    stage('lua-peel:miss', `exit ${a.exitCode}`);
  }
  stage('auto', 'engine auto pipeline (depth 6)');
  const b = await engine.autoRun(work, { maxDepth: 6 });
  if (b.ok && sweepHitIsReal(b, inLen)) return { ...b, how: 'engine auto' };
  if (b.ok) stage('auto:echo', `output ≈ input — not a real peel`);
  if (b.workDir) await engine.cleanupWorkDir(b.workDir);

  // v2.37.0 — chain orchestrator: the registry-driven deep pass two levels
  // beyond the old auto:6, with every stage mirrored (--capture-stages).
  // Bounded at 120s so hard VM builds keep the job inside the reply budget.
  stage('chain-deep', 'engine chain orchestrator — auto:10, capture-stages, timings');
  try {
    const ch = await chainRun(work, { chain: 'auto:10', timeoutMs: Math.min(CONFIG.engineTimeoutMs, 120_000) });
    if (ch.ok && sweepHitIsReal(ch, inLen)) return { ...ch, how: 'engine chain (auto:10)' };
    if (ch.ok) stage('chain:echo', 'chain output ≈ input — not a real peel');
    // envelope→payload: the core's hard-VM output carries the REAL payload
    // (base64/hex) inside its report — extract it and route it as the next
    // layer instead of dead-ending in a report.
    const scan = ch.all?.length ? ch.all : [];
    if (scan.length) {
      const payloads = await extractPayloads(scan).catch(() => []);
      if (payloads.length) {
        const p = payloads[0];
        stage('chain:payload', `${p.kind} payload ${p.buffer.length}B extracted from ${p.from} — routed as L2 for the peel loop`);
        const out = { ok: true, files: [{ name: p.name, buffer: p.buffer }], how: 'engine chain envelope → payload extract' };
        if (ch.workDir) await engine.cleanupWorkDir(ch.workDir);
        return out;
      }
    }
    if (ch.workDir) await engine.cleanupWorkDir(ch.workDir);
  } catch (e) {
    stage('chain:miss', `error: ${String(e?.message || e).slice(0, 120)}`);
  }

  // v2.37.0 — bytecode second opinion: real compiled chunks (5.1/5.2/5.3/5.4/
  // LuaJIT/Luau) go through the core's decompiler (jte-lift already had its
  // shot upstream in the route order).
  try {
    const head = (await fsp.readFile(work)).subarray(0, 4);
    if (head[0] === 0x1b && head[1] === 0x4c && head[2] > 0x30 && head[2] < 0x53) {
      stage('lua-decompile', 'bytecode header — engine decompiler (build-keyed opcode maps supported)');
      const dec = await luaDecompile(work);
      if (dec.ok && sweepHitIsReal(dec, inLen)) return { ...dec, how: 'lua decompile (bytecode)' };
      stage('lua-decompile:miss', `exit ${dec.exitCode}`);
      if (dec.workDir) await engine.cleanupWorkDir(dec.workDir);
    }
  } catch { /* best effort */ }

  if (fam && detected.confidence >= 85) {
    stage('sweep:skip', `high-confidence ${detected.id} (${detected.confidence}%) — skipping unrelated packer sweep`);
    return { ok: false, note: familyWallNote(detected) };
  }

  // v2.37.0 — sweep v2: prioritized per-family affinity matrix executed as
  // PARALLEL PAIRS (the core is concurrency-bounded; pairs keep both slots
  // hot and halve wall time vs the old fixed sequential loop).
  const sweepDeadline = Date.now() + 45_000;
  stage('sweep', 'prioritized engine lua families (affinity matrix, parallel pairs)');
  const plan = sweepPlan(detected.id, fam);
  for (let i = 0; i < plan.length; i += 2) {
    if (Date.now() > sweepDeadline) { stage('sweep:budget', '45s sweep budget reached'); break; }
    const pair = plan.slice(i, i + 2);
    const rs = await Promise.all(pair.map(async (f) => {
      try { return await engine.luaPeel(work, f); } catch { return { ok: false, workDir: null }; }
    }));
    for (let j = 0; j < rs.length; j++) {
      const c = rs[j];
      const f = pair[j];
      if (c.ok && sweepHitIsReal(c, inLen)) {
        stage('sweep:hit', f);
        const other = rs[1 - j];
        if (other?.workDir) await engine.cleanupWorkDir(other.workDir);
        return { ...c, how: `lua sweep (${f})` };
      }
      if (c.ok) stage('sweep:echo', `${f} — output ≈ input, not a real peel`);
      if (c.workDir) await engine.cleanupWorkDir(c.workDir);
    }
  }
  return { ok: false, note: familyWallNote(detected) };
  };

  try {
    try {
      const buf = await fsp.readFile(work);
      let src = utf8OrLatin1(buf);
      let changed = false;
      const fx = fixpointFold(src);
      if (fx.ok) {
        stage('fixpoint', `${fx.stats.arith} arith + ${fx.stats.concat} concat folds, ${fx.stats.deadLocal} dead local(s) dropped — ${fx.rounds} round(s)`);
        src = fx.code;
        changed = true;
      }
      const lcg = crackPoolStrings(src);
      if (lcg.ok) {
        stage('lcg-crack', `pool decrypted via ${lcg.combine} LCG (A=${lcg.lcg.A}, C=${lcg.lcg.C}, M=${lcg.lcg.M}, seed=${lcg.lcg.seed}) — ${lcg.inlined} string(s) inlined`);
        src = lcg.code;
        changed = true;
      }
      if (changed) {
        workTmp = path.join(ensureVarDir('prepass'), `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.lua`);
        await fsp.writeFile(workTmp, Buffer.from(src, 'utf8'));
        work = workTmp;
      }
    } catch { /* pre-passes are best-effort — engine route runs on the original */ }
    return await runRoute();
  } finally {
    if (workTmp) { await fsp.rm(workTmp, { force: true }).catch(() => {}); }
  }
}

// ---- ported OmniDBF lifter routes (v2.24.0) ---------------------------------
// Primary route for PORTED_FIRST families and the fallback tier for moonveil.
// Success returns the SAME outcome contract as the engine routes
// ({ ok, files:[{name, buffer}] }) so the shared post-process / verify /
// passthrough-guard machinery handles the result unchanged.

async function runPortedRoute(inputPath, detected, stage, inLen = 0) {
  const fam = portedFamilyFor(detected.id);
  if (!fam) return { ok: false };
  stage('ported:run', `${detected.name} → vendored OmniDBF static lifter (sandboxed worker, ${Math.round(inLen / 1024)}KB in)`);
  const r = await runPorted(detected.id, inputPath, { timeoutMs: Math.min(CONFIG.engineTimeoutMs, 180_000) });
  if (!r.ok) {
    stage('ported:miss', String(r.error || 'no recovery').slice(0, 200));
    // MoonVeil stub messages ("upload the payload file itself") and engine
    // status errors are genuinely useful to surface as a partial note.
    return { ok: false, portedNote: /stub|deployment|not vendored/i.test(String(r.error)) ? String(r.error) : null };
  }
  stage('ported:hit', `${r.output.length}B recovered — ${r.how}`);
  return {
    ok: true,
    files: [{ name: 'deobfuscated.lua', buffer: Buffer.from(r.output, 'utf8') }],
    how: `${fam.how} (ported)`,
  };
}

/** Fallback-tier ported lifter — returns a COMPLETE result object (like tryHarvest). */
async function tryPorted(inputPath, detected, stage, stages, t0, buffer, lang) {
  if (!portedFamilyFor(detected.id)) return null;
  const fam = portedFamilyFor(detected.id);
  const r = await runPorted(detected.id, inputPath, { timeoutMs: Math.min(CONFIG.engineTimeoutMs, 180_000) });
  if (!r.ok) {
    stage('ported:miss', String(r.error || 'no recovery').slice(0, 160));
    return null;
  }
  const codeName = 'deobfuscated.lua';
  const post = postprocessFile(codeName, Buffer.from(r.output, 'utf8'));
  stage('ported:hit', `${post.data.length}B — ${r.how}`);
  return {
    ok: true,
    code: post.data.toString('utf8'),
    binaryOutput: false,
    outputBuffer: null,
    codeName,
    detected, stages, durationMs: Date.now() - t0, lang: lang === 'js' ? 'js' : 'lua',
    verification: verifyCode(post.data.toString('utf8'), { lang: lang === 'js' ? 'js' : 'lua', filename: codeName }),
    originalSize: buffer.length,
    recoveredSize: post.data.length,
    how: `${r.how} (ported, fallback)`,
    engine: await engine.probe(),
  };
}

async function runAutoRoute(inputPath, _detected, stage, inLen = 0) {
  stage('auto', 'engine auto pipeline (depth 6, packer chains included)');
  const b = await engine.autoRun(inputPath, { maxDepth: 6 });
  if (b.ok && sweepHitIsReal(b, inLen)) return { ...b, how: 'engine auto' };
  if (b.ok) stage('auto:echo', 'output ≈ input — not a real peel');
  if (b.workDir) await engine.cleanupWorkDir(b.workDir);
  const sweepDeadline = Date.now() + 30_000;
  stage('sweep', 'targeted engine lua families');
  for (const f of engine.ENGINE_LUA_FAMILIES) {
    if (Date.now() > sweepDeadline) { stage('sweep:budget', '30s sweep budget reached'); break; }
    const c = await engine.luaPeel(inputPath, f);
    if (c.ok && sweepHitIsReal(c, inLen)) { stage('sweep:hit', f); return { ...c, how: `lua sweep (${f})` }; }
    if (c.ok) stage('sweep:echo', `${f} — output ≈ input, not a real peel`);
    if (c.workDir) await engine.cleanupWorkDir(c.workDir);
  }
  return { ok: false, note: 'The engine auto pipeline (packer chains included) recovered nothing from this sample.' };
}

// Family-specific honest-wall notes for the newest-generation VM obfuscators.
const FAMILY_WALL_NOTES = {
  moonveil: 'MoonVeil 2.x is a full VM obfuscator — the original code is not present in the file at all. Detection is reliable. v1.9.0 behavioral VM lifting engages automatically when the dispatcher shape is captured (instruction stream + decrypted constant pool + opcode probing); builds it cannot capture fall back to the decrypted constant pool.',
  '77fuscator': '77fuscator 0.6.x ships a custom VM with control-flow flattening and encrypted constants. Detection is reliable. v1.9.0 behavioral VM lifting engages when the dispatcher is captured at runtime; otherwise the decrypted constant pool is delivered.',
  goofyscator: 'GoofyScator uses a polymorphic VM with proxy-locals and anti-tamper. Detection is reliable. v1.9.0 behavioral VM lifting engages when the dispatcher is captured at runtime; otherwise the decrypted constant pool is delivered.',
  ironveil: 'Ironveil is VM-based in current builds. Detection is reliable. v1.9.0 behavioral VM lifting engages when the dispatcher is captured at runtime; otherwise the decrypted constant pool is delivered.',
  xhider: 'Xhider wraps code in a MoonSec-style VM. Detection is reliable. v1.9.0 behavioral VM lifting engages when the dispatcher is captured at runtime; otherwise the decrypted constant pool is delivered.',
  '25ms': '25ms-branded builds route through VM obfuscators (often Luraph-family). v1.9.0 behavioral VM lifting engages when the dispatcher is captured at runtime; otherwise the decrypted constant pool is delivered.',
  moonsec_v3: "This MoonSec V3 build derives its constant-pool keys at runtime (escrow/anti-tamper). v1.9.0 behavioral VM lifting engages automatically: the jailed run captures the dispatcher, probes every opcode against the obfuscator's own handlers, and transpiles the bytecode into a runnable runner — decrypt-then-load variants still hand their full source to load() for complete recovery.",
  moonsec_v2: "This MoonSec V2 build derives its keys at runtime (escrow mode). The jailed VM runs this dispatcher end-to-end against a production-shaped Roblox environment (Is* probes return production booleans, executor-only methods read nil, PlaceId/JobId real-shaped) and replays its key schedule. v1.9.0 behavioral VM lifting: instruction stream + decrypted constant pool captured at the dispatcher, every opcode probed against the build's own handlers, bytecode transpiled into a runnable runner. Decrypt-then-load variants hand their full decrypted source to load() for complete recovery. The very newest anti-dump builds may still fragment.",
  clyde: 'Clyde wraps its payload behind a custom loader. The jailed dumper run captures decrypted load() chunks and the string pool, and the unconditional static peel recovers every readable constant — the .clyde command runs this chain end-to-end.',
  luast: 'LuaST (luast.clv.cloud) levels 1–3 are wrapper/string-array schemes. The static peel + jailed dumper run recover constants, captured chunks and readable structure — the .luast command runs this chain end-to-end.',
  asteria: 'Asteria v1.x drives the payload through a numbered function-table dispatcher. The jailed dumper captures the decrypted chunks and pool; the static peel recovers the constants.',
  catph: 'Catph builds on a Prometheus-lineage wrapper with an encoded-name bootstrap table. The pipeline sweeps the Prometheus engine family, then the jailed dumper + static peel recover the readable layer.',
  devlyx: 'Devlyx wraps its payload behind a branded loader. The jailed dumper captures decrypted load() chunks and the string pool; the static peel recovers every readable constant.',
  dexfuscator: 'Dexfuscator v5.x uses call-wrapping and encoded constants. The static peel + jailed dumper run recover the readable constants and any load() chunks.',
  realvux: 'RealVux builds resolve stdlib names through byte-arithmetic at runtime. The jailed dumper replays that resolution and captures the decrypted chunks and pool.',
  lps: 'LPS builds use a Prometheus-lineage VM wrapper with LuaJIT-style numeric literals. The pipeline sweeps the Prometheus engine family, then the jailed dumper + static peel recover the readable layer.',
};

function familyWallNote(detected) {
  return FAMILY_WALL_NOTES[detected?.id]
    || 'The engine could not peel this sample with any known strategy — it may use an unsupported scheme or encrypted bytecode beyond static recovery.';
}

async function runPyarmorRoute(inputPath, detected, stage, buffer) {
  stage('pyarmor-unpack', 'static unpack (v6/v7 hook + v8/v9-pro)');
  const a = await engine.pyarmorUnpack(inputPath);
  if (a.ok) {
    const pyc = (a.files || []).find((f) => f.name.toLowerCase().endsWith('.pyc'));
    if (pyc) {
      try {
        const d = await engine.pyDecompile(pyc.path);
        const best = d.files && d.files[0];
        if (best) {
          const buf = await engine.readCodeFile(best);
          const isRefused = buf.subarray(0, 4096).toString('utf8').includes('# decompile-error');
          stage(isRefused ? 'py-decompile:disasm' : 'py-decompile', best.name);
          if (d.workDir) await engine.cleanupWorkDir(d.workDir);
          if (a.workDir) await engine.cleanupWorkDir(a.workDir);
          return {
            ok: true,
            files: [{ name: best.name, path: best.path, size: best.size, buffer: buf }],
            how: isRefused ? 'pyarmor unpack + disasm fallback' : 'pyarmor unpack + pyc decompile',
          };
        }
        if (d.workDir) await engine.cleanupWorkDir(d.workDir);
      } catch { /* fall back to unpacked files */ }
    }
    return { ...a, how: 'pyarmor static unpack' };
  }
  stage('pyarmor:miss', `exit ${a.exitCode} — trying archive layout chain`);

  // v8/v9 ship pyarmor_runtime_* as a sibling directory — the unpack needs
  // that layout, so extract the user's archive and re-unpack each entry .py.
  if (buffer && buffer.subarray(0, 4).toString('latin1') === 'PK\x03\x04') {
    const b = await engine.autoRun(inputPath, { maxDepth: 3 });
    const entries = (b.all || [])
      .filter((f) => f.name.toLowerCase().endsWith('.py') && f.size > 0 && f.size < 2 * 1024 * 1024)
      .sort((x, y) => x.name.split('/').length - y.name.split('/').length)
      .slice(0, 5);
    for (const entry of entries) {
      const u = await engine.pyarmorUnpack(entry.path);
      if (u.ok) {
        stage('pyarmor-extract:hit', entry.name);
        if (b.workDir) await engine.cleanupWorkDir(b.workDir);
        // Reconstructed .pyc → try full source decompile; else deliver the
        // honest disasm fallback the engine emits.
        const pyc = u.files.find((f) => f.name.toLowerCase().endsWith('.pyc'));
        if (pyc) {
          const d = await engine.pyDecompile(pyc.path);
          const best = d.files[0];
          if (best) {
            const buf = await engine.readCodeFile(best);
            const isRefused = buf.subarray(0, 4096).toString('utf8').includes('# decompile-error');
            stage(isRefused ? 'py-decompile:disasm' : 'py-decompile', best.name);
            if (d.workDir) await engine.cleanupWorkDir(d.workDir);
            if (u.workDir) await engine.cleanupWorkDir(u.workDir);
            return {
              ok: true,
              // bytes already read — workdirs are reaped, so carry the buffer
              files: [{ name: best.name, path: best.path, size: best.size, buffer: buf }],
              how: isRefused ? 'pyarmor unpack + disasm fallback (source recovery refused placeholders)' : 'pyarmor unpack + pyc decompile',
            };
          }
          if (d.workDir) await engine.cleanupWorkDir(d.workDir);
        }
        if (u.workDir) await engine.cleanupWorkDir(u.workDir);
        return { ...u, how: 'pyarmor static unpack (bytecode)' };
      }
    }
    if (b.workDir) await engine.cleanupWorkDir(b.workDir);
  }

  return { ok: false, note: 'pyArmor unpack failed — v8/v9 builds ship a `pyarmor_runtime_*` folder that must be next to the script. Zip the WHOLE obfuscator output (script + runtime folder) and upload the zip.' };
}

async function webcrackRun(inputPath) {
  const outPath = path.join(os.tmpdir(), `bxbot-wc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.js`);
  const workerPath = fileURLToPath(new URL('./webcrack-worker.js', import.meta.url));
  const r = await spawnHardened(process.execPath, [workerPath, inputPath, outPath], {
    timeoutMs: 160_000,
    label: 'webcrack',
    maxBuffer: 8 * 1024 * 1024,
  });
  const st = await fsp.stat(outPath).catch(() => null);
  if (r.code === 0 && st && st.size > 0) {
    // Keep the temp file alive until readCodeFile() consumes it; the OS tmp
    // reaper (and run cleanup) handles the remainder.
    return { ok: true, files: [{ name: 'deobfuscated.js', path: outPath, size: st.size }], how: 'webcrack' };
  }
  return { ok: false, note: 'webcrack could not process this JavaScript.' };
}

async function runWebcrackRoute(inputPath, buffer, stage) {
  stage('webcrack', 'obfuscator.io / unminify / bundle unpack');
  const a = await webcrackRun(inputPath);
  if (a.ok) return a;
  stage('webcrack:miss', 'trying engine auto (JS pass)');
  const b = await engine.autoRun(inputPath, { maxDepth: 6 });
  if (b.ok) return { ...b, how: 'engine auto (JS)' };
  return { ok: false, note: a.note };
}
