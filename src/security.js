/**
 * Lucid Deobf Bot — RCE / sandboxing hardening for the deobf engine bridge.
 *
 * The engine is a static-analysis Rust binary (it never executes the sample).
 * Defence-in-depth anyway:
 *   1. ENV SCRUB        — only an allowlist of safe vars reaches the child;
 *                         DISCORD_TOKEN / PASTEFY_TOKEN / GITHUB_TOKEN never leak.
 *   2. ARG VALIDATION   — no NUL bytes / control chars in argv.
 *   3. ISOLATED WORKDIR — fresh 0700 tmpdir per run.
 *   4. NO-NETWORK HINT  — NO_NETWORK=1 injected.
 *   5. PARENT-DEATH KILL— children SIGKILLed when the bot exits.
 *   6. BOUNDED RESOURCES— hard timeout + maxBuffer + concurrency cap.
 *
 * No vm2 / isolated-vm (both have public sandbox-escape CVEs in 2026).
 */
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { logger } from './logger.js';

const ENV_ALLOWLIST = new Set([
  'PATH', 'HOME', 'USER', 'USERNAME', 'LOGNAME',
  'LANG', 'LC_ALL', 'LC_CTYPE', 'LANGUAGE',
  'TMPDIR', 'TEMP', 'TMP',
  'TZ', 'TERM',
  // Windows process basics (CreateProcess / Python startup); never secrets.
  'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT',
  'NO_NETWORK', 'BYPASSX_DEOBF_NO_NETWORK',
]);

const ENV_DENYLIST = new Set([
  'DISCORD_TOKEN', 'DISCORD_BOT_TOKEN', 'DISCORD_CLIENT_ID', 'DISCORD_PUBLIC_KEY',
  'PASTEFY_TOKEN', 'GITHUB_TOKEN', 'GH_TOKEN', 'GH_PAT', 'RENDER_TOKEN',
  'DATABASE_URL', 'REDIS_URL', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY',
  'NPM_TOKEN', 'NODE_AUTH_TOKEN', 'npm_token', 'BOT_TOKEN',
]);

// Extra vars internal adapters may inject (e.g. PYTHON_BIN, DEVIRT_* tuning).
// Deliberately narrow: arbitrary parent environment never leaks through.
const EXTRA_ENV_KEY_RE = /^(?:PYTHON_BIN|PYTHONPATH|DEOB_[A-Z0-9_]+|DEVIRT_[A-Z0-9_]+|LUCID_[A-Z0-9_]+)$/;

function safeExtraEnv(extra) {
  const out = {};
  if (!extra || typeof extra !== 'object') return out;
  for (const [key, raw] of Object.entries(extra)) {
    if (!EXTRA_ENV_KEY_RE.test(key)) continue;
    if (ENV_DENYLIST.has(key)) continue;
    if (/(?:^|_)(TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|PRIVATE_KEY)(?:$|_)/i.test(key)) continue;
    if (typeof raw !== 'string' || !raw.length) continue;
    if (/[\x00\r\n]/.test(raw)) continue;
    out[key] = raw;
  }
  return out;
}

export function buildSandboxEnv(extraEnv = null, prependPath = null) {
  const out = {};
  const parent = process.env;
  for (const key of ENV_ALLOWLIST) {
    if (typeof parent[key] === 'string' && parent[key].length) out[key] = parent[key];
  }
  out.BYPASSX_DEOBF_NO_NETWORK = '1';
  out.NO_NETWORK = '1';
  // Disciplined Python children: UTF-8 piped output, no .pyc litter in vendor/.
  out.PYTHONDONTWRITEBYTECODE = '1';
  out.PYTHONUTF8 = '1';
  out.PYTHONIOENCODING = 'utf-8';
  out.PYTHONUNBUFFERED = '1';
  // Extra dirs (vendored runtimes) must be visible before the host PATH. The
  // child inherits only the sanitized PATH, so nothing secret is exposed.
  if (prependPath) {
    const dirs = (Array.isArray(prependPath) ? prependPath : [prependPath])
      .filter((d) => typeof d === 'string' && d.length && !/[\x00\r\n]/.test(d));
    if (dirs.length) {
      const base = out.PATH || (process.platform === 'win32' ? out.Path : '') || '';
      out.PATH = [...dirs, ...(base ? [base] : [])].join(path.delimiter);
    }
  }
  Object.assign(out, safeExtraEnv(extraEnv));
  for (const key of Object.keys(out)) {
    if (ENV_DENYLIST.has(key)) { delete out[key]; continue; }
    if (/(?:^|_)(TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|PRIVATE_KEY)(?:$|_)/i.test(key)) delete out[key];
  }
  return out;
}

export function validateArgs(args) {
  if (!Array.isArray(args)) throw new Error('args must be an array');
  const out = [];
  for (const a of args) {
    if (typeof a !== 'string' || a.length === 0) throw new Error(`invalid argv element (type ${typeof a})`);
    if (a.includes('\0')) throw new Error('NUL byte in argv');
    if (/[\x00-\x1f\x7f]/.test(a)) throw new Error('control char in argv');
    out.push(a);
  }
  return out;
}

const activeChildren = new Set();

function killTree(child, signal = 'SIGKILL') {
  if (!child) return;
  // Windows: child.kill() leaves grandchildren (Python lifters, luau harnesses)
  // alive. taskkill /T walks the whole process tree before the parent dies.
  if (process.platform === 'win32' && child.pid) {
    try {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        stdio: 'ignore', windowsHide: true, timeout: 5000,
      });
      return;
    } catch { /* fall through to child.kill */ }
  }
  try { child.kill(signal); } catch { /* already dead */ }
}

function reapChildren() {
  for (const child of activeChildren) killTree(child, 'SIGKILL');
  activeChildren.clear();
}
process.once('exit', reapChildren);
const termHandler = (sig) => {
  reapChildren();
  process.exit(128 + (sig === 'SIGINT' ? 2 : 15));
};
process.once('SIGINT', () => termHandler('SIGINT'));
process.once('SIGTERM', () => termHandler('SIGTERM'));

/**
 * Spawn a process with all hardening applied.
 * Resolves { code, stdout, stderr, killed, pid }.
 */
export function spawnHardened(binaryPath, args, {
  cwd, timeoutMs = 120_000, maxBuffer = 32 * 1024 * 1024, label = 'proc',
  killSignal = 'SIGKILL', input, extraEnv = null, prependPath = null,
  signal = null,
} = {}) {
  const safeArgs = validateArgs(args);
  const env = buildSandboxEnv(extraEnv, prependPath);
  const wantsStdin = input !== undefined && input !== null;
  if (signal && signal.aborted) {
    return Promise.resolve({ code: 124, stdout: '', stderr: 'aborted before spawn', killed: true, pid: null });
  }
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(binaryPath, safeArgs, {
        cwd,
        env,
        stdio: [wantsStdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        detached: false,
        windowsHide: true,
        killSignal,
      });
    } catch (e) {
      resolve({ code: 1, stdout: '', stderr: String(e.message || e).slice(0, 400), killed: false, pid: null });
      return;
    }
    if (wantsStdin) {
      // Child may exit before draining stdin (EPIPE) - never let that become
      // an unhandled stream error that crashes the bot.
      child.stdin.on('error', () => { /* child closed stdin early */ });
      try { child.stdin.end(Buffer.isBuffer(input) ? input : String(input), 'utf8'); }
      catch { /* stream already gone */ }
    }
    activeChildren.add(child);
    const pid = child.pid || null;
    const stdoutChunks = [];
    const stderrChunks = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let killed = false;
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      killed = true;
      killTree(child, killSignal);
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      killed = true;
      // v2.11.0 (Biggest Scan exploit): graceful-first kill. The jailed workers
      // (harvester / vm-lift) install SIGTERM handlers that dumpAndExit their
      // PARTIAL capture (decrypted string pool, load()-chunks, VM state).
      // SIGKILL-first lost every timed-out run's pool — e.g. MoonSec V3 escrow
      // spins after budget exhaustion and died with zero strings despite
      // having decrypted 145 of them. SIGTERM → 1.5s grace → killSignal.
      if (process.platform === 'win32') {
        // No SIGTERM semantics on Windows: terminate the whole tree now so
        // Python/luau grandchildren cannot outlive the job.
        killTree(child, killSignal);
        return;
      }
      killTree(child, 'SIGTERM');
      // hard backstop if the process ignores the graceful signal
      setTimeout(() => killTree(child, killSignal), 1_500).unref();
    }, Math.max(1000, timeoutMs));

    child.stdout.on('data', (chunk) => {
      if (stdoutBytes < maxBuffer) { stdoutChunks.push(chunk); stdoutBytes += chunk.length; }
      else if (!killed) { killed = true; killTree(child, 'SIGKILL'); }
    });
    child.stderr.on('data', (chunk) => {
      if (stderrBytes < maxBuffer) { stderrChunks.push(chunk); stderrBytes += chunk.length; }
    });
    const finalize = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      activeChildren.delete(child);
      resolve({
        code: typeof code === 'number' ? code : (killed ? 124 : 1),
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        killed,
        pid,
      });
    };
    child.on('error', (err) => {
      logger.warn({ err: String(err.message || err).slice(0, 200), label }, 'spawn error');
      finalize(1);
    });
    child.on('close', (code, signal) => {
      if (signal && !killed) killed = true;
      finalize(typeof code === 'number' ? code : (killed ? 124 : 1));
    });
  });
}
