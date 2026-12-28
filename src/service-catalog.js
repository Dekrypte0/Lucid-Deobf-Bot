/**
 * Lucid Deobf Bot — per-service command catalog (single source of truth).
 *
 * Every supported obfuscator gets its own Discord command (.lph, .ms3, .ms2, …)
 * that FORCES the pipeline onto that family instead of trusting auto-detection.
 * This module is pure metadata + the forced-vs-detected resolution rule, so it
 * can be imported from the command defs, the reply builders and the tests
 * without pulling in the pipeline.
 *
 * Fields:
 *   cmd    — prefix command name (`.77` → cmd '77') and slash command name
 *   name   — display name shown on cards
 *   blurb  — exact description line shown by the supported-commands card
 *   slash  — slash command description (Discord limit: 100 chars)
 *   serviceId — detect.js SERVICES id the command forces (null for .l, which
 *               is the environment logger, not a family pin)
 *   accept — sibling family ids that a STRONG auto-detect may keep instead of
 *            the forced id (sub-family/version truthfulness), e.g. .ms3 keeps
 *            a positively-identified MoonSec V1 sample on the v1 engine.
 *   version — optional version pin applied when the forced family wins, e.g.
 *            .luraph_v15_2 pins 'v15.2' so bannerless builds still hit the
 *            pes-151 v15.2 lane.
 */

import { serviceById } from './detect.js';

export const SERVICE_COMMANDS = [
  {
    cmd: 'l', name: 'Environment Logger',
    blurb: 'Run Script In A Dumper Tool And See What It Records - Most Recommended',
    slash: 'Run the script in a dumper tool and see what it records (most recommended)',
    serviceId: null,
  },
  {
    cmd: 'prom', name: 'Prometheus / WeAreDevs',
    blurb: 'Prometheus-Deobfuscator',
    slash: 'Deobfuscate Prometheus / WeAreDevs files or URLs',
    serviceId: 'prometheus', accept: ['prometheus', 'wearedevs'],
  },
  {
    cmd: 'ms3', name: 'MoonSec V3',
    blurb: 'Deobfuscate Any Moonsec V3 File/URL',
    slash: 'Deobfuscate Any Moonsec V3 File/URL',
    serviceId: 'moonsec_v3', accept: ['moonsec_v3', 'moonsec_v1'],
  },
  {
    cmd: 'ms2', name: 'MoonSec V2',
    blurb: 'Deobfuscate Any Moonsec V2 File/URL',
    slash: 'Deobfuscate Any Moonsec V2 File/URL',
    serviceId: 'moonsec_v2', accept: ['moonsec_v2', 'moonsec_v1'],
  },
  {
    cmd: 'lph', name: 'Luraph',
    blurb: 'Deobfuscate Any Luraph V15.x (incl. v15.2), V14.7, V14.8, And V14.9 File/URL',
    slash: 'Deobfuscate Any Luraph V15.x (incl. v15.2), V14.7, V14.8 And V14.9 File/URL',
    serviceId: 'luraph', accept: ['luraph'],
  },
  {
    cmd: 'tokra', name: 'TokraScript',
    blurb: 'Deobfuscate Any TokraScript (Luraph V14 Numeric Preset) File/URL',
    slash: 'Deobfuscate Any TokraScript (Luraph V14 numeric preset) file/URL',
    serviceId: 'tokrascript', accept: ['tokrascript'],
  },
  {
    cmd: 'clyde', name: 'Clyde',
    blurb: 'Deobfuscate Clyde',
    slash: 'Deobfuscate Clyde files or URLs',
    serviceId: 'clyde',
  },
  {
    cmd: 'psu', name: 'PSU',
    blurb: 'PSU Deobfuscater',
    slash: 'PSU Deobfuscater — any PSU file/URL',
    serviceId: 'psu',
  },
  {
    cmd: 'ib2', name: 'IronBrew2',
    blurb: 'Deobfuscate Any IronBrew2 File/URL',
    slash: 'Deobfuscate Any IronBrew2 File/URL',
    serviceId: 'ironbrew2', accept: ['ironbrew2', 'ironbrew1', 'ironbrew3'],
  },
  {
    cmd: 'hcs', name: 'Hercules',
    blurb: 'Deobfuscate Any Hercules File/URL',
    slash: 'Deobfuscate Any Hercules File/URL',
    serviceId: 'hercules',
  },
  {
    cmd: 'lo', name: 'LuaObfuscator',
    blurb: 'Deobfuscate Any File/URL From LuaObfuscator.com',
    slash: 'Deobfuscate Any File/URL From LuaObfuscator.com',
    serviceId: 'luaobfuscator_com',
  },
  {
    cmd: 'mv', name: 'MoonVeil',
    blurb: 'MoonVeil v1.4.5 And V2 Deobfuscator',
    slash: 'MoonVeil v1.4.5 And V2 Deobfuscator',
    serviceId: 'moonveil',
  },
  {
    cmd: 'iv', name: 'Ironveil',
    blurb: 'Ironveil V1 Deobfuscator',
    slash: 'Ironveil V1 Deobfuscator',
    serviceId: 'ironveil',
  },
  {
    cmd: '77', name: '77fuscator',
    blurb: '77fuscator Deobfuscator',
    slash: '77fuscator Deobfuscator',
    serviceId: '77fuscator',
  },
  {
    cmd: 'goofy', name: 'Goofyscator V10',
    blurb: 'Goofyscator V10 Deobfuscator (vendored 6-Pack devirtualizer)',
    slash: 'Goofyscator V10 Deobfuscator (vendored 6-Pack devirtualizer)',
    serviceId: 'goofyscator',
  },
  {
    cmd: 'luast', name: 'LuaST',
    blurb: 'luast.clv.cloud Levels 1–3 static deobfuscator',
    slash: 'luast.clv.cloud Levels 1-3 static deobfuscator',
    serviceId: 'luast',
  },
  {
    cmd: 'xh', name: 'Xhider',
    blurb: 'Xhider static devirtualizer (.NET 8)',
    slash: 'Deobfuscate Xhider files or URLs',
    serviceId: 'xhider',
  },
  {
    cmd: 'wyn', name: 'wYnFuscate',
    blurb: 'Deobfuscate Any wYnFuscate File/URL',
    slash: 'Deobfuscate Any wYnFuscate File/URL',
    serviceId: 'wynfuscate',
  },
  {
    cmd: 'luarmor', name: 'LuArmor',
    blurb: 'Deobfuscate Any LuArmor Loader File/URL',
    slash: 'Deobfuscate Any LuArmor Loader File/URL',
    serviceId: 'luarmor',
  },
  {
    cmd: 'guard', name: 'LuaGuard',
    blurb: 'Deobfuscate Any Lua Guard File/URL',
    slash: 'Deobfuscate Any Lua Guard File/URL',
    serviceId: 'luaguard',
  },
  {
    cmd: 'obfio', name: 'obfuscator.io',
    blurb: 'obfuscator.io static deobfuscator (JS)',
    slash: 'Deobfuscate obfuscator.io JavaScript files or URLs',
    serviceId: 'obfuscator_io',
  },
  {
    cmd: 'prostone', name: 'Prostone',
    blurb: 'Prostone Deobfuscator — vendored AST+VM pipeline, v2.24.0 port',
    slash: 'Prostone Deobfuscator — any Prostone file/URL',
    serviceId: 'prostone',
  },

  // ---- v2.29.0: full-name aliases + newly supported families --------------------
  // Same pipeline pins as the short commands above, exposed under the exact
  // family/version names users ask for. Luraph version pins set `version` so
  // bannerless v15.2 / v15.1 / v14.3 / v14 builds hit the right dedicated lane.
  {
    cmd: 'luraph_v15_2', name: 'Luraph v15.2',
    blurb: 'Deobfuscate Any Luraph v15.2 File/URL (pes-151 CFG+SSA devirtualizer first)',
    slash: 'Deobfuscate Any Luraph v15.2 File/URL',
    serviceId: 'luraph', accept: ['luraph'], version: 'v15.2',
  },
  {
    cmd: 'luraph_v15_1', name: 'Luraph v15.1',
    blurb: 'Deobfuscate Any Luraph v15.1 File/URL',
    slash: 'Deobfuscate Any Luraph v15.1 File/URL',
    serviceId: 'luraph', accept: ['luraph'], version: 'v15.1',
  },
  {
    cmd: 'luraph_v14_3', name: 'Luraph v14.3',
    blurb: 'Deobfuscate Any Luraph v14.3 File/URL (static payload decoder + disassembler)',
    slash: 'Deobfuscate Any Luraph v14.3 File/URL',
    serviceId: 'luraph', accept: ['luraph', 'tokrascript'], version: 'v14.3',
  },
  {
    cmd: 'luraph_v14', name: 'Luraph v14',
    blurb: 'Deobfuscate Any Luraph v14.x File/URL (wire fast lane + v14 lifters)',
    slash: 'Deobfuscate Any Luraph v14.x File/URL',
    serviceId: 'luraph', accept: ['luraph', 'tokrascript'], version: 'v14',
  },
  {
    cmd: 'hercules', name: 'Hercules',
    blurb: 'Deobfuscate Any Hercules File/URL (vendored .NET 8 engine + Python fallback)',
    slash: 'Deobfuscate Any Hercules File/URL',
    serviceId: 'hercules',
  },
  {
    cmd: 'ironveil', name: 'Ironveil',
    blurb: 'Ironveil V1 Deobfuscator (vendored static engine)',
    slash: 'Ironveil V1 Deobfuscator',
    serviceId: 'ironveil',
  },
  {
    cmd: 'luaobfuscator', name: 'LuaObfuscator',
    blurb: 'Deobfuscate Any File/URL From LuaObfuscator.com',
    slash: 'Deobfuscate Any File/URL From LuaObfuscator.com',
    serviceId: 'luaobfuscator_com',
  },
  {
    cmd: 'prometheus', name: 'Prometheus',
    blurb: 'Prometheus-Deobfuscator (incl. VMify and WeAreDevs lineage)',
    slash: 'Deobfuscate Prometheus / WeAreDevs files or URLs',
    serviceId: 'prometheus', accept: ['prometheus', 'wearedevs'],
  },
  {
    cmd: 'aqua', name: 'Aqua',
    blurb: 'Aqua files (unverified signature — best-effort jailed VM harvest + static peel)',
    slash: 'Deobfuscate Aqua files (best-effort harvest + static peel)',
    serviceId: 'aqua',
  },
  {
    cmd: 'goofyscator_v11', name: 'Goofyscator V11',
    blurb: 'Goofyscator V11 (best-effort harvest + static peel — no V11 devirtualizer yet)',
    slash: 'Goofyscator V11 best-effort (jailed VM harvest + static peel)',
    serviceId: 'goofyscator_v11',
  },
  {
    cmd: 'goofyscator_v10', name: 'Goofyscator V10',
    blurb: 'Goofyscator V10 Deobfuscator (vendored 6-Pack devirtualizer)',
    slash: 'Goofyscator V10 Deobfuscator (vendored 6-Pack devirtualizer)',
    serviceId: 'goofyscator', accept: ['goofyscator'],
  },
  {
    cmd: 'leakd', name: 'LeakD',
    blurb: 'LeakD V.1.x files (Prostone AST+VM partial lift, harvest fallback, honestly labelled partial)',
    slash: 'Deobfuscate LeakD files or URLs (AST partial lift + harvest fallback)',
    serviceId: 'leakd',
  },
  {
    cmd: 'fulcrum', name: 'Fulcrum (experimental)',
    blurb: 'Fulcrum / polsec.net static SSA deobfuscator (experimental)',
    slash: 'Fulcrum / polsec.net static deobfuscator (experimental)',
    serviceId: 'fulcrum',
  },
  {
    cmd: 'moonsec_v3', name: 'MoonSec V3 (.NET)',
    blurb: 'MoonSec V3 Deobfuscator (.NET static devirtualizer + luadec decompiler)',
    slash: 'Deobfuscate MoonSec V3 with the .NET static devirtualizer',
    serviceId: 'moonsec_v3', accept: ['moonsec_v3', 'moonsec_v1'],
  },
  {
    cmd: '77fuscator', name: '77fuscator (.NET 8)',
    blurb: '77fuscator Deobfuscator (.NET 8 static engine + luadec/unluac)',
    slash: '77fuscator Deobfuscator (.NET 8 static engine)',
    serviceId: '77fuscator',
  },
  {
    cmd: 'unluau', name: 'Unluau (Luau bytecode)',
    blurb: 'Unluau.CLI Luau bytecode decompiler (RSB1 / raw Luau chunks)',
    slash: 'Decompile Luau bytecode with Unluau.CLI (drop it in deobfuscators/unluau/dist/)',
    serviceId: 'unluau',
  },
];

/** Exact per-command lines rendered by the supported-commands card. */
export function serviceCommandLines(prefix = '.') {
  return SERVICE_COMMANDS.map((s) => `\`${prefix}${s.cmd}\` — **${s.name}** (${s.blurb})`);
}

/** The exact usage line rendered by the supported-commands card. */
export function serviceUsageLine(prefix = '.') {
  return `Usage: ${prefix}<cmd> [raw URL] or attach a .lua / .txt file.`;
}

/**
 * Forced-service resolution rule.
 *
 * @param best    detectService().best — { service, score, confidence, … } | null
 * @param forced  { id, accept?, tag? } — the command's pin request
 * @returns the SERVICES descriptor to force, or null to keep auto-detection
 *   (when the detector positively identified an accepted sibling family).
 *
 * Rules:
 *   - no forced request → null (pure auto)
 *   - detector hit (score ≥ 45) on an ACCEPTED family → null (auto wins; this
 *     keeps MoonSec V1 under .ms3 and WeAreDevs under .prom truthful)
 *   - anything else (unknown, weak or foreign detection) → the forced family.
 *     An explicit command choice always beats the detector.
 */
export function resolveForced(best, forced) {
  if (!forced || !forced.id) return null;
  const accept = Array.isArray(forced.accept) && forced.accept.length ? forced.accept : [forced.id];
  if (best && best.service && best.score >= 45 && accept.includes(best.service.id)) return null;
  return serviceById(forced.id);
}
