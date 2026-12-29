/**
 * AntiTamper evidence store (v2.25.0 → V5).
 *
 * Append-only JSONL at var/antitamper-evidence.jsonl (capped: rotate at
 * MAX_LINES). Every defusal, env-write, envlog capture and self-guard event
 * lands here so "no errors" claims are always backed by the evidence.
 *
 * NEVER throws — the store must never block the pipeline (never-fail
 * semantics). Disk failures degrade to in-memory only.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG, ensureVarDir } from '../config.js';
import { logger } from '../logger.js';

const MAX_LINES = 4000;
const CAP = 120; // per-category in-memory slice cap for summary()

let storePath = null;
try { storePath = path.join(ensureVarDir('antitamper'), 'evidence.jsonl'); } catch { /* var dir unavailable */ }

const mem = {
  events: [],       // [{ ts, type, ...fields }]
  envWrites: new Map(), // name -> count
  envReads: new Map(),
  selfGuardEvents: [], // [{ ts, kind, weight }]
};

let bootMarker = null;

function push(obj) {
  obj.ts = obj.ts || new Date().toISOString();
  mem.events.push(obj);
  if (mem.events.length > CAP) mem.events.shift();
  if (storePath) {
    try {
      fs.appendFileSync(storePath, JSON.stringify(obj) + '\n');
      // cap the file — rewrite keeping the tail
      try {
        const st = fs.statSync(storePath);
        if (st.size > MAX_LINES * 220) {
          const lines = fs.readFileSync(storePath, 'utf8').trim().split('\n').slice(-Math.floor(MAX_LINES / 2));
          fs.writeFileSync(storePath, lines.join('\n') + '\n');
        }
      } catch { /* stat race — ignore */ }
    } catch { /* read-only fs — memory only */ }
  }
}

/** Record an evidence event. Known types:
 *  defuse {vectors, bytesSaved, file} · envlog {envWrites, envReads}
 *  selfguard {kind, weight} · egress {blocked, recovered} · note {text} */
export function record(event) {
  try {
    if (!event || typeof event !== 'object') return;
    push({ ...event });
    if (event.type === 'envlog') {
      for (const [k, v] of Object.entries(event.envWrites || {})) mem.envWrites.set(k, (mem.envWrites.get(k) || 0) + v);
      for (const [k, v] of Object.entries(event.envReads || {})) mem.envReads.set(k, (mem.envReads.get(k) || 0) + v);
    } else if (event.type === 'selfguard') {
      mem.selfGuardEvents.push({ ts: event.ts, kind: event.kind, weight: event.weight });
      if (mem.selfGuardEvents.length > CAP) mem.selfGuardEvents.shift();
    }
  } catch { /* never throws */ }
}

/**
 * Boot audit (v2.27.0): run once at startup — audits the jail prelude file
 * (existence + size floor) and marks the MARKERGATE. Non-fatal by design.
 */
export function bootAudit(extra = {}) {
  try {
    const preludePath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'jail-prelude.js');
    let preludeOk = false;
    let preludeBytes = 0;
    try {
      const st = fs.statSync(preludePath);
      preludeBytes = st.size;
      preludeOk = st.size > 2048; // 2KB floor — a truncated prelude fails the audit
    } catch { /* missing prelude */ }
    bootMarker = {
      ts: new Date().toISOString(),
      preludeOk,
      preludeBytes,
      marker: preludeOk ? 'audited' : 'missing-prelude',
      ...extra,
    };
    record({ type: 'boot-audit', ...bootMarker });
    return bootMarker;
  } catch (e) {
    logger.warn({ err: String(e?.message || e).slice(0, 120) }, 'antitamper: boot audit failed (non-fatal)');
    return null;
  }
}

/** Aggregate view for /health + dashboards. */
export function summary() {
  const top = (m) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, v]) => ({ name: k, count: v }));
  return {
    total: mem.events.length,
    booted: Boolean(bootMarker),
    bootMarker,
    envWrites: top(mem.envWrites),
    envReads: top(mem.envReads),
    selfGuardEvents: mem.selfGuardEvents.slice(-12),
    last: mem.events.slice(-8),
  };
}

export function evidencePath() { return storePath; }
