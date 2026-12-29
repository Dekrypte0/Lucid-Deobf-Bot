/**
 * Interactive engine-picker session store (v2.30.0).
 *
 * A weakly-detected `.deobf` upload parks here (buffer retained) while the
 * user picks an engine / Luraph version from the Components-V2 picker. The
 * session TTL (15 min) auto-runs the job unforced — never-fail semantics: an
 * abandoned picker still delivers output.
 */
import crypto from 'node:crypto';

const TTL_MS = 15 * 60_000;
const MAX_SESSIONS = 64;

const sessions = new Map(); // token -> session
const expiryHooks = new Set();

function sweep() {
  const now = Date.now();
  for (const [token, s] of sessions) {
    if (s.status !== 'pending') continue;
    if (now - s.createdAt > TTL_MS) {
      sessions.delete(token);
      for (const cb of expiryHooks) {
        try { cb(s); } catch { /* hook failures never break the sweep */ }
      }
    }
  }
  // hard cap — drop the oldest pending sessions
  while (sessions.size > MAX_SESSIONS) {
    const oldest = [...sessions.entries()]
      .filter(([, s]) => s.status === 'pending')
      .sort((a, b) => a[1].createdAt - b[1].createdAt)[0];
    if (!oldest) break;
    sessions.delete(oldest[0]);
  }
}

const sweeper = setInterval(sweep, 30_000);
if (sweeper.unref) sweeper.unref();

/** Park a job: returns the session (with .token) the picker rides on. */
export function createSession(payload = {}) {
  const token = crypto.randomBytes(16).toString('hex');
  const s = {
    token,
    createdAt: Date.now(),
    status: 'pending',   // pending → running | cancelled
    view: 'obf',         // 'obf' (engine chooser) | 'ver' (luraph version block)
    ...payload,
  };
  sessions.set(token, s);
  return s;
}

/** Peek (owner check + card re-render use this). */
export function getSession(token) { return sessions.get(token) || null; }

/** Consume — only a 'pending' session can be taken; the caller flips status. */
export function takeSession(token) {
  const s = sessions.get(token) || null;
  if (s) sessions.delete(token);
  return s;
}

/** Switch the picker view ('obf' ↔ 'ver'). */
export function setView(token, view) {
  const s = sessions.get(token);
  if (s) s.view = view;
}

/** Register the TTL expiry hook (auto-run). Returns an unsubscribe fn. */
export function onSessionExpired(cb) {
  expiryHooks.add(cb);
  return () => expiryHooks.delete(cb);
}

/** Test/ops helper. */
export function sessionCount() { return sessions.size; }
