/**
 * .get / /get — the script from behind the web (v2.32.0).
 *
 * HttpGet semantics: fetches exactly what an executor's `game:HttpGet` would
 * download. Paste hosts (Pastefy/GitHub/Gist/Pastebin/Discord) use the
 * fetchurl.js service resolvers; every other host (x-hub pages.dev, LuArmor
 * APIs, LuaProtect, CDNs, raw hosts) is fetched direct with executor headers
 * — Roblox UA first (Roblox/Win32), bot-UA fallback — so UA-gated loaders
 * serve the same payload they serve in-game.
 *
 * Paste the whole `loadstring(game:HttpGet("https://…"))()` line and the
 * inner URL is pulled out automatically. `deobf` option chains the fetch
 * straight into the full pipeline.
 */
import { CONFIG } from '../config.js';
import { fetchFromUrl, safeFetch, looksLikeUrl, normalizeUrl } from '../fetchurl.js';
import { getReply, errorReply } from '../replies.js';
import { deobfuscate } from '../pipeline.js';
import { finalizeReadable } from '../finalize.js';
import { detectService } from '../detect.js';
import { logger } from '../logger.js';
import { describe as dbDescribe, logDeobf } from '../db.js';

const EXECUTOR_UA = 'Roblox/Win32';
const FALLBACK_UA = 'Mozilla/5.0 (X11; Linux x86_64) LucidDeobf/2.39';

/** Pull the inner URL out of a loader line (HttpGet / loadstring / bare). */
export function extractUrlFromLoader(text) {
  const t = String(text || '').trim();
  let m = /HttpGet\(\s*["']([^"']+)["']/.exec(t);
  if (m) return m[1];
  m = /loadstring\s*\(\s*["']([^"']+)["']/.exec(t);
  if (m && /^https?:\/\//i.test(m[1])) return m[1];
  m = /(["'])(https?:\/\/[^\s"']+)\1/.exec(t);
  if (m && looksLikeUrl(m[2])) return m[2];
  if (looksLikeUrl(t)) return String(normalizeUrl(t));
  return null;
}

/** Loader sniff line — what family is this payload likely gated by? */
export function sniffLoader(buf) {
  const head = buf.subarray(0, 8192).toString('utf8');
  const checks = [
    [/MoonSec[V ]?3|moonsec.*v3/i, 'MoonSec V3'],
    [/MoonSec[V ]?2|moonsec.*v2/i, 'MoonSec V2'],
    [/Luraph|LPH_|LuraphObfuscator/i, 'Luraph'],
    [/IronBrew|Aztup/i, 'IronBrew'],
    [/Prometheus|prometheus/i, 'Prometheus'],
    [/ONYX|QuantumOnyx/i, 'QuantumOnyx'],
    [/PSU|PseudoStream/i, 'PSU'],
    [/LuArmor|luarmor/i, 'LuArmor'],
    [/LuaProtect/i, 'LuaProtect'],
    [/FlowAuth/i, 'FlowAuth'],
    [/string\.pack|unpack/i, 'string.pack VM'],
    [/xQi/i, 'xQi'],
  ];
  for (const [re, label] of checks) if (re.test(head)) return label;
  return null;
}

async function fetchExecutorStyle(url) {
  // Roblox UA first — UA-gated loaders serve the in-game payload; bot-UA fallback.
  const errors = [];
  for (const ua of [EXECUTOR_UA, FALLBACK_UA]) {
    try {
      const r = await safeFetch(url, {
        maxBytes: CONFIG.maxUploadBytes,
        timeoutMs: 30_000,
        headers: { 'user-agent': ua },
      });
      if (r && r.buffer && r.buffer.length) return r;
      errors.push(`${ua}: empty body`);
    } catch (e) {
      errors.push(`${ua}: ${String(e?.message || e).slice(0, 140)}`);
    }
  }
  return { error: errors.join(' · ') };
}

export default {
  name: 'get',
  description: 'Fetch the script from behind the web (HttpGet semantics — LuArmor/LuaProtect/x-hub hubs)',
  usage: '.get <link | loadstring(game:HttpGet(...))>',
  slash: {
    options: [
      { name: 'url', description: 'URL or a full loadstring(game:HttpGet(...))() line', type: 'STRING', required: true },
      { name: 'deobf', description: 'Also run the full deobfuscation pipeline on the fetched payload', type: 'BOOLEAN', required: false },
    ],
  },

  async run(ctx) {
    await ctx.defer();
    const slashUrl = ctx.interaction?.options?.getString('url') || '';
    const slashDeobf = Boolean(ctx.interaction?.options?.getBoolean?.('deobf'));
    const argRaw = slashUrl || (ctx.args || []).join(' ') || '';
    const wantDeobf = slashDeobf || /\bdeobf\b/i.test(String(argRaw));
    const url = extractUrlFromLoader(argRaw);
    if (!url) {
      return ctx.reply(errorReply('No URL found', 'Paste a link or the whole `loadstring(game:HttpGet("…"))()` line.'));
    }

    let r = await fetchExecutorStyle(url);
    if (r.error && !r.buffer) {
      // paste-host fallback via the service resolvers
      try {
        const svc = await fetchFromUrl(url, { maxBytes: CONFIG.maxUploadBytes });
        if (svc?.buffer?.length) r = svc;
        else if (svc?.error) r = { error: `${r.error} · resolver: ${svc.error}` };
      } catch (e) {
        r = { error: `${r.error} · resolver: ${String(e?.message || e).slice(0, 140)}` };
      }
    }
    if (!r.buffer || r.error) {
      return ctx.reply(errorReply('Fetch failed', String(r.error || 'empty payload').slice(0, 300)));
    }

    const buf = r.buffer;
    const sniff = sniffLoader(buf);
    const sha = buf.toString('hex').slice(0, 16);

    try {
      if (dbDescribe().enabled) {
        logDeobf({
          userId: ctx.userId,
          guildId: ctx.interaction?.guildId || ctx.message?.guildId || null,
          command: 'get',
          family: sniff || null,
          confidence: sniff ? 60 : 0,
          success: true,
          filename: 'payload.lua',
          size: buf.length,
          source: 'link',
        });
      }
    } catch { /* db optional */ }

    if (!wantDeobf) {
      return ctx.send(getReply({
        url, finalUrl: r.finalUrl || url, bytes: buf.length, sha256: sha,
        fetchMode: r.via || 'direct (executor UA)', contentType: r.contentType || null,
        redirects: r.redirects || null,
        sniff, buffer: buf,
      }));
    }

    // deobf chain — run the full pipeline on the fetched payload
    try {
      const result = await deobfuscate({ buffer: buf, filename: 'payload.lua', sourceUrl: url });
      return ctx.send(getReply({
        url, finalUrl: r.finalUrl || url, bytes: buf.length, sha256: sha,
        fetchMode: `${r.via || 'direct (executor UA)'} → deobf chain`,
        contentType: r.contentType || null, redirects: r.redirects || null,
        sniff, buffer: buf, deobfResult: result, deobfCodeName: result.codeName || 'deobfuscated.lua',
      }));
    } catch (e) {
      return ctx.reply(errorReply('Deobf failed after fetch', String(e?.message || e).slice(0, 300)));
    }
  },
};
