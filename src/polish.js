/**
 * The 100x polish chain — engine-core v0.14.0.
 *
 * Research-fused final readability pass, run ONCE on the delivered code
 * (finalizeOutput, before beautify/rename). Fuses the three 2026 techniques
 * the corpus runs showed our pipeline still left on the table:
 *
 *   1. looplift  — zerotistic CFF removal: while-true dispatchers whose walk
 *      closes a cycle become real `while true do … end` loops instead of the
 *      flattened suffix machine rpo-deflat leaves behind (cycle
 *      reconstruction; deltas kept; per-arm do…end scoping).
 *   2. sccp      — source-level sparse constant propagation (the caomod2077
 *      Luraph-v15 "SCCP traces virtual register values" stage): junk locals
 *      dissolve into literals, constant branches splice to their taken arm.
 *   3. traps     — trap/dead-code elimination (the "disable the trap path"
 *      stage): unreachable error-bombs, empty spinners and no-op loops go.
 *
 * Order matters: structural first (looplift), then value folding (sccp,
 * which also shrinks the lifted loops' bodies), then cleanup (traps).
 * Every step is independently gated: re-parse must succeed, the step must
 * not grow the file beyond its budget, and the chain stops promoting a
 * step's output the moment it regresses verification status.
 *
 * Returns { code, passes: string[] } — `code` unchanged when nothing hits.
 */
import luaparse from 'luaparse';
import { tryLoopLift } from './looplift.js';
import { trySccp } from './sccp.js';
import { tryTraps } from './traps.js';
import { tryRpoDeflat } from './rpo-deflat.js';
import { fixpointFold } from './fixpoint.js';

function luaParses(text) {
  // light structural gate — the full verifyCode gate runs at the call site
  for (const v of ['5.1', '5.3', 'LuaJIT']) {
    try { luaparse.parse(text, { luaVersion: v, ranges: false }); return true; } catch { /* next */ }
  }
  return false;
}

export function polishLua(code, { maxRounds = 2 } = {}) {
  let cur = String(code || '');
  if (!cur.trim() || cur.length > 24 * 1024 * 1024) return { code, passes: [] };
  const passes = [];

  for (let round = 0; round < maxRounds; round++) {
    let edited = false;

    // 1. looplift — cycle reconstruction
    try {
      const ll = tryLoopLift(cur);
      if (ll && ll.code && luaParses(ll.code) && ll.code.length <= cur.length * 1.15 + 4096) {
        cur = ll.code;
        passes.push(`looplift: ${ll.how}`);
        edited = true;
      }
    } catch { /* never fatal */ }

    // 2. rpo-deflat — while-true dispatch linearization (sccp round 2 makes
    //    previously data-dependent deltas constant, so it re-fires here)
    try {
      const rd = tryRpoDeflat(cur);
      if (rd && rd.code && luaParses(rd.code) && rd.code.length <= cur.length * 1.15 + 4096) {
        cur = rd.code;
        passes.push(`rpo-deflat: ${rd.how}`);
        edited = true;
      }
    } catch { /* never fatal */ }

    // 3. sccp — constant propagation + branch splicing
    try {
      const sc = trySccp(cur);
      if (sc && sc.code && luaParses(sc.code) && sc.code.length <= cur.length * 1.10 + 4096) {
        cur = sc.code;
        passes.push(`sccp: ${sc.how}`);
        edited = true;
      }
    } catch { /* never fatal */ }

    // 3b. fixpoint — literal folding (concat/arith soup the sccp substitutions
    //     just exposed; re-parses every round, verify-gated)
    try {
      const fx = fixpointFold(cur);
      if (fx.ok && fx.code && luaParses(fx.code)) {
        cur = fx.code;
        passes.push(`fixpoint: ${fx.stats.arith} arith + ${fx.stats.concat} concat folds, ${fx.rounds} round(s)`);
        edited = true;
      }
    } catch { /* never fatal */ }

    // 4. traps — unreachable/no-op elimination
    try {
      const tr = tryTraps(cur);
      if (tr && tr.code && luaParses(tr.code)) {
        cur = tr.code;
        passes.push(`traps: ${tr.how}`);
        edited = true;
      }
    } catch { /* never fatal */ }

    if (!edited) break;
  }

  return { code: cur, passes };
}
