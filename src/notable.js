/**
 * Notable-string classifier (v2.25.0).
 *
 * Scans recovered strings for security-relevant markers — Discord webhooks,
 * bot tokens, IP-loggers, loader URLs, session/credential material — so the
 * delivered cards can flag exfiltration surface at a glance (.l / .scan).
 *
 * Pure functions, never throws.
 */

const KINDS = {
  webhook: 'Discord webhook',
  token: 'credential/token',
  iplogger: 'IP-logger link',
  loader: 'remote loader',
  url: 'URL',
  ip: 'IP address',
  key: 'key system',
  cookie: 'session material',
  exec: 'executor reference',
  obf: 'obfuscator signature',
};

const RE_WEBHOOK = /https?:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api(?:\/v\d+)?\/webhooks\/\d{10,}\/[\w-]{30,}/i;
const RE_TOKEN = /\b[\w-]{24}\.[\w-]{6}\.[\w-]{27,38}\b|xox[bpoas]-[\w-]{10,}|gh[pousr]_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{12,16}\b/;
const RE_IPLOGGER = /https?:\/\/[^\s"']*?(?:iplogger|grabify|ipgrab|psycatgames|yuikun|shortur|linkvertise)\.[^\s"']*/i;
const RE_LOADER = /https?:\/\/[^\s"']*(?:loadstring|loader|script(?:-?hub)?|raw\.|gist|pastefy|pastebin|gitlab|githubusercontent|r2\.dev|pages\.dev|vercel\.app|workers\.dev|replit)[^\s"']*/i;
const RE_URL = /https?:\/\/[^\s"'<>()]{6,}/i;
const RE_IP = /\b(?:\d{1,3}\.){3}\d{1,3}\b/;
const RE_KEY = /\b(?:key|hwid|whitelist|license|auth)[\s_-]?(?:system|check|gate|req)?\b[^\n]{0,40}/i;
const RE_COOKIE = /(?:\.ROBLOSECURITY|_|cookie|session)\s*[=:]\s*["'][A-Za-z0-9_%+\-/=]{20,}["']/i;
const RE_EXEC = /\b(?:getgenv|getgc|identifyexecutor|getexecutorname|request|syn\.request|http_request|writefile|queue_on_teleport)\b/;
const RE_OBF = /\b(?:Luraph|MoonSec|IronBrew|Prometheus|GoofyScator|Voltfuscator|Xhider|MoonVeil|LeakD|xQi)\b/i;

const MAX_PER_KIND = 24;
const MAX_TOTAL = 96;

/** Classify a list of strings → [{ kind, s }] (deduped, capped, longest first). */
export function scanNotable(strings, { maxTotal = MAX_TOTAL } = {}) {
  const out = [];
  const seen = new Set();
  const perKind = new Map();
  const add = (kind, s) => {
    const v = String(s || '').trim();
    if (!v || v.length < 6 || v.length > 400) return;
    const key = `${kind}:${v}`;
    if (seen.has(key)) return;
    seen.add(key);
    const n = perKind.get(kind) || 0;
    if (n >= MAX_PER_KIND) return;
    perKind.set(kind, n + 1);
    out.push({ kind, s: v });
  };
  for (const raw of Array.isArray(strings) ? strings : []) {
    const s = String(raw || '');
    if (!s || s.length > 2000) continue;
    const mWebhook = s.match(RE_WEBHOOK); if (mWebhook) add('webhook', mWebhook[0]);
    const mToken = s.match(RE_TOKEN); if (mToken) add('token', mToken[0]);
    const mIplog = s.match(RE_IPLOGGER); if (mIplog) add('iplogger', mIplog[0]);
    const mCookie = s.match(RE_COOKIE); if (mCookie) add('cookie', mCookie[0]);
    const mExec = s.match(RE_EXEC); if (mExec) add('exec', mExec[0]);
    const mLoader = s.match(RE_LOADER); if (mLoader) add('loader', mLoader[0]);
    const mIp = s.match(RE_IP); if (mIp && !mWebhook) add('ip', mIp[0]);
    if (RE_KEY.test(s) && s.length < 160) add('key', s);
    if (RE_OBF.test(s) && s.length < 120) add('obf', s);
    if (!mLoader) {
      const mUrl = s.match(RE_URL); if (mUrl) add('url', mUrl[0]);
    }
    if (out.length >= maxTotal) break;
  }
  return out.slice(0, maxTotal);
}

/** Human label for a kind (reply-facing). Unknown kinds pass through. */
export function kindLabel(kind) {
  return KINDS[kind] || String(kind || 'marker');
}

export const NOTABLE_KINDS = KINDS;
