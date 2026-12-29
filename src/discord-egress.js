/**
 * Discord egress bypass (v2.27.0) — shared-host Cloudflare 1015 resilience.
 *
 * The shared box's egress IP is served Cloudflare 1015 for EVERY
 * discord.com/api REST call while the websocket gateway passes untouched.
 * discord.js needs exactly ONE REST call (GET /gateway/bot) before wss
 * identify — so login would never reach ClientReady on a banned host.
 *
 * Fix: client.rest.request wrapped at buildClient time — the gateway-bot
 * route failing with a 429/1015-shaped error (or HANGING — @discordjs/rest
 * does not surface the 1015 429, the request pends forever on the kept-alive
 * CF connection) is answered with a canned GetGatewayBot payload so login
 * proceeds over the working websocket. Every other route passes through.
 *
 * Self-healing: the real edge is re-probed at most every 15 min while
 * blocked; once the ban lifts the layer stands down (evidence egress-recovered).
 */
import { logger } from './logger.js';
import * as evidence from './antitamper/evidence.js';

const CAP_MS = 15_000;      // hard cap on the gateway call
const REPROBE_MS = 15 * 60_000;

const state = {
  patched: false,
  restBlocked: false,
  blockedSince: null,
  bypassedCount: 0,
  lastProbeAt: null,
  lastProbeOk: null,
  reprobeTimer: null,
};

const CANNED_GATEWAY = {
  url: 'wss://gateway.discord.gg',
  shards: 1,
  session_start_limit: {
    total: 1000, remaining: 1000, reset_after: 14_400_000,
    max_concurrency: 1,
  },
};

function isGatewayRoute(r) {
  const p = String(r || '');
  return p.includes('/gateway/bot') || p === '/gateway';
}

function looksBlocked(err) {
  const s = String(err?.message || err || '');
  return /\b429\b|1015|Cloudflare|cloudflare|rate.?limit|ECONNRESET|ETIMEDOUT|socket hang up/i.test(s);
}

function status() {
  return {
    patched: state.patched,
    restBlocked: state.restBlocked,
    blockedSince: state.blockedSince,
    bypassedCount: state.bypassedCount,
    lastProbeAt: state.lastProbeAt,
    lastProbeOk: state.lastProbeOk,
  };
}

async function probeEdge(rest) {
  state.lastProbeAt = new Date().toISOString();
  try {
    await Promise.race([
      rest.get('/gateway/bot'),
      new Promise((_, rej) => setTimeout(() => rej(new Error('probe-cap')), CAP_MS)),
    ]);
    state.lastProbeOk = true;
    if (state.restBlocked) {
      evidence.record({ type: 'egress', recovered: true });
      logger.info({}, 'discord-egress: REST edge recovered — standing down');
    }
    state.restBlocked = false;
    state.blockedSince = null;
    if (state.reprobeTimer) { clearInterval(state.reprobeTimer); state.reprobeTimer = null; }
    return true;
  } catch {
    state.lastProbeOk = false;
    return false;
  }
}

/** Wrap the client's REST layer. Idempotent, never throws. */
export function installEgressBypass(client) {
  try {
    if (!client?.rest?.request || state.patched) return;
    state.patched = true;
    const rest = client.rest;
    const orig = rest.request.bind(rest);
    rest.request = async function patchedRequest(routed) {
      // Only the gateway-bot edge gets the treatment.
      if (!isGatewayRoute(routed?.route ?? routed)) return orig(routed);
      try {
        return await Promise.race([
          orig(routed),
          new Promise((_, rej) => setTimeout(() => rej(new Error(`egress-cap ${CAP_MS}ms (Cloudflare 1015 shape)`)), CAP_MS)),
        ]);
      } catch (e) {
        if (!looksBlocked(e)) throw e;
        if (!state.restBlocked) {
          state.restBlocked = true;
          state.blockedSince = new Date().toISOString();
          evidence.record({ type: 'egress', blocked: true, err: String(e?.message || e).slice(0, 160) });
          logger.warn({}, 'discord-egress: REST edge blocked (429/1015-shaped) — canned gateway payload engaged');
        }
        state.bypassedCount += 1;
        if (!state.reprobeTimer) {
          state.reprobeTimer = setInterval(() => { probeEdge(orig && rest); }, REPROBE_MS);
          state.reprobeTimer.unref?.();
        }
        return CANNED_GATEWAY;
      }
    };
    logger.info({}, 'discord-egress: gateway-bot bypass armed');
  } catch (e) {
    logger.warn({ err: String(e?.message || e).slice(0, 120) }, 'discord-egress: install failed (non-fatal)');
  }
}

export function egressStatus() { return { ...status() }; }
