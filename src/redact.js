/**
 * Secret redaction (v1.4.0-era) — every log line, evidence row and error
 * surface passes through here so tokens/webhooks/keys never land in logs,
 * evidence files or Discord-visible text.
 */

const PATTERNS = [
  // Discord bot tokens
  [/[\w-]{24}\.[\w-]{6}\.[\w-]{27,38}/g, '[redacted-token]'],
  // Discord webhooks (keep the tail so debugging still works)
  [/https?:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api(?:\/v\d+)?\/webhooks\/(\d{6,})\/[\w-]{20,}/gi,
    (m, id) => `https://discord.com/api/webhooks/${id.slice(0, 4)}…/[redacted]`],
  // Bearer / GitHub / OpenAI / AWS shapes
  [/Bearer\s+[\w.~-]{12,}/gi, 'Bearer [redacted]'],
  [/gh[pousr]_[A-Za-z0-9]{20,}/g, 'gh_[redacted]'],
  [/sk-[A-Za-z0-9_-]{16,}/g, 'sk-[redacted]'],
  [/AKIA[0-9A-Z]{12,16}/g, 'AKIA[redacted]'],
  // .env-style assignments
  [/((?:DISCORD_TOKEN|TOKEN|SECRET|PASSWORD|PIN|API_KEY|APIKEY)\s*[=:]\s*)\S+/gi, '$1[redacted]'],
];

export function redactSecrets(text) {
  let s = String(text ?? '');
  for (const [re, rep] of PATTERNS) {
    try { s = s.replace(re, rep); } catch { /* a broken pattern never breaks logging */ }
  }
  return s;
}

export function redactBuffer(buf) {
  return Buffer.from(redactSecrets(buf.toString('utf8')), 'utf8');
}

export default { redactSecrets, redactBuffer };
