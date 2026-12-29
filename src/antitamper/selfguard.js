/**
 * Bot self-guard (v2.27.0) — the corpus techniques turned inward.
 *
 * SELFHASH   — dual independent digests (FNV-1a 32 + DJB2XOR — the luamullvad
 *              djb2pair+fnvpair pattern) of the jail prelude at boot; re-hashed
 *              every heartbeat; any drift lands in evidence.
 * HEARTBEAT  — 5 min unref'd interval; event-loop lag > 2 min beyond cadence
 *              penalizes + records (the SETHOOK-probe analog).
 * MARKERGATE — boot audit marks the gate (one-shot unlock semantics);
 *              gateStatus() answers whether the pipeline runs under an audited
 *              jail. Observability-first — NEVER blocks a deobf job.
 * SCOREGATE  — uncaught exceptions ×2, unhandled rejections ×1, login failures
 *              ×1, egress bans, loop-lag accumulate; crossing the limit writes
 *              one evidence line and re-arms. Graded, never crashing.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { logger } from '../logger.js';
import * as evidence from './evidence.js';

const HEARTBEAT_MS = 5 * 60 * 1000;
const LAG_LIMIT_MS = 2 * 60 * 1000;
const SCORE_LIMIT = 8;

function fnv1a32(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}
function djb2xor(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((Math.imul(h, 33) ^ str.charCodeAt(i)) >>> 0) >>> 0;
  return h >>> 0;
}

const state = {
  started: false,
  heartbeats: 0,
  lastLagMs: 0,
  driftCount: 0,
  score: 0,
  scoreLimitHits: 0,
  hashes: null, // { fnv, djb2 }
  preludeBytes: 0,
};

function hashPrelude() {
  try {
    const p = path.join(path.dirname(fileURLToPath(import.meta.url)), 'jail-prelude.js');
    const buf = fs.readFileSync(p);
    state.preludeBytes = buf.length;
    return { fnv: fnv1a32(String(buf)), djb2: djb2xor(String(buf)) };
  } catch { return null; }
}

export function bootAudit() {
  try {
    if (state.started) return state;
    state.started = true;
    state.hashes = hashPrelude();
    evidence.bootAudit({ preludeBytes: state.preludeBytes, selfhash: Boolean(state.hashes) });
    const hb = setInterval(() => {
      const t0 = Date.now();
      setImmediate(() => {
        const lag = Date.now() - t0 - 1;
        state.lastLagMs = lag;
        state.heartbeats += 1;
        if (lag > LAG_LIMIT_MS) {
          penalize('loop-lag', 1);
          evidence.record({ type: 'selfguard', kind: 'loop-lag', weight: 1, lagMs: lag });
        }
        const fresh = hashPrelude();
        if (state.hashes && fresh && (fresh.fnv !== state.hashes.fnv || fresh.djb2 !== state.hashes.djb2)) {
          state.driftCount += 1;
          evidence.record({ type: 'selfguard', kind: 'prelude-drift', weight: 2 });
          logger.warn({ drift: state.driftCount }, 'selfguard: jail prelude drift detected');
        }
      });
    }, HEARTBEAT_MS);
    hb.unref();
    logger.info({ heartbeats: 'armed', preludeBytes: state.preludeBytes }, 'selfguard started');
    return state;
  } catch (e) {
    logger.warn({ err: String(e?.message || e).slice(0, 120) }, 'selfguard boot failed (non-fatal)');
    return null;
  }
}

/** SCOREGATE input — graded, never crashing. */
export function penalize(kind, weight = 1) {
  try {
    state.score += weight;
    evidence.record({ type: 'selfguard', kind, weight, score: state.score });
    if (state.score >= SCORE_LIMIT) {
      state.scoreLimitHits += 1;
      state.score = 0; // re-arm — one evidence line per crossing
      evidence.record({ type: 'selfguard', kind: 'score-limit', weight: 0, hits: state.scoreLimitHits });
      logger.warn({ hits: state.scoreLimitHits }, 'selfguard: score limit crossed (graded, non-fatal)');
    }
  } catch { /* never throws */ }
}

export function gateStatus() {
  return {
    started: state.started,
    heartbeats: state.heartbeats,
    lastLagMs: state.lastLagMs,
    driftCount: state.driftCount,
    score: state.score,
    scoreLimitHits: state.scoreLimitHits,
    preludeBytes: state.preludeBytes,
    selfhash: Boolean(state.hashes),
    gate: state.started && state.hashes ? 'audited' : 'open',
  };
}
