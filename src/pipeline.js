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
import { CONFIG, ensureVarDir } from './config.js';
import { logger } from './logger.js';
import { detectService, guessLanguage, fullBufferHasMoonSecV3, serviceById } from './detect.js';
import { resolveForced } from './service-catalog.js';
import * as engine from './engine.js';
import { postprocessFile, beautifyCode } from './postprocess.js';
import { spawnHardened } from './security.js';
import { harvestConstants, harvestToLua, liftVM, reconstructPool } from './harvest.js';
import { hasLua53, runLua53Jailed } from './lua53-runner.js';
import { hasFulcrum, deobfuscateFulcrum } from './fulcrum.js';
import { hasCenturion, deobfuscateCenturion } from './centurion.js';
import { hasLuraph143, deobfuscateLuraph143 } from './luraph143.js';
import { hasLuraph14x, deobfuscateLuraph14x } from './luraph14x.js';
import { verifyCode } from './validate.js';
import { prometheusDeepPass } from './prometheus-deep.js';
import { transformLuauToLua, repairInvalidEscapes } from './luau-shim.js';
import { parsePayload, captureKeyCarriers, looksLikeLuraphInventory, formatReport } from './luraph15.js';
import { staticPeel } from './static-peel.js';
// v2.24.0: vendored OmniDBF family lifters (Clyde / LuaObf / Prostone /
// IronVeil / MoonVeil-static) — sandboxed worker bridge, see src/ported.js.
import { runPorted, portedFamilyFor, PORTED_FIRST } from './ported.js';
// v2.26.0: vendored upstream deobfuscator engines (vendor/external/),
// hardened child bridge — see src/external-engines.js.
import { runExternal, externalEngineFor, EXTERNAL_FIRST } from './external-engines.js';
import { liftFromHarvest } from './vm-lift.js';
import { jteDecompile, isLuauBytecode, isLuaBytecode, jteBinaryPresent } from './jte-lift.js';
import { unluauDecompile, isUnluauInput, unluauStatus } from './unluau.js';
import { liftFlatContainer, looksLikeFlatContainer } from './luraph-flat.js';
import { findWireBlobs, unwrapV14Wire, extractV14Pool } from './luraph14-wire.js';
import { residualObfuscation, detectLayers, peelSummary } from './layers.js';
import { makeReadableLua, makeReadableJs, readabilityScore } from './readable.js';
// AntiTamper V2 (v2.15.0): static defuse tier + reply-facing summary
import { neutralize as atNeutralize, defuseSummary } from './antitamper/index.js';
import * as atEvidence from './antitamper/evidence.js';
import { finalizeReadable } from './finalize.js';
import { isCleanSource } from './clean-input.js';
import {
  cacheKeyFor, cacheGet, cacheSet, cacheInflightGet, cacheInflightSet, cacheInflightDelete,
  cloneResult,
} from './result-cache.js';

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
    await new Promise((resolve, reject) => {
      const entry = { resolve, reject, timer: null };
      entry.timer = setTimeout(() => {
        const i = jobState.queue.indexOf(entry);
        if (i !== -1) jobState.queue.splice(i, 1);
        reject(Object.assign(new Error('job queue wait exceeded 60 seconds; retry shortly'), { code: 'busy' }));
      }, 60_000);
      entry.timer.unref?.();
      jobState.queue.push(entry);
    });
  }
  jobState.active += 1;
  try { return await fn(); } finally {
    jobState.active -= 1;
    const next = jobState.queue.shift();
    if (next) { clearTimeout(next.timer); next.resolve(); }
  }
}

/**
 * Full pipeline over an uploaded buffer — the v2.4.0 PEEL LOOP.
 * Repeatedly runs the single-pass core until the recovered code stops looking
 * obfuscated (or passes stop making progress), stacking a layer report:
 * { ok, code, layers[], inputLayers, layerSummary, readability, ... }
 *
 * v2.29.0: content-addressed LRU cache (result-cache.js) serves repeat uploads
 * instantly and de-duplicates concurrent identical jobs. The key includes
 * buffer hash + filename + hintId + forced family, so pinned/family-specific
 * results never collide; progress observers simply get a cache-hit stage.
 */
export async function deobfuscate(args = {}) {
  // The effective timeout is part of the cache identity: the same bytes run
  // under a different budget (tests, callers overriding CONFIG) must not share
  // a cached result.
  const key = cacheKeyFor({ ...args, timeoutMs: CONFIG.engineTimeoutMs });
  if (!key) return deobfuscateCore(args);
  const notifyHit = () => { try { args.onStage?.('cache-hit', 'identical input - serving cached result'); } catch { /* ignore */ } };
  const hit = cacheGet(key);
  if (hit) {
    const copy = cloneResult(hit);
    copy.cacheHit = true;
    notifyHit();
    return copy;
  }
  const pending = cacheInflightGet(key);
  if (pending) {
    const copy = cloneResult(await pending);
    copy.cacheHit = true;
    notifyHit();
    return copy;
  }
  const run = deobfuscateCore(args).then((result) => {
    if (result && result.ok) cacheSet(key, cloneResult(result));
    return result;
  });
  cacheInflightSet(key, run);
  try {
    return cloneResult(await run);
  } finally {
    cacheInflightDelete(key);
  }
}

async function deobfuscateCore({ buffer, filename = 'input.lua', hintId = null, forced = null, onStage = null }) {
  const staticLayers = detectLayers(buffer);
  const layerStack = [];
  const mergedStages = [];
  let current = buffer;
  let best = null;
  let bestResConf = Infinity;
  let totalMs = 0;

  return withJobSlot(async () => {
    // The budget belongs to the RUN, not the queue wait: start the clock after
    // this job owns a slot so a busy queue never eats its deobfuscation time.
    const loopT0 = Date.now();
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
          deadline: loopT0 + CONFIG.engineTimeoutMs,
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

      // A fallback (static-peel inventory) report is terminal: re-peeling a
      // generated report cannot recover more source and only burns another
      // full engine + VM-lift pass.
      if (r.isFallback) break;

      // A statically unwrapped v14 wire chunk is terminal too: the delivered
      // artifact is the loader's own VM-interpreter chunk, so re-peeling it
      // with generic static lanes only burns time and noise.
      if (r.terminal) break;

      const peelable = !r.binaryOutput && r.code && r.code.trim().length > 0
        && Date.now() - loopT0 < CONFIG.engineTimeoutMs - 5_000;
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
    // Never let a syntax-failed artifact ride as clean source: keep it, but
    // flag it partial so the reply downgrades the card instead of claiming
    // full recovery.
    if (!best.binaryOutput && best.verification?.status === 'failed') {
      best.isPartial = true;
      const note = 'Output failed syntax verification — delivered as an unverified artifact, not as recovered source.';
      if (!String(best.partialNote || '').includes('failed syntax verification')) {
        best.partialNote = best.partialNote ? `${best.partialNote} ${note}` : note;
      }
    }
    best.layers = layerStack;
    best.inputLayers = staticLayers;
    best.layerSummary = layerStack.length > 1
      ? peelSummary(layerStack)
      : (staticLayers.multi ? staticLayers.summary : null);
    // v2.20.0/v2.21.0 — readable-only finalize: forced re-indent (verify-gated)
    // + final readability re-score + the single canonical Lucid heading via
    // src/finalize.js (idempotent — never doubles).
    return finalizeOutput(best);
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
function finalizeOutput(best) {
  if (best.binaryOutput || !best.code || !best.code.trim()) return best;
  const lang = best.lang === 'js' ? 'js' : 'lua';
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
  // Canonical heading injection — finalize.js collapses pre-existing heading
  // variants and never duplicates (covers harvestToLua + this gate both running).
  best.code = finalizeReadable(best.code, lang);
  best.recoveredSize = Buffer.byteLength(best.code, 'utf8');
  return best;
}

/** Readability pass + residual scoring + layer-stack record for one peel iteration. */
function augmentIteration(r, i, bytesIn, layerStack) {
  let res = null;
  const lang = r.lang === 'js' ? 'js' : 'lua';
  if (!r.binaryOutput && r.code && r.code.trim()) {
    // Readability engine — every internal pass is verify-gated; the outer
    // gate re-verifies the combined result and reverts on any regression.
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
    try { r.readability = readabilityScore(r.code, lang); } catch { /* advisory */ }
    try { res = residualObfuscation(r.code, lang); } catch { res = null; }
    r.residual = res
      ? {
          obfuscated: Boolean(res.obfuscated),
          confidence: res.confidence,
          family: res.residualFamily?.name || null,
          signals: (res.signals || []).slice(0, 4).map((s) => s.label),
        }
      : null;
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

/**
 * Honest summary for Luraph v14 runtime-state capture results. Reflects only
 * what was actually captured in dev14.meta (state graph, payload, stub,
 * constant pool, verified lift) instead of assuming every artifact exists.
 */
function luraph14PartialNote(dev14, version) {
  const meta = (dev14 && dev14.meta) || {};
  const v = version || 'v14.x';
  const parts = [`Luraph ${v} runtime-state capture: the build's own VM ran inside the offline emulator with its interpreter instrumented.`];
  parts.push(`Deserialized state graph: ${meta.nodes || 0} tables${meta.protos ? ` (${meta.protos} proto-like tables, ${meta.instructions} instructions)` : ''}${meta.stateStrings ? `, ${meta.stateStrings} unique strings` : ''}.`);
  if (meta.payloadBytes) parts.push(`Decoded payload binary captured: ${meta.payloadBytes} bytes.`);
  if (meta.stubBytes) parts.push(`loadstring() chunk captured verbatim: ${meta.stubBytes} bytes.`);
  else parts.push('No loadstring() chunk was produced before the build stopped.');
  if (meta.constants) {
    const c = meta.constants;
    parts.push(`Constant pool: ${c.strings} strings, ${c.numbers} numbers, ${c.ints} int64s${c.bools ? `, ${c.bools} bools` : ''}.`);
  } else if (meta.payloadBytes) {
    parts.push('Constant pool not decoded (payload header/tag grammar not recognized for this build).');
  }
  if (meta.lift) {
    parts.push(`Instruction stream lifted to syntax-verified Lua (${meta.lift.reachable}/${meta.lift.instructions} reachable instructions across ${meta.lift.protos} protos).`);
  } else {
    parts.push(`Instruction-level lift not emitted: ${meta.liftRejected || 'the captured state does not match the recovered ISA/layout'}.`);
  }
  return parts.join(' ');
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

/** Parse a Luraph version string ("v15.2", "14.7", "v16") → {major, minor} | null. */
export function parseLuraphVersion(version) {
  const m = /^v?(\d+)(?:\.(\d+))?/i.exec(String(version || '').trim());
  if (!m) return null;
  return { major: Number(m[1]), minor: m[2] === undefined ? 0 : Number(m[2]) };
}

/** True for GoofyScator builds whose captured version is V11 or newer — the
 *  vendored 6-Pack devirtualizer only accepts V10 layouts. */
export function isGoofyV11(version) {
  const m = /^v?(\d+)/i.exec(String(version || '').trim());
  return Boolean(m && Number(m[1]) >= 11);
}

/** True when the detected Luraph major is >= 15 (v15.x and any future major
 *  take the dedicated v15 recovery lane first; engines miss honestly). */
export function isLuraphV15Plus(version) {
  const v = parseLuraphVersion(version);
  return Boolean(v && v.major >= 15);
}

/** True for Luraph >= v15.2 — the layout generation pes-151 targets. */
export function isLuraphV152Plus(version) {
  const v = parseLuraphVersion(version);
  return Boolean(v && (v.major > 15 || (v.major === 15 && v.minor >= 2)));
}

/** True for Luraph >= v15.1 — pes-151 lifts these layouts more reliably than
 *  the older ext engine (which only traces some v15.1 builds). */
export function isLuraphV151Plus(version) {
  const v = parseLuraphVersion(version);
  return Boolean(v && (v.major > 15 || (v.major === 15 && v.minor >= 1)));
}

/** True when version is Luraph v14.<minor in [lo,hi]>. */
export function isLuraphV14Minor(version, lo, hi) {
  const v = parseLuraphVersion(version);
  return Boolean(v && v.major === 14 && v.minor >= lo && v.minor <= hi);
}

/**
 * Single peel pass — one detect → route → engine run → fallbacks cycle over
 * the CURRENT buffer. Returns the same result document as v2.3.0.
 */
async function deobfuscateOnce({ buffer, filename = 'input.lua', hintId = null, forced = null, onStage = null, deadline = Infinity }) {
  const t0 = Date.now();
  return (async () => {
    const stages = [];
    let budgetHit = false;
    const remaining = () => deadline - Date.now();
    const canSpend = (ms = 1_500) => !Number.isFinite(deadline) || remaining() > ms;
    // Clamp a lane's timeout to the time left inside the outer budget, keeping
    // `reserveMs` for the always-available fallback (static peel / delivery).
    const laneBudget = (wantMs, reserveMs = 10_000) => {
      if (!Number.isFinite(deadline)) return wantMs;
      return Math.max(0, Math.min(wantMs, remaining() - reserveMs));
    };
    // Past the budget we stop STARTING new lanes; we never abort the whole
    // request. The pipeline always delivers its best recovery (or the
    // unconditional static peel) instead of throwing "time budget exceeded".
    const stage = (name, detail) => {
      if (Date.now() >= deadline) budgetHit = true;
      stages.push({ name, detail });
      logger.info({ detail }, `stage: ${name}`);
      if (onStage) { try { onStage(name, detail); } catch { /* ignore */ } }
    };
    const budgetNote = () => (budgetHit || (Number.isFinite(deadline) && remaining() <= 0)
      ? ` Time budget (${Math.round(CONFIG.engineTimeoutMs / 1000)}s) reached — later lanes were skipped so this result could still be delivered.`
      : '');

    const detection = detectService(buffer);
    // Whole-buffer MoonSec V3 safety net: detectService scans only the head
    // and tail windows; a large VM template can carry its watermark deeper in.
    if (detection.best?.service?.id !== 'moonsec_v3' && fullBufferHasMoonSecV3(buffer)) {
      const svc = serviceById('moonsec_v3');
      if (svc) {
        detection.best = {
          service: svc,
          score: 100,
          confidence: 99,
          evidence: ['MoonSec V3 marker (full-buffer scan)'],
          version: null,
        };
      }
    }

    // v2.29.0: GoofyScator V11+ builds carry a newer VM layout the vendored
    // V10 devirtualizer rejects (discovery pins version === 'V10'). Route
    // them to the dedicated honest best-effort lane instead of a known miss.
    if (detection.best?.service?.id === 'goofyscator' && isGoofyV11(detection.best.version)) {
      const svc = serviceById('goofyscator_v11');
      if (svc) {
        detection.best = {
          ...detection.best,
          service: svc,
          evidence: [...(detection.best.evidence || []), `GoofyScator ${detection.best.version} header`],
        };
      }
    }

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
        // Explicit version pins (e.g. .luraph_v15_2 → 'v15.2') let bannerless
        // builds hit their dedicated lane; otherwise keep the detected version.
        version: forced?.version || (sameFamily ? (detection.best?.version ?? null) : null),
      };
    }

    let lang = guessLanguage(buffer);
    // Heavily minified Lua VM wrappers can open with thousands of bytes of
    // table/function definitions and no `then`/`end` in the head window, which
    // makes the heuristic return 'unknown'. A confident Lua-family detection
    // is stronger evidence than that head-only guess.
    if (lang === 'unknown' && detection.best?.service?.lang === 'lua') lang = 'lua';

    // v2.29.0 clean-input fast path: already-readable, syntax-verified Lua/JS
    // with zero family/residual evidence is returned verbatim — no AntiTamper,
    // temp file, engine sweep or jailed VM run. Pinned family requests still
    // take the normal lanes. Tiny Lua snippets (e.g. `print("hi")`) often come
    // back as `unknown` from the head-window guess, so parse-verify them as Lua.
    if (!forced && !hintId && (lang === 'lua' || lang === 'js' || lang === 'unknown')) {
      const cleanCandidates = lang === 'unknown' ? ['lua'] : [lang];
      for (const cleanLang of cleanCandidates) {
        const clean = isCleanSource(buffer, { lang: cleanLang, filename, detection });
        if (!clean) continue;
        lang = clean.lang;
        stage('clean-input', `already-readable ${lang} source — no obfuscation signals (syntax verified)`);
        return {
          ok: true,
          cleanInput: true,
          code: clean.text,
          binaryOutput: false,
          outputBuffer: null,
          codeName: lang === 'js' ? 'clean.js' : 'clean.lua',
          detected: {
            id: 'unknown',
            name: 'No obfuscation detected',
            version: null,
            confidence: 0,
            tier: null,
            evidence: [],
            candidates: [],
          },
          stages,
          durationMs: Date.now() - t0,
          lang,
          verification: clean.verification,
          originalSize: buffer.length,
          recoveredSize: buffer.length,
          how: `clean input — ${lang === 'js' ? 'JavaScript' : 'Lua'} source already readable (no obfuscation detected)`,
          partialNote: 'No obfuscation was detected: the input already parses as clean source with zero obfuscation signals. It is returned verbatim (with the standard Lucid heading).',
          engine: null,
        };
      }
    }

    // ---- AntiTamper V2: static defuse tier (v2.15.0) ------------------------
    // Kill switches (LPH_CRASH / LPH_PRECHECK validators, fingerprint-gated
    // error gates, while-true spin bombs, pcall suicide threads) are defused
    // BEFORE any engine touches the source. Zero-hit sources pass through
    // byte-identical, and the neutralizer re-parses its own output so a
    // broken transform can never ship — a failed verify reverts to the
    // original bytes.
    let working = buffer;
    let atNote = '';
    if (lang === 'lua') {
      try {
        const at = atNeutralize(buffer.toString('utf8'));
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

    try {
      const chosen = detection.best?.service || null;
      const detected = {
        id: chosen?.id || 'unknown',
        name: chosen?.name || 'Unknown',
        version: detection.best?.version || null,
        confidence: detection.best?.confidence ?? 0,
        tier: chosen?.tier || null,
        evidence: detection.best?.evidence || [],
        candidates: detection.candidates,
      };

      let outcome = null;
      let portedMissNote = null; // v2.24.0: stub/miss message from the vendored lifter
      let externalMissNote = null; // v2.26.0: upstream engine unavailable/diagnostic
      // Best verified-but-incomplete Luraph recovery seen so far (native Rust
      // partial lift or pes-151 trace/partial). Retained across the generic
      // chain so it can be delivered — honestly labelled — instead of the
      // static peel when nothing completes. Complete results return early
      // and never reach this.
      let luraphPartial = null;
      // Tracks whether the priority v15 lane already ran the offline ext
      // engine on this input. A miss is not retried later by tryHarvest (the
      // duplicate run cost ~26s on large samples for the same empty result).
      let luraphExtAttempted = false;
      const keepLuraphPartial = (cand) => {
        if (!cand?.code) return;
        if (!luraphPartial || (cand.functions || 0) > (luraphPartial.functions || 0)) {
          luraphPartial = cand;
        }
      };
      const buildPartialReturn = async () => {
        // Only meaningful partials preempt the static peel: a 0-function
        // stub trace carries less signal than the peel's string/constant
        // inventory, so keep the peel for those.
        if (!luraphPartial?.code) return null;
        if (!((luraphPartial.functions || 0) > 0 || luraphPartial.code.length >= 2000)) return null;
        stage('luraph15:partial-return', `delivering verified partial recovery instead of static peel — ${luraphPartial.how}`);
        return {
          ok: true,
          code: luraphPartial.code,
          binaryOutput: false,
          outputBuffer: null,
          codeName: 'recovered-partial.lua',
          detected, stages, durationMs: Date.now() - t0, lang,
          verification: luraphPartial.verification || verifyCode(luraphPartial.code, { lang: 'lua', filename: 'recovered-partial.lua' }),
          originalSize: buffer.length,
          recoveredSize: luraphPartial.code.length,
          how: luraphPartial.how,
          partialNote: `${luraphPartial.partialNote || ''}${budgetNote()}`.trim(),
          engine: await engine.probe(),
        };
      };
      const route = pickRoute(detected, lang, buffer);
      stage('detect', `${detected.name} ${detected.version || ''} (${detected.confidence}%) → route ${route}${forcedSvc ? ` [forced via .${forced.tag}]` : ''}`);

      // v2.29.0: Unluau lane — Luau bytecode uploads (RSB1 container or raw
      // Luau chunk) decompile through Unluau.CLI when the binary is dropped
      // into deobfuscators/unluau/dist/; jte is the fallback, and when both
      // are missing the raw bytecode is delivered as an honest binary artifact.
      if (detected.id === 'unluau' || (forced?.id === 'unluau' && isUnluauInput(buffer))) {
        const uBudget = Math.max(1_000, laneBudget(60_000, 10_000));
        const u = await unluauDecompile(buffer, { timeoutMs: uBudget }).catch(() => null);
        if (u && u.ok && u.code && u.code.length > 8) {
          const post = postprocessFile('recovered.lua', Buffer.from(u.code, 'utf8'));
          const v = verifyCode(post.data.toString('utf8'), { lang: 'lua', filename: 'recovered.lua' });
          stage('unluau-decompile', `${buffer.length}-byte Luau bytecode → ${post.data.length}-byte source (${u.how})${v.status === 'verified' ? ', syntax verified' : ''}`);
          return {
            ok: true,
            code: post.data.toString('utf8'),
            binaryOutput: false,
            outputBuffer: null,
            codeName: 'recovered.lua',
            detected, stages, durationMs: Date.now() - t0, lang,
            verification: v,
            originalSize: buffer.length,
            recoveredSize: post.data.length,
            how: `Luau bytecode decompiled to source (${u.how})`,
            partialNote: `Input was ${buffer.length} bytes of compiled Luau bytecode (not source). It was decompiled to readable Lua with ${u.how}${v.status === 'verified' ? ' and syntax-verified' : '; syntax verification was not available'}.`,
            engine: await engine.probe(),
          };
        }
        const uMiss = (u && u.note) || 'Unluau.CLI unavailable or produced no output';
        stage('unluau-decompile:miss', uMiss);
        if (isLuauBytecode(buffer)) {
          const jte = await jteDecompile(buffer, { deobfuscate: true, flatten: true, timeoutMs: Math.max(1_000, laneBudget(30_000, 8_000)) }).catch(() => null);
          if (jte && jte.ok && jte.code && jte.code.length > 24) {
            const post = postprocessFile('recovered.lua', Buffer.from(jte.code, 'utf8'));
            const v = verifyCode(post.data.toString('utf8'), { lang: 'lua', filename: 'recovered.lua' });
            stage('jte-decompile', `${buffer.length}-byte Luau bytecode → ${post.data.length}-byte source (${jte.how})${v.status === 'verified' ? ', syntax verified' : ''}`);
            return {
              ok: true,
              code: post.data.toString('utf8'),
              binaryOutput: false,
              outputBuffer: null,
              codeName: 'recovered.lua',
              detected, stages, durationMs: Date.now() - t0, lang,
              verification: v,
              originalSize: buffer.length,
              recoveredSize: post.data.length,
              how: `Luau bytecode decompiled to source (${jte.how})`,
              partialNote: `Input was ${buffer.length} bytes of compiled Luau bytecode (not source). Unluau.CLI was unavailable (${uMiss}); the jte decompiler produced the source${v.status === 'verified' ? ' and it syntax-verified' : ''}.`,
              engine: await engine.probe(),
            };
          }
          stage('jte-decompile:miss', (jte && jte.note) || 'unavailable');
        }
        stage('unluau:raw-bytecode', 'delivering the bytecode artifact with no decompiler available');
        return {
          ok: true,
          code: '',
          binaryOutput: true,
          outputBuffer: buffer,
          codeName: 'recovered-luau.luac',
          detected, stages, durationMs: Date.now() - t0, lang,
          verification: { status: 'unverifiable', lang: 'bytecode', detail: 'Luau bytecode input — delivered as a binary artifact (no decompiler available)' },
          originalSize: buffer.length,
          recoveredSize: buffer.length,
          how: 'Luau bytecode input — no decompiler available (raw bytecode delivered)',
          partialNote: `Input is ${buffer.length} bytes of Luau bytecode, not source. Unluau.CLI could not decompile it (${uMiss}) and the jte fallback produced no source. The raw bytecode is attached; drop Unluau.CLI(.exe) into deobfuscators/unluau/dist/ (or set UNLUAU_BIN) and retry to get readable Lua.`,
          engine: await engine.probe(),
        };
      }

      // Luraph replica flat-container lift: the platform's supplied obfuscator
      // lowers standard Luau bytecode to a flat VM container inside the usual
      // two-LPH wire. Translate the VM words back to a standard Luau v14 chunk
      // and decompile it with jte to readable source. Runs before the v15
      // method-VM lanes; real v15 samples fail the fast container probe and
      // fall through unchanged.
      const wantsFlatLift = lang === 'lua'
        && (detected.id === 'luraph' || detected.id === 'tokrascript' || detected.id === 'unknown'
          || looksLikeFlatContainer(working));
      if (wantsFlatLift) {
        const flatBudget = laneBudget(20_000, 8_000);
        if (flatBudget >= 1_000) {
          let flat = null;
          try {
            flat = liftFlatContainer(working);
          } catch (e) {
            stage('luraph-flat:miss', String(e?.message || e).slice(0, 120));
          }
          if (flat?.luac) {
            stage('luraph-flat:lift', `flat VM container → standard Luau v14 bytecode (${flat.luac.length}B, ${flat.lps.length} protos)`);
            const jteBudget = Math.max(1_000, laneBudget(30_000, 8_000));
            const dec = await jteDecompile(flat.luac, { deobfuscate: true, flatten: true, timeoutMs: jteBudget });
            if (dec.ok && dec.code && dec.code.trim()) {
              const post = postprocessFile('recovered.lua', Buffer.from(dec.code, 'utf8'));
              stage('luraph-flat:hit', `${post.data.length}B — ${dec.how}`);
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
                how: 'Luraph flat-container bytecode lift + jte decompile',
                partialNote: `Flat VM container translated to standard Luau v14 bytecode (${flat.lps.length} protos) and decompiled by jte (${dec.how}). Heavily control-flow-flattened builds may still carry a state-machine dispatcher in the recovered source; run/verify it against the original behaviour.`,
                engine: await engine.probe(),
              };
            }
            stage('luraph-flat:jte-miss', dec.note || 'jte unavailable');
            // Honest partial: deliver the lifted standard Luau bytecode chunk.
            return {
              ok: true,
              code: '',
              binaryOutput: true,
              outputBuffer: flat.luac,
              codeName: 'recovered-luau-bc.luac',
              detected, stages, durationMs: Date.now() - t0, lang,
              verification: { status: 'unverifiable', lang: 'bytecode', detail: 'Luau v14 bytecode lifted from flat VM container' },
              originalSize: buffer.length,
              recoveredSize: flat.luac.length,
              how: 'Luraph flat-container bytecode lift (Luau v14 chunk; jte decompile unavailable)',
              partialNote: `The flat container was translated to a standard Luau v14 bytecode chunk (${flat.lps.length} protos, ${flat.luac.length}B), but the jte decompiler could not produce source (${dec.note || 'unavailable'}). The bytecode artifact is attached.`,
              engine: await engine.probe(),
            };
          }
        } else {
          stage('luraph-flat:miss', 'time budget reached — lane skipped');
        }
      }

      // v2.29.0 static Luraph v14 wire fast path: a v14 wire loader embeds its
      // payload as two base85+LZMA blobs with the exact `LPH:` + `LPH?` magics.
      // Decoding them in pure JS takes ~150ms — the same decrypted chunk the
      // jailed VM captures at load(). Without this lane the pipeline ran the
      // Python hybrid lifter for 30s+ first (which only re-emits this chunk)
      // and then a jailed VM run. Deliver the verified chunk + pool count now.
      if (lang === 'lua'
        && !((detected.id === 'luraph' || detected.id === 'tokrascript') && isLuraphV15Plus(detected.version))
        && (detected.id === 'luraph' || detected.id === 'tokrascript' || detected.id === 'unknown')) {
        try {
          const srcText = working.toString('utf8');
          const blobs = findWireBlobs(srcText);
          const isV14Wire = blobs.length === 2
            && blobs[0].text.startsWith('LPH:')
            && blobs[1].text.startsWith('LPH?');
          if (isV14Wire) {
            const wire = unwrapV14Wire(srcText);
            if (wire && !wire.error && wire.vmChunk && wire.vmChunk.length > 1000 && wire.data && wire.data.length > 1000) {
              const vmSource = Buffer.from(wire.vmChunk).toString('latin1');
              const art = classifyChunk(vmSource);
              if (art && art.kind === 'source') {
                let poolCount = 0;
                try { poolCount = extractV14Pool(wire.data || new Uint8Array(0)).strings.length; } catch { /* pool optional */ }
                const verification = verifyCode(art.code, { lang: 'lua', filename: 'recovered.lua' });
                if (verification.status === 'verified') {
                  const dataBytes = wire.data ? wire.data.length : 0;
                  stage('luraph14-wire:hit', `${art.code.length}B decrypted VM chunk + ${poolCount} pool strings (static base85+LZMA, ${dataBytes}B bytecode)`);
                  return {
                    ok: true,
                    code: art.code,
                    binaryOutput: false,
                    outputBuffer: null,
                    codeName: 'recovered.lua',
                    detected, stages, durationMs: Date.now() - t0, lang,
                    verification,
                    originalSize: buffer.length,
                    recoveredSize: art.code.length,
                    how: `Luraph ${detected.version || 'v14'} wire unwrapped statically — decrypted VM chunk (base85+LZMA)${poolCount ? ` + ${poolCount}-string constant pool` : ''}`,
                    isPartial: true,
                    terminal: true,
                    partialNote: `Wire decoded without executing the sample: the loader's payload chunk (${art.code.length} chars of Lua${art.lang === 'luau' ? '/Luau syntax normalized for delivery' : ''}) is recovered verbatim, together with a ${poolCount}-string constant pool in the ${dataBytes}-byte bytecode stream. This is the chunk the loader hands to loadstring(), compiled from the VM interpreter source — the protected program's own instructions are not lifted to source, so treat it as partial.`,
                    engine: await engine.probe(),
                  };
                }
              }
            }
          }
        } catch (e) {
          stage('luraph14-wire:miss', String(e?.message || e).slice(0, 120));
        }
      }

      // Run the dedicated offline v15 recovery before generic engines. On
      // production hosts the generic sweep can consume most of the request
      // budget before this known-good recovery is reached. Misses still fall
      // through to the existing engine and jailed-VM chain.
      const priorityLuraph15 = (detected.id === 'luraph' || detected.id === 'tokrascript')
        && isLuraphV15Plus(detected.version) && lang === 'lua';
      if (priorityLuraph15) {
        // Try the native Rust VM lifter first. This is the full capture + CFG/SSA
        // engine; the older Node/Python adapter below is a complementary
        // fallback. Incomplete traces are never promoted to a full-source hit.
        const rustBudget = laneBudget(75_000, 12_000);
        if (rustBudget >= 2_000) {
        stage('luraph15:rustvm-attempt', 'native Rust VM capture + symbolic CFG/SSA lift');
        try {
          const { runLuraphRust } = await import('./luraph-rust.js');
          const rustVm = await runLuraphRust(working.toString('utf8'), {
            timeoutMs: rustBudget,
            version: detected.version || 'v15.1',
          });
          if (rustVm?.complete) {
            stage('luraph15:rustvm-hit', rustVm.how);
            const post = postprocessFile('recovered.lua', Buffer.from(rustVm.code, 'utf8'));
            return {
              ok: true, code: post.data.toString('utf8'), binaryOutput: false,
              outputBuffer: null, codeName: 'recovered.lua', detected, stages,
              durationMs: Date.now() - t0, lang, verification: rustVm.verification,
              originalSize: buffer.length, recoveredSize: post.data.length,
              how: 'Luraph v15 native Rust VM devirtualization (complete CFG/SSA lift)',
              partialNote: `Native offline Rust VM lift: ${rustVm.functions} functions recovered, ${rustVm.unlifted} unlifted blocks.`,
              engine: await engine.probe(),
            };
          }
          stage('luraph15:rustvm-miss', rustVm?.how || 'native VM lifter unavailable or produced no verified full lift');
          if (rustVm?.code && !rustVm.complete) {
            // Verified but incomplete: keep as honest-partial candidate
            // instead of discarding it if every later engine also misses.
            keepLuraphPartial({
              code: rustVm.code,
              functions: rustVm.functions || 0,
              verification: rustVm.verification,
              how: `Luraph ${detected.version || 'v15.x'} partial recovery (native Rust VM ${rustVm.phase === 'trace' ? 'behaviour trace' : 'incomplete CFG/SSA lift'}: ${rustVm.functions || 0} functions, ${rustVm.unlifted ?? '?'} unlifted blocks)`,
              partialNote: `Only a partial recovery was produced by the native offline VM lifter (${rustVm.functions || 0} functions, ${rustVm.unlifted ?? '?'} unlifted blocks${rustVm.unliftedDetails?.length ? `; e.g. ${rustVm.unliftedDetails[0]}` : ''}). This is not guaranteed complete source.`,
            });
          }
        } catch (e) {
          stage('luraph15:rustvm-miss', String(e?.message || e).slice(0, 140));
        }
        } else {
          stage('luraph15:rustvm-miss', 'time budget reached — lane skipped');
        }
        // pes-151 lifts both the v15.2 layout (outer factory + maker returning
        // the VM closure directly) and real v15.1 builds that the older ext
        // engine only traces. Run pes BEFORE ext for v15.1+; for v15.0 keep
        // the faster ext engine first and use pes when ext only produces a
        // trace/incomplete result. Each engine runs at most once here, sized
        // by the remaining budget.
        const preferPes = isLuraphV151Plus(detected.version);
        const remainingMs = () => deadline - Date.now();
        let pesTried = false;
        const tryPes152 = async () => {
          pesTried = true;
          const pesBudget = laneBudget(70_000, 10_000);
          if (pesBudget < 2_000) {
            stage('luraph15:pes-miss', 'time budget reached — lane skipped');
            return null;
          }
          stage('luraph15:pes-attempt', 'vendored pes-151 v15.2 devirtualizer (offline harness)');
          try {
            const { runPes152 } = await import('./luraph152-pes.js');
            const pes = await runPes152(working.toString('utf8'), {
              timeoutMs: pesBudget,
              version: detected.version || 'v15.2',
            });
            if (pes?.complete) {
              stage('luraph15:pes-hit', `${pes.code.length} bytes — ${pes.how}`);
              const post = postprocessFile('recovered.lua', Buffer.from(pes.code, 'utf8'));
              return {
                ok: true, code: post.data.toString('utf8'), binaryOutput: false,
                outputBuffer: null, codeName: 'recovered.lua', detected, stages,
                durationMs: Date.now() - t0, lang, verification: pes.verification,
                originalSize: buffer.length, recoveredSize: post.data.length,
                how: `Luraph ${detected.version || 'v15.2'} devirtualization (vendored pes-151 CFG+SSA lift)`,
                partialNote: `Source reconstructed by the vendored pes-151 offline devirtualizer (${pes.how}).`,
                engine: await engine.probe(),
              };
            }
            if (pes?.code) {
              stage('luraph15:pes-partial', pes.how);
              keepLuraphPartial({
                code: pes.code,
                functions: pes.functions || 0,
                verification: pes.verification,
                how: `Luraph ${detected.version || 'v15.2'} partial recovery (vendored pes-151 ${pes.phase === 'trace' ? 'behaviour trace' : 'incomplete lift'}: ${pes.functions || 0} functions, ${pes.unlifted ?? '?'} unlifted)`,
                partialNote: `Only a partial recovery was produced by the vendored pes-151 devirtualizer (${pes.functions || 0} functions, ${pes.unlifted ?? '?'} unlifted blocks). ${pes.phase === 'trace' ? 'This is a behaviour trace of what executed in the offline harness, not complete source.' : 'This is not guaranteed complete source.'}`,
              });
            } else {
              stage('luraph15:pes-miss', 'pes-151 unavailable or produced no verified output');
            }
          } catch (e) {
            stage('luraph15:pes-miss', String(e?.message || e).slice(0, 140));
          }
          return null;
        };
        if (preferPes) {
          const pesHit = await tryPes152();
          if (pesHit) return pesHit;
        }
        const extBudget = laneBudget(60_000, 10_000);
        if (extBudget >= 2_000) {
        stage('luraph15:ext-attempt', 'priority offline v15 recovery before generic engines');
        try {
          const { runExtDeobf, probeExtEngine } = await import('./luraph15-ext.js');
          const extProbe = probeExtEngine();
          if (!extProbe.available) {
            // Surface WHY the priority lane is unavailable (python/luau/vendor)
            // instead of a generic miss — essential on minimal VPS hosts.
            stage('luraph15:ext-miss', `unavailable: ${extProbe.reason}`);
          } else {
          luraphExtAttempted = true;
          const ext = await runExtDeobf(working.toString('utf8'), {
            // Never let a slow/mismatched vendor phase monopolize the whole
            // request. Leave room for the bounded VM fallback and response.
            timeoutMs: extBudget,
            version: detected.version,
          });
          if (ext?.code) {
            // An ext trace/incomplete result is only a partial recovery; let
            // pes-151 try for a real CFG+SSA lift before accepting it.
            const extPartial = ext.phase === 'trace' || ext.complete === false;
            if (extPartial && !pesTried) {
              const pesHit = await tryPes152();
              if (pesHit) return pesHit;
            }
            stage('luraph15:ext-hit', `${ext.code.length} bytes — ${ext.how}`);
            const post = postprocessFile('recovered.lua', Buffer.from(ext.code, 'utf8'));
            const postCode = post.data.toString('utf8');
            const verification = verifyCode(postCode, { lang: 'lua', filename: 'recovered.lua' });
            return {
              ok: true, code: postCode, binaryOutput: false,
              outputBuffer: null, codeName: 'recovered.lua', detected, stages,
              durationMs: Date.now() - t0, lang, verification,
              originalSize: buffer.length, recoveredSize: post.data.length,
              how: ext.phase === 'trace'
                ? (ext.complete
                  ? 'Luraph v15 devirtualization (offline behaviour trace; run completed)'
                  : 'Luraph v15 partial behaviour trace (emulator run aborted)')
                : 'Luraph v15 devirtualization (offline CFG+SSA lift)',
              isPartial: ext.phase === 'trace',
              partialNote: ext.phase === 'trace'
                ? `Only statements observed in the offline emulator are included; this is not guaranteed complete source. Run status: ${ext.runStatus || 'unknown'}.`
                : `Source reconstructed by offline CFG+SSA devirtualization (${ext.how}).`,
              engine: await engine.probe(),
            };
          }
          stage('luraph15:ext-miss', 'priority offline devirtualizer did not match; continuing generic recovery');
          }
        } catch (e) {
          stage('luraph15:ext-miss', String(e?.message || e).slice(0, 120));
        }
        } else {
          stage('luraph15:ext-miss', 'time budget reached — lane skipped');
        }
        if (!pesTried && remainingMs() > 45_000) {
          // v15/v15.1 layouts the ext engine missed sometimes still lift in
          // pes-151 (different vmmap/driver generation). Bounded, once.
          const pesHit = await tryPes152();
          if (pesHit) return pesHit;
        }
      }

      // Dedicated static/hybrid engines for Fulcrum, Centurion v6, and Luraph v14.6–14.9
      const fulcrumBudget = laneBudget(90_000, 8_000);
      if (detected.id === 'fulcrum' && hasFulcrum() && fulcrumBudget >= 2_000) {
        stage('fulcrum', 'static CFF + minilua string decryption + SSA + CFG structuring');
        const ful = await deobfuscateFulcrum(working.toString('utf8'), { filename, timeoutMs: fulcrumBudget });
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
      const centurionBudget = laneBudget(60_000, 8_000);
      if (detected.id === 'centurion' && hasCenturion() && centurionBudget >= 2_000) {
        stage('centurion', 'Centurion v6 static AST factory extraction');
        const cent = await deobfuscateCenturion(working.toString('utf8'), { filename, timeoutMs: centurionBudget });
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
            partialNote: 'Centurion v6 static factory functions extracted (VM boot sequence not reconstructed statically).',
            engine: await engine.probe(),
          };
        }
        stage('centurion:miss', 'falling through to standard pipeline');
      }
      const l14xBudget = Math.min(
        Math.max(15_000, Math.floor(CONFIG.engineTimeoutMs * 0.5)),
        laneBudget(45_000, 20_000),
      );
      if ((detected.id === 'luraph' || detected.id === 'tokrascript') && isLuraphV14Minor(detected.version, 6, 99) && hasLuraph14x() && l14xBudget >= 2_000) {
        stage('luraph14x', `hybrid CFG+trace devirtualizer (${detected.version})`);
        // Bound this lane to half the engine budget: a miss must leave room
        // for the jailed VM capture lane (which recovers v14.8 at load()).
        const l14x = await deobfuscateLuraph14x(working.toString('utf8'), { version: detected.version, filename, timeoutMs: l14xBudget });
        // v2.29.0 honesty+quality gate: a hybrid lift whose output does not
        // parse as Lua is not deliverable "recovered source". Reject the hit
        // and let the remaining lanes (chunk-capture / static peel) supply a
        // syntax-verified artifact instead of shipping a broken 58KB blob.
        if (l14x && l14x.ok && l14x.code && l14x.verification?.status === 'failed') {
          stage('luraph14x:rejected', `${l14x.code.length} bytes failed Lua syntax verification (${String(l14x.verification.detail || '').slice(0, 90)}) — falling through`);
        } else if (l14x && l14x.ok && l14x.code) {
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
            ...(l14x.partial ? {
              partialNote: 'Behaviour trace only: statements observed during the emulated run are re-emitted; untaken branches are missing, so this is not complete source.',
            } : { partialNote: 'Source lifted statically by the hybrid CFG+trace devirtualizer; verify against runtime behaviour.' }),
            engine: await engine.probe(),
          };
        }
        stage('luraph14x:miss', 'falling through to standard pipeline');
      }

      if (route === 'pyarmor') outcome = await runPyarmorRoute(inputPath, detected, stage, buffer, deadline);
      else if (route === 'webcrack') outcome = await runWebcrackRoute(inputPath, buffer, stage, deadline);
      else if (route === 'external') outcome = await runExternalRoute(inputPath, detected, stage, buffer.length, deadline);
      else if (route === 'ported') outcome = await runPortedRoute(inputPath, detected, stage, buffer.length, deadline);
      else if (route === 'lua-engine') outcome = await runLuaEngineRoute(inputPath, detected, stage, buffer.length, deadline);
      else outcome = await runAutoRoute(inputPath, detected, stage, buffer.length, deadline);
      // Preserve lifter miss notes (stub messages etc.) — the fallback tiers
      // below replace `outcome`, so they ride separately.
      if (route === 'ported' && !outcome.ok && outcome.portedNote) portedMissNote = outcome.portedNote;
      if (route === 'external' && !outcome.ok) {
        if (outcome.portedNote) {
          portedMissNote = outcome.portedNote;
          // runExternalRoute only sets portedNote when the upstream engine was
          // unavailable (missing runtime/binary) — always surface that reason in
          // the fallback note instead of implying the sample failed to match.
          if (!externalMissNote) externalMissNote = outcome.portedNote;
        }
        // Surface the engine's own failure (crash, decompile error, missing
        // runtime) in the static-peel fallback note instead of a generic wall.
        if (!externalMissNote && outcome.externalNote) externalMissNote = outcome.externalNote;
      }

      if (!outcome.ok) {
        // Last resort: opposite toolchain — engine auto for JS-looking input
        // that webcrack refused, webcrack for engine-refused JS-ish output…
        if (route !== 'auto' && route !== 'lua-engine') {
          const fbBudget = laneBudget(CONFIG.engineTimeoutMs, 10_000);
          if (fbBudget >= 1_500) {
            stage('fallback:auto', 'final generic engine pass');
            const fb = await engine.autoRun(inputPath, { maxDepth: 6, timeoutMs: fbBudget });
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
        }
        if (route !== 'webcrack' && !outcome.ok && looksLikeJs(buffer) && canSpend(2_000)) {
          const wcBudget = laneBudget(160_000, 8_000);
          const wc = await webcrackRun(inputPath, wcBudget);
          if (wc.ok) outcome = { ...wc, how: 'webcrack (fallback)' };
        }
      }

      const durationMs = Date.now() - t0;
      if (!outcome.ok || !outcome.files.length) {
        // Luraph v10–v14 runtime-state devirtualizer: run the build's own VM
        // inside the offline emulator with its deserializer / payload decoder
        // / loadstring hooked (no hook sites → instant miss). This is the
        // same lane the engine-output path uses, but reachable even when the
        // generic engine only echoed the input (legacy/minimal engine builds).
        if (lang === 'lua'
          && (detected.id === 'luraph' || detected.id === 'tokrascript')
          && !isLuraphV15Plus(detected.version)) {
          const dev14Budget = laneBudget(60_000, 8_000);
          if (dev14Budget >= 1_500) {
            stage('luraph14:state-devirt', 'runtime-state capture — deserialized program + decoded payload + loadstring chunk');
            let dev14 = null;
            try {
              const { runLuraph14Devirt } = await import('./luraph14.js');
              dev14 = await runLuraph14Devirt(working.toString('latin1'), {
                timeoutMs: dev14Budget,
                version: detected.version || 'v14',
              });
            } catch (e) {
              stage('luraph14:state-devirt:miss', String(e?.message || e).slice(0, 120));
            }
            if (dev14 && dev14.code && dev14.code.length > 200) {
              stage('luraph14:state-devirt:hit', `${dev14.code.length} bytes — ${dev14.how}`);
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
                partialNote: luraph14PartialNote(dev14, detected.version || 'v14.x'),
                engine: await engine.probe(),
              };
            }
            if (!dev14) stage('luraph14:state-devirt:miss', 'runtime-state capture produced nothing');
          }
        }
        // Last tier: jailed dynamic constant harvest (escrow builds decrypt
        // their string pool at VM init — capture it without running anything
        // outside the sandbox).
        const h = await tryHarvest(inputPath, detected, lang, stage, stages, t0, buffer, filename, deadline, { skipLuraphExt: luraphExtAttempted });
        if (h) {
          const note = budgetNote();
          return note ? { ...h, partialNote: `${h.partialNote || ''}${note}`.trim() } : h;
        }
        // v2.24.0: vendored OmniDBF static lifter (MoonVeil envelope peel and
        // any non-PORTED_FIRST family). Skip if route === 'ported' already ran it.
        if (route !== 'external') {
          const efb = await tryExternal(inputPath, detected, stage, stages, t0, buffer, lang, deadline);
          if (efb) return efb;
        }
        if (route !== 'ported') {
          const pfb = await tryPorted(inputPath, detected, stage, stages, t0, buffer, lang, deadline);
          if (pfb) return pfb;
        }
        const l143Budget = laneBudget(60_000, 8_000);
        if ((detected.id === 'luraph' || detected.id === 'tokrascript') && isLuraphV14Minor(detected.version, 1, 3) && hasLuraph143() && l143Budget >= 2_000) {
          stage('luraph143', `Luraph ${detected.version} static payload decoder & disassembler`);
          const l143 = await deobfuscateLuraph143(working.toString('utf8'), { timeoutMs: l143Budget });
          if (l143 && l143.ok && l143.code) {
            stage('luraph143:hit', `${l143.code.length} bytes — ${l143.how}`);
            return {
              ok: true,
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
        // A verified partial Luraph recovery beats the static peel: it is
        // real lifted/traced source, honestly labelled as partial.
        const partial1 = await buildPartialReturn();
        if (partial1) return partial1;
        // FINAL FALLBACK: unconditional pure-JS static peel. No walls — every
        // supported service produces output. The user always gets a paste with
        // every recoverable string, decoded payload, function name and numeric
        // constant packaged as valid Lua/JS so verification passes.
        stage('static-peel', 'unconditional best-effort static extraction (no walls)');
        const peeled = staticPeel(buffer, {
          detected,
          lang,
          note: externalMissNote || portedMissNote || outcome.note || familyWallNote(detected),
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
          partialNote: `${peeled.partialNote || ''}${budgetNote()}`.trim(),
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
        // Accuracy gates (v2.28.0): reject passthrough/near-passthrough echoes,
        // junk expansions, syntax-failed outputs and still-obfuscated wrappers
        // before they can be picked as the delivered result.
        const evaluated = evaluateEngineCandidate(raw, {
          working,
          shimLine: shim.shimLine,
          detectedId: detected.id,
          verifyLang,
          inputLength: buffer.length,
          fileName: f.name,
        });
        if (!evaluated.accept) {
          stage(`accuracy:${evaluated.kind}`, `candidate ${i + 1}/${candidateCount} (${f.name}) rejected — ${evaluated.reason}`);
          continue;
        }
        picked = {
          name: f.name,
          data: evaluated.post.data,
          post: evaluated.post,
          verification: evaluated.verification,
          binaryOutput: evaluated.binaryOutput,
          path: f.path,
        };
        if (evaluated.verification.status === 'verified') stage('verify', evaluated.verification.detail);
        else stage('verify', `${evaluated.verification.status} — ${evaluated.verification.detail}`);
        break; // first accepted candidate is verified source or a binary artifact
      }

      if (!picked) {
        // Every candidate was a passthrough echo — try the dynamic harvester.
        stage('passthrough-guard', 'all engine outputs identical to input');
        const h = await tryHarvest(inputPath, detected, lang, stage, stages, t0, buffer, filename, deadline, { skipLuraphExt: luraphExtAttempted });
        if (h) {
          const note = budgetNote();
          return note ? { ...h, partialNote: `${h.partialNote || ''}${note}`.trim() } : h;
        }
        // v2.26.0: upstream external engine fallback (passthrough path too).
        if (route !== 'external') {
          const efb = await tryExternal(inputPath, detected, stage, stages, t0, buffer, lang, deadline);
          if (efb) return efb;
        }
        // v2.24.0: vendored static lifter fallback (passthrough path too).
        const pfb = await tryPorted(inputPath, detected, stage, stages, t0, buffer, lang, deadline);
        if (pfb) return pfb;
        const partial2 = await buildPartialReturn();
        if (partial2) return partial2;
        // FINAL FALLBACK: unconditional pure-JS static peel. No walls here
        // either — passthrough echoes mean the engine returned the input
        // verbatim, so the static peel is the honest, useful output.
        stage('static-peel', 'unconditional best-effort static extraction (passthrough guard)');
        const peeled = staticPeel(buffer, {
          detected,
          lang,
          note: portedMissNote || externalMissNote || 'engine output was identical to input — delivering the static peel instead',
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
          partialNote: `${peeled.partialNote || ''}${budgetNote()}`.trim(),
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
      // tokrascript is the Luraph v14 numeric preset — the full Luraph devirt
      // chain (chunk capture → v15 ext → v10-14 state-devirt → trace sweep →
      // payload inventory) applies verbatim; only the id differs.
      if ((detected.id === 'luraph' || detected.id === 'tokrascript') && !binaryOutput) {
        const verStr = detected.version || '';
        const isV15 = isLuraphV15Plus(verStr);
        const isV14OrTokra = /^v1[0-4]/.test(verStr) || detected.id === 'tokrascript';
        const budgetLeft = () => Math.max(0, laneBudget(150_000, 8_000));

        try {
          // Fast path for Luraph v15: try vendored CFG+SSA/trace devirtualizer FIRST
          // (~10s) before burning up to 120s in Fengari vm-lift.
          if (isV15 && !priorityLuraph15 && budgetLeft() >= 1_500) {
            stage('luraph15:ext-attempt', 'vendored v15 devirtualizer (full-source lift)');
            let ext = null;
            let extUnavailable = false;
            try {
              const { runExtDeobf, probeExtEngine } = await import('./luraph15-ext.js');
              const extProbe = probeExtEngine();
              if (!extProbe.available) {
                extUnavailable = true;
                stage('luraph15:ext:miss', `unavailable: ${extProbe.reason}`);
              } else {
                ext = await runExtDeobf(buffer.toString('utf8'), {
                  timeoutMs: budgetLeft(),
                  version: verStr || 'v15',
                });
              }
            } catch (e) {
              stage('luraph15:ext:miss', String(e.message || e).slice(0, 120));
            }
            if (ext) {
              stage('luraph15:ext', ext.how);
              const post = postprocessFile('recovered.lua', Buffer.from(ext.code, 'utf8'));
              if (outcome.workDir) await engine.cleanupWorkDir(outcome.workDir);
              const tracePhase = ext.phase === 'trace';
              const postCode = post.data.toString('utf8');
              return {
                ok: true,
                code: postCode,
                binaryOutput: false,
                outputBuffer: null,
                codeName: 'recovered.lua',
                detected, stages, durationMs: Date.now() - t0, lang,
                verification: verifyCode(postCode, { lang: 'lua', filename: 'recovered.lua' }),
                originalSize: buffer.length,
                recoveredSize: post.data.length,
                how: tracePhase
                  ? (ext.complete
                    ? 'Luraph v15 devirtualization (vendored behaviour trace; run completed)'
                    : 'Luraph v15 partial behaviour trace (emulator run aborted)')
                  : 'Luraph v15 devirtualization (vendored CFG+SSA lift)',
                isPartial: tracePhase,
                partialNote: tracePhase
                  ? `Only statements observed in the offline emulator are included; this is not guaranteed complete source. Run status: ${ext.runStatus || 'unknown'}. (${ext.how})`
                  : `Source reconstructed by the vendored CFG+SSA devirtualizer (${ext.how}).`,
                engine: await engine.probe(),
              };
            }
            if (!extUnavailable) stage('luraph15:ext:miss', 'vendored engine could not lift this layout');
          }

          const h = await runLift(inputPath, detected, stage, deadline);
          // v2.18.2 — Luraph v14.7 wire: the worker statically unwrapped the
          // base85+LZMA wire (VM interpreter source + program bytecode + full
          // constant pool).
          if (h && h.v14wire) {
            const artV14 = pickChunkArtifact(h);
            if (artV14 && artV14.kind === 'source') {
              stage('luraph14:wrecovery', `wire unwrapped statically: VM source ${h.v14wire.vmBytes}B + bytecode ${h.v14wire.dataBytes}B + ${h.v14wire.pool}-string pool`);
              const poolLua = harvestToLua(h, { detectedName: detected.name, version: verStr });
              return {
                ok: true,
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
            stage('luraph15:chunk-capture', `${art.kind} captured at load() — complete recovery`);
            if (art.kind === 'source') {
              data = Buffer.from(art.code, 'utf8');
              chunkVerifyOverride = verifyCode(art.code, { lang: art.lang === 'js' ? 'js' : 'lua', filename: 'recovered.lua' });
              luraphNote = `Luraph ${verStr || 'v15.x'} devirtualization: **full source recovered** — the loader decrypted its payload inside the jailed VM and handed it to load()/loadstring(). The code below is the complete original script${art.lang === 'luau' ? ' (Luau syntax normalized)' : ''}; ${h.strings.length} pool strings were also decrypted.`;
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
            // v2.6.0: runtime-state devirtualizer for Luraph v10–v14 payload
            // VMs — runs the build's own VM inside the offline emulator with
            // its interpreter instrumented: captures the deserialized program
            // (protos, opcode maps, operand columns, pools), the decoded
            // payload binary from the build's own decoder, and the
            // loadstring() chunk. Emits a verified readable document. Falls
            // through to the older trace sweep on any miss.
            const dev14Budget = laneBudget(120_000, 8_000);
            let dev14 = null;
            if (dev14Budget >= 1_500) {
            stage('luraph14:state-devirt', 'runtime-state capture — deserialized program + decoded payload + loadstring chunk');
            try {
              const { runLuraph14Devirt } = await import('./luraph14.js');
              dev14 = await runLuraph14Devirt(buffer.toString('latin1'), {
                timeoutMs: dev14Budget,
                version: detected.version || 'v14',
              });
            } catch (e) {
              stage('luraph14:state-devirt:miss', String(e.message || e).slice(0, 120));
            }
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
                partialNote: `${luraph14PartialNote(dev14, detected.version || 'v14.x')}${dev14.meta && dev14.meta.nestedMagics && dev14.meta.nestedMagics.length ? ` Multi-layer scan: nested container magics found (${dev14.meta.nestedMagics.map((x) => x.magic).join(', ')}).` : ' Multi-layer scan: no second container layer inside the payload.'}`,
                engine: await engine.probe(),
              };
            }
            stage('luraph14:state-devirt:miss', 'runtime-state capture produced nothing — falling back to trace sweep');
            // v2.5.0: vendored behaviour-trace sweep for Luraph v10–v14 VM
            // builds. The payload-VM layout resists static lifting, but the
            // build RUNS in the vendored offline emulator: executed statements
            // are recorded as real source, every loadstring() chunk is
            // captured, and HttpGet URLs the loader hits are fetched and
            // their real responses injected for a second pass (multi-layer
            // payloads materialize as chunks). Delivers: verified source
            // chunk > statement trace; on a total miss the payload-inventory
            // fallback below still runs.
            const sweepBudget = laneBudget(120_000, 8_000);
            let sweep = null;
            if (sweepBudget >= 1_500) {
            stage('luraph14:trace-sweep', 'vendored offline emulator — statement + chunk + URL sweep');
            try {
              const { runExtTrace } = await import('./luraph15-ext.js');
              const base = path.basename(filename || '');
              const placeId = (/(?:^|[^0-9])(\d{6,12})[^0-9]*\.\w{0,5}$/.exec(base) || [])[1] || null;
              sweep = await runExtTrace(buffer.toString('utf8'), {
                timeoutMs: sweepBudget,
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
                if (outcome.workDir) await engine.cleanupWorkDir(outcome.workDir);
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
                if (outcome.workDir) await engine.cleanupWorkDir(outcome.workDir);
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
              const luauBin = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'luau');
              const capBudget = laneBudget(150_000, 8_000);
              const cap = capBudget >= 1_500
                ? await captureLuraph15(buffer.toString('utf8'), { luauBin, timeoutMs: capBudget })
                : { ok: false };
              if (cap.ok) {
                devirt = devirtFromCapture(cap, { detectedName: detected.name, version: detected.version || 'v15.x' });
              }
            } catch (e) {
              stage('luraph15:luau-devirt:miss', String(e.message || e).slice(0, 120));
            }
            if (devirt && devirt.ok) {
              stage('luraph15:luau-devirt', `${devirt.applied} decrypts replayed, ${devirt.decrypted}/${devirt.total} instructions decrypted, ${devirt.consts} strings`);
              if (outcome.workDir) await engine.cleanupWorkDir(outcome.workDir);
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

      // Output consumed — reap the engine workdir and temp artifacts.
      if (outcome.workDir) await engine.cleanupWorkDir(outcome.workDir);
      if (!binaryOutput) { try { await fsp.rm(best.path, { force: true }); } catch { /* tmp */ } }

      return {
        ok: true,
        code: binaryOutput ? '' : data.toString('utf8'),
        binaryOutput,
        outputBuffer: binaryOutput ? data : null,
        codeName: best.name,
        detected, stages, durationMs, lang,
        verification: chunkVerifyOverride || picked.verification,
        originalSize: buffer.length,
        recoveredSize: data.length,
        how: outcome.how || 'engine',
        ...(outcome.isPartial ? { isPartial: true } : {}),
        partialNote: luraphNote
          ? `${luraphNote}${budgetNote()}`
          : (outcome.partialNote ? `${outcome.partialNote}${budgetNote()}`.trim() : (budgetNote().trim() || undefined)),
        engine: await engine.probe(),
      };
    } finally {
      try { await fsp.rm(inDir, { recursive: true, force: true }); } catch { /* best effort */ }
    }
  })();
}

function pickRoute(detected, lang, buffer) {
  if (detected.id === 'pyarmor') return 'pyarmor';
  // v2.26.0: the eight upstream engines in vendor/external/ take the first
  // shot for their own families; a miss falls through to the ported lifter,
  // Rust engine, jailed harvest and static peel.
  if (EXTERNAL_FIRST.has(detected.id)) return 'external';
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
  'luarmor', 'luaguard',
  'clyde', 'luast', 'asteria', 'catph', 'devlyx', 'dexfuscator', 'realvux', 'lps',
  'leakd', 'aqua', 'goofyscator_v11', 'prostone', 'fulcrum',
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
    // v2.29.0: Luau bytecode goes to Unluau.CLI first when present (the
    // dedicated Luau bytecode decompiler), then jte; standard \x1bLua chunks
    // stay with jte. Captured bytecode chunks come back as readable source
    // when a decompiler is available; otherwise the raw-bytecode artifact
    // below is delivered with an honest note naming what was missing.
    const buf = Buffer.from(art.text, 'latin1');
    const decompilers = [];
    if (isUnluauInput(buf)) decompilers.push({ kind: 'unluau', label: 'Unluau.CLI', run: () => unluauDecompile(buf, { timeoutMs: 60_000 }) });
    if (isLuauBytecode(buf) || isLuaBytecode(buf)) decompilers.push({ kind: 'jte', label: 'jte', run: () => jteDecompile(buf, { deobfuscate: true, flatten: true }) });
    for (const dec of decompilers) {
      const r = await dec.run().catch(() => null);
      if (r && r.ok && r.code && r.code.length > 24) {
        const post = postprocessFile('recovered.lua', Buffer.from(r.code, 'utf8'));
        const v = verifyCode(post.data.toString('utf8'), { lang: 'lua', filename: 'recovered.lua' });
        stage(`${dec.kind}-decompile`, `${buf.length}-byte ${art.format} bytecode → ${post.data.length}-byte source (${r.how})${v.status === 'verified' ? ', syntax verified' : ''}`);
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
          how: `jailed VM run — ${buf.length}-byte ${art.format} bytecode captured at load(), decompiled to source (${dec.kind})`,
          partialNote: `Full source recovered: the obfuscator handed **bytecode** to load() inside the jailed VM — the ${buf.length}-byte ${art.format} chunk was captured and decompiled to readable Lua (${r.how}). ${h.strings.length} pool strings were also decrypted.`,
          engine: null,
        };
      }
      stage(`${dec.kind}-decompile:miss`, (r && r.note) || 'unavailable — delivering raw bytecode');
    }
    const decHints = [];
    if (buf.subarray(0, 4).toString('latin1') === 'RSB1' || (isLuauBytecode(buf) && !isLuaBytecode(buf))) {
      decHints.push('drop Unluau.CLI(.exe) into deobfuscators/unluau/dist/ (or set UNLUAU_BIN) for Unluau decompilation');
    }
    if (!jteBinaryPresent()) decHints.push('build the jte decompiler via scripts/build-jte.sh');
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
      partialNote: `Full bytecode recovered: the obfuscator decrypted its compiled chunk and handed it to load() inside the jailed VM. The ${buf.length}-byte ${art.format} bytecode is attached${decHints.length ? ` (${decHints.join('; ')})` : ''}. ${h.strings.length} pool strings were also decrypted.`,
      engine: null,
    };
  }
  const verifyLang = art.lang === 'js' ? 'js' : 'lua';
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

export function isOpaqueLuaVmCandidate(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 128 * 1024) return false;
  const sample = buffer.subarray(0, Math.min(buffer.length, 512 * 1024)).toString('latin1');
  const numeric = (sample.match(/(?:\b\d{5,}\b|\b0[xX][\da-fA-F]{3,}\b|\b0[bB][01]{8,}\b)/g) || []).length;
  const locals = (sample.match(/\blocal\s+[A-Za-z_]\w{0,3}\b/g) || []).length;
  const shortAssignments = (sample.match(/[;,]\s*[A-Za-z_]\w{0,2}\s*=/g) || []).length;
  const vmShape = /\b(?:while|repeat|setmetatable|loadstring|buffer\.)\b/.test(sample);
  return numeric >= 100 && locals + shortAssignments >= 80 && (vmShape || numeric >= 300);
}

async function tryHarvest(inputPath, detected, lang, stage, stages, t0, inBuffer, filename, deadline = Infinity, { skipLuraphExt = false } = {}) {
  const eligible = (lang === 'lua' && HARVEST_ELIGIBLE.has(detected.id)) || lang === 'unknown';
  if (!eligible) return null;
  const knownLuraph15 = (detected.id === 'luraph' || detected.id === 'tokrascript') && isLuraphV15Plus(detected.version);
  // Bannerless, dense numeric Lua VMs get a cautious Luraph attempt too. The
  // source is still handled inside the dedicated offline emulator; this is a
  // family candidate, not a confident detector claim.
  const opaqueLuraphCandidate = detected.id === 'unknown' && isOpaqueLuaVmCandidate(inBuffer);
  if ((knownLuraph15 && !skipLuraphExt) || opaqueLuraphCandidate) {
    stage('luraph15:ext-attempt', opaqueLuraphCandidate
      ? 'opaque Lua VM heuristic matched; trying dedicated offline v15 recovery'
      : 'dedicated offline v15 devirtualizer before generic VM capture');
    try {
      const { runExtDeobf, probeExtEngine } = await import('./luraph15-ext.js');
      const extBudget = Number.isFinite(deadline)
        ? Math.max(0, Math.min(CONFIG.engineTimeoutMs, 60_000, deadline - Date.now() - 10_000))
        : Math.min(CONFIG.engineTimeoutMs, 60_000);
      if (extBudget >= 1_500) {
      const extProbe = probeExtEngine();
      if (!extProbe.available) {
        stage('luraph15:ext-miss', `unavailable: ${extProbe.reason}`);
      } else {
      const ext = await runExtDeobf(inBuffer.toString('utf8'), {
        timeoutMs: extBudget,
        version: detected.version || 'v15',
      });
      if (ext?.code) {
        stage('luraph15:ext-hit', `${ext.code.length} bytes — ${ext.how}`);
        const post = postprocessFile('recovered.lua', Buffer.from(ext.code, 'utf8'));
        const postCode = post.data.toString('utf8');
        return {
          ok: true,
          code: postCode,
          binaryOutput: false,
          outputBuffer: null,
          codeName: 'recovered.lua',
          detected, stages, durationMs: Date.now() - t0, lang,
          verification: verifyCode(postCode, { lang: 'lua', filename: 'recovered.lua' }),
          originalSize: inBuffer.length,
          recoveredSize: post.data.length,
          how: ext.phase === 'trace'
            ? (ext.complete
              ? 'Luraph v15 devirtualization (offline behaviour trace; run completed)'
              : 'Luraph v15 partial behaviour trace (emulator run aborted)')
            : 'Luraph v15 devirtualization (offline CFG+SSA lift)',
          isPartial: ext.phase === 'trace',
          partialNote: ext.phase === 'trace'
            ? `Only statements observed in the offline emulator are included; completeness is not guaranteed. Run status: ${ext.runStatus || 'unknown'}. (${ext.how})`
            : `Source reconstructed by the vendored offline devirtualizer (${ext.how}).`,
          engine: await engine.probe(),
        };
      }
      stage('luraph15:ext-miss', 'dedicated devirtualizer did not match this build');
      }
      } else {
        stage('luraph15:ext-miss', 'time budget reached — lane skipped');
      }
    } catch (e) {
      stage('luraph15:ext-miss', String(e?.message || e).slice(0, 140));
    }
    // The dedicated emulator didn't match this layout; keep the bounded
    // low-heap VM worker as the next best recovery attempt before static peel.
  }
  // v1.9.0: the lifting worker supersedes the plain harvester — it does
  // everything the harvester does (load()-chunk capture, string sinks) PLUS
  // VM state capture + behavioral opcode probing for devirtualization.
  const h = await runLift(inputPath, detected, stage, deadline);
  if (!h) return null;
  // Chunk artifact first — full source/bytecode beats everything.
  const art = pickChunkArtifact(h);
  if (art) {
    stage('chunk-capture', `${art.kind} (${art.kind === 'source' ? art.lang : art.format}) — complete recovery via load()-hook`);
    return chunkArtifactResult(art, h, detected, stages, t0, inBuffer, lang, { stage });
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
  const luaText = harvestToLua(h, { detectedName: detected.name, version: detected.version });
  let data = Buffer.from(luaText, 'utf8');
  const post = postprocessFile('constants.lua', data);
  data = post.data;
  const verification = verifyCode(data.toString('utf8'), { lang: 'lua', filename: 'recovered-constants.lua' });
  return {
    ok: true,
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
async function runHarvest(inputPath, detected, stage, deadline = Infinity) {
  return runLift(inputPath, detected, stage, deadline);
}

/** Run the jailed lifting worker; returns the raw result or null (no stage output).
 *  A HIT is ≥3 recovered pool strings OR any captured load()-chunk OR a lift snapshot. */
async function runLift(inputPath, detected, stage, deadline = Infinity) {
  if (Number.isFinite(deadline) && deadline - Date.now() <= 1_500) {
    stage('vm-lift:miss', 'time budget reached — lane skipped');
    return null;
  }
  stage('vm-lift', 'jailed VM run — chunk capture + state capture + behavioral opcode probing');
  try {
    // Dedicated Luraph recovery has already had first shot. Keep the generic
    // jailed worker time-bounded; its child heap is capped separately to avoid
    // OOM-killing the bot, and a clean miss continues to static output.
    // Never let this last-tier lane consume the whole outer budget: leave
    // headroom so the unconditional static peel always gets its turn.
    let timeoutMs = Math.min(CONFIG.engineTimeoutMs, 120_000);
    if (Number.isFinite(deadline)) {
      timeoutMs = Math.max(500, Math.min(timeoutMs, deadline - Date.now() - 8_000));
    }
    const h = await liftVM(inputPath, { timeoutMs });
    const nStrings = (h.strings || []).length;
    // Raw string-sink captures include jail/runtime noise that reconstructPool
    // drops. A "hit" whose delivered pool is empty or near-empty (e.g. only
    // self-noise plus a stray token like `_ca9` — LuArmor) must not be promoted;
    // it would hand back a one-line STRINGS table as recovery and shadow the
    // static peel. Require a real pool (≥3 usable strings), a load()-chunk, or
    // a VM state snapshot.
    const keptStrings = reconstructPool(h.strings || []).kept.length;
    const nChunks = (h.chunks || []).length;
    const hasSnap = Boolean(h.lift && h.lift.snap);
    if (!h.ok || ((nStrings < 3 || keptStrings < 3) && nChunks === 0 && !hasSnap)) {
      if (hasLua53() && (!Number.isFinite(deadline) || deadline - Date.now() > 2_500)) {
        const l53Budget = Number.isFinite(deadline)
          ? Math.max(500, Math.min(timeoutMs, 30_000, deadline - Date.now() - 4_000))
          : Math.min(timeoutMs, 30_000);
        const l53 = await runLua53Jailed(inputPath, { timeoutMs: l53Budget });
        const lStrings = (l53.strings || []).length;
        const lKept = reconstructPool(l53.strings || []).kept.length;
        const lChunks = (l53.chunks || []).length;
        if (l53.ok && ((lStrings >= 3 && lKept > 0) || lChunks > 0)) {
          stage('vm-lift:hit', `${lKept} pool strings decrypted, ${lChunks} load()-chunks captured (64-bit Lua 5.3 jail)`);
          return { ...l53, lift: null };
        }
      }
      stage('vm-lift:miss', h.error || `only ${nStrings} raw / ${keptStrings} usable strings, ${nChunks} chunks, snap=${hasSnap}`);
      return null;
    }
    stage('vm-lift:hit', `${keptStrings} pool strings decrypted (${nStrings} raw), ${nChunks} load()-chunks captured, VM state ${hasSnap ? 'captured' : 'not sighted'}${h.ran ? '' : ' (VM init incomplete)'}`);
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
  lps: 'prometheus',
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

/**
 * Canonical form used only to recognise an engine "rewrite" that is still the
 * input verbatim: line-ending flips, whitespace/beautify changes and Lua
 * decimal escapes re-padded with leading zeros (`\13` vs `\013`) are all
 * value-equivalent, so they must count as a passthrough echo.
 */
export function echoCanonical(buf, shimLine = null) {
  let s = Buffer.isBuffer(buf) ? buf.toString('latin1') : String(buf ?? '');
  if (shimLine && s.startsWith(shimLine)) s = s.slice(shimLine.length);
  return s
    .replace(/\r\n?/g, '\n')
    .replace(/\\([0-9]{1,3})/g, (_, d) => `\\${String(Number(d) & 0xff).padStart(3, '0')}`)
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Accuracy gate for one engine candidate (v2.28.0). A candidate is accepted
 * only when it is a real recovery:
 *   • not a passthrough / near-passthrough echo of the input;
 *   • not junk template expansion;
 *   • binary outputs pass through as binary artifacts;
 *   • text outputs must parse (verified) — a syntax-failed candidate is never
 *     delivered as recovered source;
 *   • a text output still reading ≥60% obfuscated at ~input size is the
 *     obfuscated wrapper, not a peel.
 * @returns {{ accept: boolean, kind?: string, reason?: string, post?: object,
 *   verification?: object, binaryOutput?: boolean, residual?: object|null }}
 */
export function evaluateEngineCandidate(raw, {
  working = null,
  shimLine = null,
  detectedId = null,
  verifyLang = null,
  inputLength = 0,
  fileName = 'recovered.lua',
} = {}) {
  if (working && isPassthrough(raw, working, shimLine, detectedId)) {
    return { accept: false, kind: 'echo', reason: 'output is a passthrough echo of the input' };
  }
  // Binary-output guard: unpacked native binaries (UPX etc.) cannot ride a
  // text paste and have no parser — accept them directly.
  const probe = raw.subarray(0, 4096);
  let nuls = 0;
  for (const b of probe) if (b === 0) nuls += 1;
  const binaryOutput = nuls > probe.length * 0.05;
  const post = binaryOutput ? { data: raw, passes: [] } : postprocessFile(fileName, raw);

  // v2.10.0 junk-output gate (text candidates, AFTER post-processing —
  // beautify can inflate a machine-grade template further, seen live on
  // Hercules v1.6.x: 349 KB in → 232 KB engine out → 366 KB beautified at
  // readability 10). Such output is the engine's runner template, not
  // recovered code.
  if (!binaryOutput && isJunkEngineOutput(post.data, inputLength)) {
    return {
      accept: false, kind: 'junk',
      reason: `${post.data.length}B machine-grade expansion — rejected`,
      post,
    };
  }

  const verification = binaryOutput
    ? { status: 'unverifiable', lang: 'binary', detail: 'binary output — no source parser' }
    : verifyCode(post.data.toString('utf8'), { lang: verifyLang, filename: fileName });

  if (!binaryOutput) {
    if (verification.status === 'failed') {
      return {
        accept: false, kind: 'invalid',
        reason: `syntax check failed — ${verification.detail}`,
        post, verification,
      };
    }
    if (verifyLang && verification.status !== 'verified') {
      return {
        accept: false, kind: 'unverified',
        reason: `syntax check ${verification.status} — ${verification.detail}`,
        post, verification,
      };
    }
    let residual = null;
    try {
      residual = residualObfuscation(
        post.data.toString('utf8'),
        verifyLang === 'js' || /\.(?:m?js|cjs)$/i.test(fileName) ? 'js' : 'lua',
      );
    } catch { residual = null; }
    if (inputLength && residual && residual.obfuscated && residual.confidence >= 60
      && post.data.length >= inputLength * 0.9) {
      return {
        accept: false, kind: 'obfuscated',
        reason: `output still reads ${residual.confidence}% obfuscated at ${post.data.length}B — not a real peel`,
        post, verification, residual,
      };
    }
    return { accept: true, post, verification, binaryOutput: false, residual };
  }
  return { accept: true, post, verification, binaryOutput: true };
}

function isPassthrough(outData, inBuffer, shimLine, detectedId) {
  try {
    if (outData.equals(inBuffer)) return true;
    if (shimLine) {
      const stripped = outData.subarray(Buffer.byteLength(shimLine));
      if (stripped.equals(inBuffer)) return true;
    }
    // Near-passthrough rewrite (legacy engine normalising \13 → \013 or line
    // endings): value-equivalent content is still an echo, not a peel.
    if (echoCanonical(outData, shimLine) === echoCanonical(inBuffer, null)) return true;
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
    // MoonSec V3 engine output that still carries the watermark / VM prologue
    // is the protected wrapper, not decompiled source.
    if (detectedId === 'moonsec_v3') {
      if (/protected with MoonSec\s*V?3/i.test(head4k)) return true;
      if (/while\s+[A-Za-z_]\w*\s*<\s*\d+\s+do\s+[A-Za-z_]\w*\s*=\s*[A-Za-z_]\w*\s*\+/.test(head4k)) return true;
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
    if (!inLen) return true; // unknown input size — accept (downstream guards still apply)
    const sz = outcome.files?.[0]?.size ?? outcome.files?.[0]?.buffer?.length ?? 0;
    if (!sz) return true; // unknown output size — accept
    return sz < inLen * 0.95;
  } catch { return true; }
}

/**
 * v2.29.0 — parallel family sweep with first-real-hit cancellation.
 * The old loop ran every engine family sequentially (14 spawns worst case).
 * Now up to `CONFIG.maxConcurrent` (capped at 3) run at once and the moment a
 * family produces a real peel the remaining slots stop / their workdirs are
 * reaped. The legacy 0.1.0 CLI ignores `--family` (each call is the identical
 * generic rewrite), so the sweep is skipped entirely on that build.
 */
async function sweepLuaFamilies({ inputPath, inLen = 0, deadline = Infinity, stage, skipFamily = null, maxMs = 30_000 }) {
  if (typeof engine.isLegacy === 'function' && engine.isLegacy()) return { ok: false, skipped: true };
  const families = engine.ENGINE_LUA_FAMILIES.filter((f) => f !== skipFamily);
  if (!families.length) return { ok: false };
  const hardStop = Math.min(Date.now() + maxMs, Number.isFinite(deadline) ? deadline - 8_000 : Infinity);
  if (hardStop - Date.now() < 1_000) {
    stage('sweep:budget', 'outer time budget reached');
    return { ok: false };
  }
  stage('sweep', `targeted engine lua families (${families.length} families, parallel — first real peel wins)`);
  const concurrency = Math.max(1, Math.min(3, CONFIG.maxConcurrent));
  let next = 0;
  let stopped = false;
  let winner = null;
  const worker = async () => {
    while (!stopped) {
      const i = next++;
      if (i >= families.length) return;
      const f = families[i];
      const left = Math.min(hardStop - Date.now(), (Number.isFinite(deadline) ? deadline - Date.now() - 8_000 : Infinity));
      if (left < 1_000) {
        if (!stopped) { stopped = true; stage('sweep:budget', 'sweep budget reached'); }
        return;
      }
      const want = Math.min(30_000, left);
      let c;
      try {
        c = await engine.luaPeel(inputPath, f, { timeoutMs: want });
      } catch (e) {
        stage('sweep:miss', `${f} — ${String(e?.message || e).slice(0, 100)}`);
        continue;
      }
      if (stopped) {
        if (c.workDir) await engine.cleanupWorkDir(c.workDir);
        return;
      }
      if (c.ok && sweepHitIsReal(c, inLen)) {
        stopped = true;
        stage('sweep:hit', f);
        winner = { ...c, how: `lua sweep (${f})` };
        return;
      }
      if (c.ok) stage('sweep:echo', `${f} — output ≈ input, not a real peel`);
      if (c.workDir) await engine.cleanupWorkDir(c.workDir);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return winner || { ok: false };
}

async function runLuaEngineRoute(inputPath, detected, stage, inLen = 0, deadline = Infinity) {
  const remaining = () => deadline - Date.now();
  const laneBudget = (wantMs, reserveMs = 10_000) => Number.isFinite(deadline)
    ? Math.max(0, Math.min(wantMs, remaining() - reserveMs))
    : wantMs;
  const fam = ENGINE_FAMILY_BY_DETECT_ID[detected.id];
  if (fam) {
    // v2.13.0 — Prometheus deep static pass BEFORE the engine peel: undoes the
    // ConstantArray + rotation + custom-alphabet string decoder BEHAVIORALLY
    // (the obfuscator's own decoder runs in a jailed Lua state) and inlines
    // every decoded string at its call site. The engine peel alone only
    // delivers the pool dump for these builds.
    if (fam === 'prometheus' && remaining() > 1_500) {
      stage('prom-deep', 'string-table rotation + decoder undo (behavioral)');
      try {
        const deep = await prometheusDeepPass(fs.readFileSync(inputPath));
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
    const peelBudget = laneBudget(CONFIG.engineTimeoutMs, 12_000);
    if (peelBudget >= 1_000) {
      stage('lua-peel', `targeted family ${fam}`);
      const a = await engine.luaPeel(inputPath, fam, { timeoutMs: peelBudget });
      // Targeted peel hits obey the same echo guard as the sweep: an engine
      // "recovery" that comes back ~input-sized (e.g. the legacy 0.1.0 CLI
      // only re-escaping decimal escapes) is not a real peel.
      if (a.ok && sweepHitIsReal(a, inLen)) return { ...a, how: `lua peel (${fam})` };
      if (a.ok) {
        const sz = a.files?.[0]?.size ?? a.files?.[0]?.buffer?.length ?? 0;
        stage('lua-peel:echo', `${fam} — output ${sz}B ≈ input ${inLen}B, not a real peel`);
        if (a.workDir) await engine.cleanupWorkDir(a.workDir);
      } else {
        stage('lua-peel:miss', `exit ${a.exitCode}`);
      }
    } else {
      stage('lua-peel:miss', 'time budget reached — lane skipped');
    }
  }
  const legacy = typeof engine.isLegacy === 'function' && engine.isLegacy();
  // Legacy 0.1.0 ignores --family: with a targeted peel already run, autoRun
  // would execute the exact same generic rewrite again. Run auto only when no
  // family lane ran (bannerless Lua) and never sweep on the legacy build.
  if (!legacy || !fam) {
    const autoBudget = laneBudget(CONFIG.engineTimeoutMs, 12_000);
    if (autoBudget >= 1_000) {
      stage('auto', 'engine auto pipeline (depth 6)');
      const b = await engine.autoRun(inputPath, { maxDepth: 6, timeoutMs: autoBudget });
      if (b.ok && sweepHitIsReal(b, inLen)) return { ...b, how: 'engine auto' };
      if (b.ok) stage('auto:echo', `output ≈ input — not a real peel`);
      if (b.workDir) await engine.cleanupWorkDir(b.workDir);
    } else {
      stage('auto:miss', 'time budget reached — lane skipped');
    }
  }
  if (!legacy && remaining() > 8_000) {
    const sw = await sweepLuaFamilies({ inputPath, inLen, deadline, stage, skipFamily: fam });
    if (sw.ok) return sw;
  }
  return { ok: false, note: familyWallNote(detected) };
}

// ---- upstream external engine routes (v2.26.0) -------------------------------
// Eight vendored upstream repositories in vendor/external/, invoked through
// src/external-engines.js -> spawnHardened. Same outcome contract as the other
// routes; on a miss the ported static lifter (when one exists for the family)
// runs immediately so its recovery isn't diluted by unrelated fallback tiers.

// Clamp a route/lane's own timeout to what is left in the outer run budget,
// reserving a little room for delivery + the unconditional static peel.
function routeBudget(deadline, wantMs, reserveMs = 8_000) {
  if (!Number.isFinite(deadline)) return wantMs;
  return Math.max(0, Math.min(wantMs, deadline - Date.now() - reserveMs));
}

async function runExternalRoute(inputPath, detected, stage, inLen = 0, deadline = Infinity) {
  const spec = externalEngineFor(detected.id);
  if (!spec) return { ok: false };
  const rBudget = routeBudget(deadline, Math.min(CONFIG.engineTimeoutMs, 180_000));
  if (rBudget < 1_000) {
    stage('external:miss', 'time budget reached — lane skipped');
    return { ok: false };
  }
  stage('external:run', `${detected.name} → ${spec.label} (${Math.round(inLen / 1024)}KB in)`);
  const r = await runExternal(detected.id, inputPath, { timeoutMs: rBudget });
  if (r.ok) {
    stage('external:hit', `${r.output.length}B recovered — ${r.how}`);
    return {
      ok: true,
      files: [{ name: 'deobfuscated.lua', buffer: Buffer.from(r.output, 'utf8') }],
      how: r.how,
    };
  }
  stage('external:miss', String(r.error || 'no recovery').slice(0, 200));
  // Keep the ported lifter's priority for families covered by both bridges.
  const pfb = portedFamilyFor(detected.id);
  if (pfb) {
    const pBudget = routeBudget(deadline, Math.min(CONFIG.engineTimeoutMs, 180_000));
    if (pBudget >= 1_000) {
      const p = await runPorted(detected.id, inputPath, { timeoutMs: pBudget });
      if (p.ok) {
        stage('ported:hit', `${p.output.length}B recovered — ${p.how}`);
        return {
          ok: true,
          files: [{ name: 'deobfuscated.lua', buffer: Buffer.from(p.output, 'utf8') }],
          how: `${p.how} (ported)`,
          isPartial: Boolean(pfb.partial),
          partialNote: pfb.partialNote || null,
        };
      }
      stage('ported:miss', String(p.error || 'no recovery').slice(0, 160));
    }
  }
  return {
    ok: false,
    portedNote: r.unavailable ? String(r.error) : null,
    externalNote: r.error ? String(r.error) : null,
  };
}

/** Fallback-tier upstream engine — returns a COMPLETE result object (like tryHarvest). */
async function tryExternal(inputPath, detected, stage, stages, t0, buffer, lang, deadline = Infinity) {
  if (!externalEngineFor(detected.id)) return null;
  const rBudget = routeBudget(deadline, Math.min(CONFIG.engineTimeoutMs, 180_000));
  if (rBudget < 1_000) {
    stage('external:miss', 'time budget reached — lane skipped');
    return null;
  }
  const r = await runExternal(detected.id, inputPath, { timeoutMs: rBudget });
  if (!r.ok) {
    stage('external:miss', String(r.error || 'no recovery').slice(0, 160));
    return null;
  }
  const codeName = 'deobfuscated.lua';
  const post = postprocessFile(codeName, Buffer.from(r.output, 'utf8'));
  stage('external:hit', `${post.data.length}B — ${r.how}`);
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
    how: `${r.how} (upstream, fallback)`,
    engine: await engine.probe(),
  };
}

// ---- ported OmniDBF lifter routes (v2.24.0) ---------------------------------
// Primary route for PORTED_FIRST families and the fallback tier for moonveil.
// Success returns the SAME outcome contract as the engine routes
// ({ ok, files:[{name, buffer}] }) so the shared post-process / verify /
// passthrough-guard machinery handles the result unchanged.

async function runPortedRoute(inputPath, detected, stage, inLen = 0, deadline = Infinity) {
  const fam = portedFamilyFor(detected.id);
  if (!fam) return { ok: false };
  const pBudget = routeBudget(deadline, Math.min(CONFIG.engineTimeoutMs, 180_000));
  if (pBudget < 1_000) {
    stage('ported:miss', 'time budget reached — lane skipped');
    return { ok: false };
  }
  stage('ported:run', `${detected.name} → vendored OmniDBF static lifter (sandboxed worker, ${Math.round(inLen / 1024)}KB in)`);
  const r = await runPorted(detected.id, inputPath, { timeoutMs: pBudget });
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
    isPartial: Boolean(fam.partial),
    partialNote: fam.partialNote || null,
  };
}

/** Fallback-tier ported lifter — returns a COMPLETE result object (like tryHarvest). */
async function tryPorted(inputPath, detected, stage, stages, t0, buffer, lang, deadline = Infinity) {
  if (!portedFamilyFor(detected.id)) return null;
  const fam = portedFamilyFor(detected.id);
  const pBudget = routeBudget(deadline, Math.min(CONFIG.engineTimeoutMs, 180_000));
  if (pBudget < 1_000) {
    stage('ported:miss', 'time budget reached — lane skipped');
    return null;
  }
  const r = await runPorted(detected.id, inputPath, { timeoutMs: pBudget });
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
    ...(fam.partial ? { isPartial: true, partialNote: fam.partialNote } : {}),
    engine: await engine.probe(),
  };
}

async function runAutoRoute(inputPath, _detected, stage, inLen = 0, deadline = Infinity) {
  const autoBudget = routeBudget(deadline, CONFIG.engineTimeoutMs, 10_000);
  if (autoBudget >= 1_000) {
    stage('auto', 'engine auto pipeline (depth 6, packer chains included)');
    const b = await engine.autoRun(inputPath, { maxDepth: 6, timeoutMs: autoBudget });
    if (b.ok && sweepHitIsReal(b, inLen)) return { ...b, how: 'engine auto' };
    if (b.ok) stage('auto:echo', 'output ≈ input — not a real peel');
    if (b.workDir) await engine.cleanupWorkDir(b.workDir);
  } else {
    stage('auto:miss', 'time budget reached — lane skipped');
  }
  if (routeBudget(deadline, 30_000, 8_000) > 1_000) {
    const sw = await sweepLuaFamilies({ inputPath, inLen, deadline, stage });
    if (sw.ok) return sw;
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
  moonsec_v3: "MoonSec V3 builds are normally devirtualized statically by the vendored rex-deob engine and decompiled to ordinary Lua source. This build did not match that devirtualizer, so the jailed VM lifting / constant-harvest fallback was used and any recovered output is labelled partial.",
  moonsec_v2: "This MoonSec V2 build derives its keys at runtime (escrow mode). The jailed VM runs this dispatcher end-to-end against a production-shaped Roblox environment (Is* probes return production booleans, executor-only methods read nil, PlaceId/JobId real-shaped) and replays its key schedule. v1.9.0 behavioral VM lifting: instruction stream + decrypted constant pool captured at the dispatcher, every opcode probed against the build's own handlers, bytecode transpiled into a runnable runner. Decrypt-then-load variants hand their full decrypted source to load() for complete recovery. The very newest anti-dump builds may still fragment.",
  clyde: 'Clyde wraps its payload behind a custom loader. The jailed dumper run captures decrypted load() chunks and the string pool, and the unconditional static peel recovers every readable constant — the .clyde command runs this chain end-to-end.',
  luast: 'LuaST (luast.clv.cloud) levels 1–3 are wrapper/string-array schemes. The static peel + jailed dumper run recover constants, captured chunks and readable structure — the .luast command runs this chain end-to-end.',
  asteria: 'Asteria v1.x drives the payload through a numbered function-table dispatcher. The jailed dumper captures the decrypted chunks and pool; the static peel recovers the constants.',
  catph: 'Catph builds on a Prometheus-lineage wrapper with an encoded-name bootstrap table. The pipeline sweeps the Prometheus engine family, then the jailed dumper + static peel recover the readable layer.',
  devlyx: 'Devlyx wraps its payload behind a branded loader. The jailed dumper captures decrypted load() chunks and the string pool; the static peel recovers every readable constant.',
  dexfuscator: 'Dexfuscator v5.x uses call-wrapping and encoded constants. The static peel + jailed dumper run recover the readable constants and any load() chunks.',
  realvux: 'RealVux builds resolve stdlib names through byte-arithmetic at runtime. The jailed dumper replays that resolution and captures the decrypted chunks and pool.',
  lps: 'LPS builds use a Prometheus-lineage VM wrapper with LuaJIT-style numeric literals. The pipeline sweeps the Prometheus engine family, then the jailed dumper + static peel recover the readable layer.',
  leakd: 'LeakD V.1.x wraps its payload in a Prometheus-lineage VMified wrapper with an encoded string pool. The Prostone AST+VM pipeline lifts the wrapper structure (constant folding + hidden-constant resolution + dead-prelude pruning), and when that cannot parse or is rejected the jailed VM harvest captures decrypted load() chunks or the string pool and the static peel recovers the readable constants. No LeakD-specific devirtualizer is vendored, so recovered output is honestly labelled partial.',
  aqua: 'Aqua has no verified public byte signature or dedicated devirtualizer confirmed yet, so the .aqua command runs the generic Lua pipeline: engine peel, jailed VM harvest (decrypted load() chunks + string pool) and static peel. Any output is honestly labelled partial.',
  goofyscator_v11: 'GoofyScator V11+ uses a newer VM layout than the vendored 6-Pack devirtualizer, which only accepts V10. This build was routed to the best-effort lane (jailed VM harvest + static peel); recovered output is honestly labelled partial rather than a full devirtualization.',
  unluau: 'Unluau is a Luau bytecode decompiler, not an obfuscator. The input is compiled Luau bytecode (RSB1 container or raw chunk); drop Unluau.CLI(.exe) into deobfuscators/unluau/dist/ (or set UNLUAU_BIN) to decompile it to source. Without the binary the raw bytecode is attached honestly.',
};

function familyWallNote(detected) {
  return FAMILY_WALL_NOTES[detected?.id]
    || 'The engine could not peel this sample with any known strategy — it may use an unsupported scheme or encrypted bytecode beyond static recovery.';
}

async function runPyarmorRoute(inputPath, detected, stage, buffer, deadline = Infinity) {
  const pyBudget = routeBudget(deadline, CONFIG.engineTimeoutMs, 10_000);
  if (pyBudget < 1_000) {
    stage('pyarmor-unpack:miss', 'time budget reached — lane skipped');
    return { ok: false, note: 'time budget reached before pyArmor unpack could start' };
  }
  stage('pyarmor-unpack', 'static unpack (v6/v7 hook + v8/v9-pro)');
  const a = await engine.pyarmorUnpack(inputPath, { timeoutMs: pyBudget });
  if (a.ok) return { ...a, how: 'pyarmor static unpack' };
  stage('pyarmor:miss', `exit ${a.exitCode} — trying archive layout chain`);

  // v8/v9 ship pyarmor_runtime_* as a sibling directory — the unpack needs
  // that layout, so extract the user's archive and re-unpack each entry .py.
  if (buffer && buffer.subarray(0, 4).toString('latin1') === 'PK\x03\x04') {
    const zBudget = routeBudget(deadline, CONFIG.engineTimeoutMs, 10_000);
    const b = await engine.autoRun(inputPath, { maxDepth: 3, timeoutMs: zBudget >= 1_000 ? zBudget : 5_000 });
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

async function webcrackRun(inputPath, timeoutMs = 160_000) {
  const outPath = path.join(os.tmpdir(), `bxbot-wc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.js`);
  const workerPath = fileURLToPath(new URL('./webcrack-worker.js', import.meta.url));
  const r = await spawnHardened(process.execPath, [workerPath, inputPath, outPath], {
    timeoutMs: Math.max(1_000, Math.min(160_000, timeoutMs)),
    label: 'webcrack',
    maxBuffer: 8 * 1024 * 1024,
  });
  const st = await fsp.stat(outPath).catch(() => null);
  if (r.code === 0 && st && st.size > 0) {
    // Keep the temp file alive until readCodeFile() consumes it; the OS tmp
    // reaper (and run cleanup) handles the remainder.
    return { ok: true, files: [{ name: 'deobfuscated.js', path: outPath, size: st.size }], how: 'webcrack' };
  }
  // Respect an explicit timeout kill as a budget miss rather than a parse error.
  if (r.killed) return { ok: false, note: 'webcrack timed out before finishing this JavaScript.' };
  return { ok: false, note: 'webcrack could not process this JavaScript.' };
}

async function runWebcrackRoute(inputPath, buffer, stage, deadline = Infinity) {
  const wcBudget = routeBudget(deadline, 160_000, 8_000);
  if (wcBudget < 1_000) {
    stage('webcrack:miss', 'time budget reached — lane skipped');
    return { ok: false, note: 'time budget reached before webcrack could start' };
  }
  stage('webcrack', 'obfuscator.io / unminify / bundle unpack');
  const a = await webcrackRun(inputPath, wcBudget);
  if (a.ok) return a;
  stage('webcrack:miss', 'trying engine auto (JS pass)');
  const aBudget = routeBudget(deadline, CONFIG.engineTimeoutMs, 8_000);
  if (aBudget >= 1_000) {
    const b = await engine.autoRun(inputPath, { maxDepth: 6, timeoutMs: aBudget });
    if (b.ok) return { ...b, how: 'engine auto (JS)' };
  }
  return { ok: false, note: a.note };
}
