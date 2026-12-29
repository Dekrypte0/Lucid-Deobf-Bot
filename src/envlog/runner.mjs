/**
 * envlog runtime runner (v2.41.0) — ESM port of the MEGA archive's
 * lua-deobfuscator-bot `src/envlog/runner-legacy.js`, adapted to this bot's
 * security model (src/security.js hardened spawn) and binary layout.
 *
 * What it does: instruments the user source (GC-object registration via
 * luau-ast when available), assembles the harness (bundled runtime + config
 * + driver tail), runs it under a Luau CLI binary that carries the envlog
 * host bridge (bin/luau-envlog — see scripts/build-native.mjs), and parses
 * the \x1e-prefixed JSON record stream between ENVLLOG-BEGIN/END markers.
 *
 * Capability contract (honest failure, never a crash):
 *   · no suitable binary → { ok:false, status:'unavailable' } with a note;
 *     the probe is a cheap capability check (setfenv + loadstring must exist
 *     in the outer VM, the archive runtime's Lua 5.1-style module loader).
 *   · the record stream parser reassembles chunked trace-capture /
 *     payload-source transports exactly like the original parseStream.
 *
 * Premium profile note: runtime/ is present, but rebuilding its host binary
 * requires the archive's `artifacts/lph-v152-host-engine-iLB09l/Repl.cpp`
 * snapshot (absent from our extract) — premium runs are refused with that
 * reason instead of pretending.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { spawnHardened } from '../security.js';
import { buildRuntime } from './bundle.mjs';
import { renderTape } from './tape.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..', '..');

const REC = '\x1e';
export const MARK_BEGIN = `${REC}ENVLLOG-BEGIN${REC}`;
export const MARK_END = `${REC}ENVLLOG-END${REC}`;

const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

function repoBin(name) {
  return path.join(ROOT, 'bin', name);
}

let probeCache = null;

/**
 * Capability probe: the archive runtime drives guest code through
 * loadstring + setfenv. Stock Luau CLI has loadstring but no setfenv; the
 * host-bridge build registers __envlog_setfenv, and the harness binds it
 * as the global `setfenv`. Probe result is cached per binary path.
 */
function probeBinary(binPath) {
  if (probeCache && probeCache[binPath] !== undefined) return probeCache[binPath];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'envlog-probe-'));
  try {
    const file = path.join(tmp, 'probe.luau');
    fs.writeFileSync(file, 'print(setfenv == nil and "NO-SETFENV" or "OK")', 'utf8');
    const r = spawnSync(binPath, [file], { encoding: 'utf8', timeout: 15_000, windowsHide: true });
    const out = String(r.stdout || '');
    probeCache = probeCache || {};
    probeCache[binPath] = r.status === 0 && out.includes('OK') && !out.includes('NO-SETFENV');
    return probeCache[binPath];
  } catch {
    probeCache = probeCache || {};
    probeCache[binPath] = false;
    return false;
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* tmp only */ }
  }
}

export function findLuauEnvlog() {
  const candidates = [
    process.env.LUAU_BIN && fs.existsSync(process.env.LUAU_BIN) ? process.env.LUAU_BIN : null,
    repoBin('luau-envlog'),
  ].filter(Boolean);
  for (const p of candidates) {
    try { fs.accessSync(p, fs.constants.X_OK); } catch { continue; }
    if (probeBinary(p)) return { path: p, kind: 'envlog' };
  }
  return null;
}

export function findLuauAst() {
  const candidates = [
    process.env.LUAU_AST_BIN || null,
    repoBin('luau-ast'),
    path.join(ROOT, 'vendor', 'luraph-lord', 'bin', 'luau-ast'),
  ].filter(Boolean);
  return candidates.find((c) => { try { fs.accessSync(c, fs.constants.X_OK); return true; } catch { return false; } }) || null;
}

function longString(s) {
  let level = 0;
  while (s.includes(']' + '='.repeat(level) + ']') || s.endsWith(']' + '='.repeat(level))) level++;
  const eq = '='.repeat(level);
  return `[${eq}[\n${s}]${eq}]`;
}

export function exactLongStringExpression(value) {
  const text = `x${String(value || '')}`;
  let level = 0;
  while (text.includes(']' + '='.repeat(level) + ']') || text.endsWith(']' + '='.repeat(level))) level++;
  const eq = '='.repeat(level);
  return `string.sub([${eq}[${text}]${eq}], 2)`;
}

/** GC instrumentation: register functions/tables reachable from getgc(). */
export function instrumentGcObjects(source, tmpDir, diagnostics = []) {
  if (!/\b(?:getgc|filtergc)\s*\(/.test(source)) return source;
  const unchanged = (reason) => {
    diagnostics.push({ kind: 'instrumentation', feature: 'gc', applied: false,
      message: `GC instrumentation skipped: ${reason}; original source preserved, GC coverage is limited` });
    return source;
  };
  const astBin = findLuauAst();
  if (!astBin) return unchanged('AST parser unavailable');

  const input = path.join(tmpDir, 'gc-source.luau');
  fs.writeFileSync(input, source, 'latin1');
  const parsed = spawnSync(astBin, [input], {
    windowsHide: true, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 15_000,
  });
  if (parsed.error || parsed.status !== 0 || !parsed.stdout) return unchanged('input did not parse');

  let root;
  try { root = JSON.parse(parsed.stdout).root; } catch { return unchanged('invalid AST response'); }

  const lineStarts = [0];
  for (let i = 0; i < source.length; i++) if (source[i] === '\n') lineStarts.push(i + 1);
  const location = (node) => {
    const match = /^(\d+),(\d+) - (\d+),(\d+)$/.exec(String(node && node.location || ''));
    if (!match) return null;
    const [, l1, c1, l2, c2] = match.map(Number);
    if (lineStarts[l1] == null || lineStarts[l2] == null) return null;
    return [lineStarts[l1] + c1, lineStarts[l2] + c2];
  };
  const edits = [];
  const wrapped = new Set();
  const addWrap = (node, name = null) => {
    if (!node || wrapped.has(node) || !['AstExprFunction', 'AstExprTable', 'AstExprCall'].includes(node.type)) return;
    if (node.type === 'AstExprCall') {
      const fn = node.func;
      if (!fn || fn.type !== 'AstExprGlobal' || fn.global !== 'setmetatable') return;
    }
    const span = location(node);
    if (!span || span[1] <= span[0]) return;
    wrapped.add(node);
    edits.push({ at: span[0], text: `__filtergc_register(${name ? JSON.stringify(name) : 'nil'}, `, order: 2 });
    edits.push({ at: span[1], text: ')', order: 0 });
  };
  const expressionName = (node) => {
    if (!node) return null;
    if (node.type === 'AstExprGlobal') return node.global;
    if (node.type === 'AstExprLocal') return node.local && node.local.name;
    return null;
  };
  const walk = (node, skipSelf = false) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    if ((node.type === 'AstStatLocalFunction' || node.type === 'AstStatFunction') && node.func) {
      const span = location(node);
      const name = node.type === 'AstStatLocalFunction' ? node.name.name : expressionName(node.name);
      if (span && name) edits.push({ at: span[1], text: `;__filtergc_register(${JSON.stringify(name)}, ${name});`, order: 1 });
      wrapped.add(node.func);
    } else if ((node.type === 'AstStatLocal' || node.type === 'AstStatAssign') && Array.isArray(node.values)) {
      node.values.forEach((value, index) => {
        const variable = node.type === 'AstStatLocal' ? node.vars[index] : node.vars[index];
        const name = node.type === 'AstStatLocal' ? node.name.name : expressionName(variable);
        addWrap(value, name);
      });
    }
    if (!skipSelf && (node.type === 'AstExprFunction' || node.type === 'AstExprTable')) addWrap(node, null);
    for (const value of Object.values(node)) walk(value);
  };
  walk(root, true);
  if (!edits.length) return source;

  edits.sort((a, b) => a.at - b.at || a.order - b.order);
  const parts = [];
  let cursor = 0;
  for (const edit of edits) {
    parts.push(source.slice(cursor, edit.at), edit.text);
    cursor = edit.at;
  }
  parts.push(source.slice(cursor));
  const output = parts.join('');
  const checkedFile = path.join(tmpDir, 'gc-instrumented.luau');
  fs.writeFileSync(checkedFile, output, 'latin1');
  const checked = spawnSync(astBin, [checkedFile], {
    windowsHide: true, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 15_000,
  });
  if (checked.error || checked.status !== 0) return unchanged('transformed source failed validation');
  return output;
}

function loadLuneReflection() {
  return JSON.parse(fs.readFileSync(path.join(HERE, 'lune-reflection.json'), 'utf8'));
}

function loadApiReflection() {
  return fs.readFileSync(path.join(HERE, 'api-reflection.json'), 'utf8');
}

/** Minimal inline validators (the archive's lib/lph-module-map and
 *  lib/envlog-file-map were absent from our extract; these accept plain
 *  string→string objects and refuse anything else, loudly). */
function validateStringMap(value, label) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`${label} must be an object`);
  const entries = Object.entries(value).slice(0, 64);
  for (const [k, v] of entries) {
    if (typeof v !== 'string') throw new TypeError(`${label}[${k}] must be a string`);
  }
  return entries;
}

export function buildHarness(source, options = {}) {
  const reflection = options.luneReflection || loadLuneReflection();
  const reflectionJson = JSON.stringify(reflection);
  const apiReflectionJson = loadApiReflection();
  const cfg = {
    timeoutMs: options.timeoutMs || 15000,
    maxRecords: options.maxRecords || 20000,
    entropyThreshold: options.entropyThreshold || 6.5,
    previewChars: options.previewChars || 200,
    capturePayloadSource: !!options.capturePayloadSource,
    requireHttpResponses: !!options.requireHttpResponses,
    observeProtectedCalls: options.observeProtectedCalls !== false,
    moggedCompat: !!options.moggedCompat,
    globalNamespace: options.globalNamespace === 'executor' ? 'executor' : 'shared',
    drainDelayed: options.drainDelayed !== false,
    simulationSeconds: Number.isFinite(options.simulationSeconds) && options.simulationSeconds >= 0
      ? options.simulationSeconds : 30,
    maxSchedulerSteps: Number.isSafeInteger(options.maxSchedulerSteps)
      ? Math.max(100, Math.min(200000, options.maxSchedulerSteps)) : 50000,
  };
  if (Number.isSafeInteger(options.placeId) && options.placeId > 0) cfg.placeId = options.placeId;
  if (Number.isSafeInteger(options.baseUnixTime) && options.baseUnixTime > 0) cfg.baseUnixTime = options.baseUnixTime;
  const cfgFields = Object.entries(cfg).map(([k, v]) => `[${JSON.stringify(k)}] = ${JSON.stringify(v)}`);
  const httpBodies = new Map();
  const httpEntries = validateStringMap(options.httpMap, 'httpMap') || [];
  for (const [url, body] of httpEntries) {
    if (!httpBodies.has(body)) httpBodies.set(body, `__HTTP_BODY_${httpBodies.size + 1}`);
  }
  if (httpEntries.length) {
    cfgFields.push(`["httpMap"] = { ${httpEntries.map(([url, body]) =>
      `[${exactLongStringExpression(url)}] = ${httpBodies.get(body)}`).join(', ')} }`);
  }
  const moduleMap = validateStringMap(options.moduleMap, 'moduleMap');
  if (moduleMap) {
    cfgFields.push(`["moduleMap"] = { ${moduleMap.map(([name, body]) =>
      `[${exactLongStringExpression(name)}] = ${exactLongStringExpression(body)}`).join(', ')} }`);
  }
  const fileMap = validateStringMap(options.fileMap, 'fileMap');
  if (fileMap) {
    cfgFields.push(`["fileMap"] = { ${fileMap.map(([name, body]) =>
      `[${exactLongStringExpression(name)}] = ${exactLongStringExpression(body)}`).join(', ')} }`);
  }
  const cfgLua = `{ ${cfgFields.join(', ')} }`;
  const httpPrelude = [...httpBodies.entries()]
    .map(([body, name]) => `local ${name} = ${exactLongStringExpression(body)}\n`)
    .join('');
  return (
    buildRuntime(options.runtimeProfile || 'legacy') +
    '\n' + httpPrelude +
    // Host-bridge binding: expose the native Lua 5.1 setfenv + the stdout
    // flush native under the names the archive runtime expects. On a stock
    // luau binary these globals are nil and the driver records the failure
    // honestly (see runEnvLogger's error path).
    '__envlog_setfenv_binding = __envlog_setfenv and __envlog_setfenv({}, "=envlog-host") or nil\n' +
    'setfenv = __envlog_setfenv_binding or setfenv\n' +
    'local __CONFIG = ' + cfgLua + '\n' +
    'local Types = __MODULES["datatypes.luau"]\n' +
    'local makeTrace = __MODULES["trace.luau"]\n' +
    'local CreatableClasses = __MODULES["classes.luau"]\n' +
    'local ServiceNames = __MODULES["services.luau"]\n' +
    'local ApiClasses = __MODULES["api.luau"]\n' +
    'local makeDumper = __MODULES["dumper.luau"]\n' +
    'local makePath2D = __MODULES["path2d.luau"]\n' +
    'local makeInstances = __MODULES["instances.luau"]\n' +
    'local makeWorld = __MODULES["world.luau"]\n' +
    'local makeAnalysis = __MODULES["analysis.luau"]\n' +
    'local makeModules = __MODULES["modules.luau"]\n' +
    'local makeEnvLogger = __MODULES["envlog.luau"]\n' +
    'local Trace = makeTrace(Types)\n' +
    'Trace.flush = __envlog_flush\n' +
    'Trace.configure(__CONFIG.maxRecords)\n' +
    'local LuneReflection = Trace.jsonDecode(' + longString(reflectionJson) + ') or { classes = {}, enums = {} }\n' +
    'local ApiReflection = Trace.jsonDecode(' + longString(apiReflectionJson) + ')\n' +
    'Types.applyReflection(LuneReflection, ApiReflection.enumAliases)\n' +
    'Types.utf8 = __MODULES["unicode.luau"](__MODULES["unicode-data.luau"])\n' +
    'local Dumper = makeDumper(Types, Trace)\n' +
    'local Path2D = makePath2D(Types)\n' +
    'local Instances = makeInstances(Types, Trace, Dumper, CreatableClasses, ApiClasses, LuneReflection)\n' +
    '__MODULES["reflection.luau"](Types, Instances, ApiClasses, ApiReflection, LuneReflection)\n' +
    'local World = makeWorld(Types, Instances, Trace, Path2D, ServiceNames, LuneReflection, __CONFIG, __MODULES["spatial.luau"])\n' +
    'local Analysis = makeAnalysis()\n' +
    'local EnvLogger = makeEnvLogger(Types, Path2D, Instances, World, Trace, __CONFIG, Analysis, Dumper, makeModules, __MODULES["filesystem.luau"])\n' +
    'local __SOURCE = ' + longString(source) + '\n' +
    'local __DBG_MODULES = __MODULES\n' +
    'Instances.__DBG_MODULES = __MODULES\n' +
    'local __ok, __err = pcall(function() EnvLogger.run(__SOURCE) end)\n' +
    'if not __ok then Trace.error("driver", tostring(__err)) end\n' +
    'Trace.finish()\n' +
    'print("' + MARK_BEGIN + '" .. Trace.jsonEncode({\n' +
    '  totals = { records = #Trace.records, dropped = Trace.dropped },\n' +
    '}) .. "' + MARK_END + '")\n'
  );
}

export function parseStream(stdout) {
  const records = [];
  const captures = new Map();
  const events = new Map();
  const maxEventBytes = 1024 * 1024;
  let eventBytes = 0;
  let sourceBytes = 0;
  let malformed = 0;
  const incomplete = () => ({ kind: 'limit', resource: 'trace-transport',
    message: 'An observed event was incomplete or invalid in the runtime stream; it was omitted' });
  const lines = String(stdout).split('\n');
  for (const line of lines) {
    if (!line.startsWith(REC)) continue;
    const body = line.slice(REC.length);
    if (body.startsWith('ENVLLOG-BEGIN')) continue;
    if (body.startsWith('ENVLLOG-END')) continue;
    try {
      const record = JSON.parse(body);
      if (!record || typeof record !== 'object' || Array.isArray(record) || typeof record.kind !== 'string') continue;
      if (record.kind === 'trace-capture') {
        const position = records.length;
        records.push(incomplete());
        if (events.has(record.id)) { events.get(record.id).invalid = true; continue; }
        if (!Number.isSafeInteger(record.id) || record.id < 1 || !Number.isSafeInteger(record.bytes)
            || record.bytes <= 65536 || record.bytes > maxEventBytes
            || record.chunks !== Math.ceil(record.bytes / 8192) || eventBytes + record.bytes > 2 * maxEventBytes) continue;
        eventBytes += record.bytes;
        events.set(record.id, { position, bytes: record.bytes, chunks: record.chunks, parts: new Map(), invalid: false });
        continue;
      }
      if (record.kind === 'trace-fragment') {
        const event = events.get(record.id);
        if (!event || event.invalid) continue;
        const size = record.index === event.chunks ? event.bytes - (event.chunks - 1) * 8192 : 8192;
        if (!Number.isSafeInteger(record.index) || record.index < 1 || record.index > event.chunks
            || typeof record.hex !== 'string' || record.hex.length !== size * 2 || !/^[a-f0-9]+$/.test(record.hex)
            || (event.parts.has(record.index) && event.parts.get(record.index) !== record.hex)) {
          event.invalid = true;
        } else event.parts.set(record.index, record.hex);
        continue;
      }
      if (record.kind === 'payload-source') {
        const capture = captures.get(record.id);
        if (capture && Number.isInteger(record.index) && record.index > 0
            && record.index <= capture.metadata.chunks) {
          const size = record.index === capture.metadata.chunks
            ? capture.metadata.bytes - (capture.metadata.chunks - 1) * 8192 : 8192;
          if (typeof record.hex !== 'string' || record.hex.length !== size * 2 || !/^(?:[a-f0-9]{2})*$/.test(record.hex)
              || (capture.parts.has(record.index) && capture.parts.get(record.index) !== record.hex)) capture.invalid = true;
          else capture.parts.set(record.index, record.hex);
        } else if (capture) capture.invalid = true;
        continue;
      }
      if (record.kind === 'payload' && record.sourceCapture && typeof record.sourceCapture === 'object') {
        const metadata = record.sourceCapture;
        metadata.complete = false;
        metadata.capturedBytes = 0;
        if (captures.has(metadata.id)) {
          captures.get(metadata.id).invalid = true;
        } else if (Number.isSafeInteger(metadata.id) && metadata.id > 0
            && Number.isSafeInteger(metadata.bytes) && metadata.bytes >= 0 && metadata.bytes <= 4 * 1024 * 1024
            && metadata.chunks === Math.ceil(metadata.bytes / 8192) && sourceBytes + metadata.bytes <= 8 * 1024 * 1024) {
          sourceBytes += metadata.bytes;
          captures.set(metadata.id, { record, metadata, parts: new Map() });
        }
      }
      records.push(record);
    } catch {
      malformed++;
    }
  }
  for (const event of events.values()) {
    if (event.invalid || event.parts.size !== event.chunks) continue;
    const hex = Array.from({ length: event.chunks }, (_, index) => event.parts.get(index + 1)).join('');
    try {
      const bytes = Buffer.from(hex, 'hex');
      const text = bytes.toString('utf8');
      if (!Buffer.from(text, 'utf8').equals(bytes)) continue;
      const record = JSON.parse(text);
      if (record && typeof record === 'object' && !Array.isArray(record) && typeof record.kind === 'string'
          && !['trace-capture', 'trace-fragment', 'payload', 'payload-source'].includes(record.kind)) records[event.position] = record;
    } catch { /* leave the placeholder */ }
  }
  for (const { record, metadata, parts, invalid } of captures.values()) {
    metadata.complete = false;
    metadata.capturedBytes = [...parts.values()].reduce((sum, hex) => sum + hex.length / 2, 0);
    if (invalid || parts.size !== metadata.chunks || metadata.capturedBytes !== metadata.bytes) continue;
    const ordered = Array.from({ length: metadata.chunks }, (_, index) => parts.get(index + 1));
    record.source = Buffer.from(ordered.join(''), 'hex').toString('latin1');
    metadata.complete = true;
  }
  if (malformed) records.push({ ...incomplete(), malformedFrames: malformed });
  const incompleteSources = records.filter((record) => record.kind === 'payload' && record.sourceCapture && !record.sourceCapture.complete).length;
  if (incompleteSources) records.push({ kind: 'limit', resource: 'payload-transport', incompleteSources,
    message: 'Nested source capture was incomplete or invalid; its bytes were not reconstructed' });
  return records;
}

export function summarize(records) {
  const counts = new Map();
  for (const rec of records) {
    counts.set(rec.kind, (counts.get(rec.kind) || 0) + 1);
  }
  return [...counts.entries()]
    .map(([kind, count]) => ({ kind, count }))
    .sort((a, b) => b.count - a.count);
}

export { renderTape };

async function runLuau(luauPath, harnessPath, timeoutMs) {
  const res = await spawnHardened(luauPath, [harnessPath], {
    timeoutMs,
    maxBuffer: MAX_OUTPUT_BYTES,
    label: 'envlog-runtime',
  });
  return {
    code: res.code,
    stdout: res.stdout,
    stderr: res.stderr,
    error: '',
    timedOut: res.killed,
    outputLimited: false,
  };
}

/**
 * @param {string} source guest Luau source
 * @param {object} options see buildHarness + profile/timeout knobs
 * @returns {Promise<object>} the archive logger's result contract
 */
export async function runEnvLogger(source, options = {}) {
  const started = Date.now();
  const timeoutMs = options.timeoutMs || 15000;
  const profile = options.runtimeProfile === 'premium' ? 'premium' : 'legacy';
  const reflection = options.luneReflection || loadLuneReflection();

  // options.binaryPath pins the binary (ops override + honest-refusal tests):
  // it must pass the same capability probe as an auto-discovered one.
  const found = options.binaryPath
    ? (fs.existsSync(options.binaryPath) && probeBinary(options.binaryPath)
      ? { path: options.binaryPath, kind: 'envlog' } : null)
    : findLuauEnvlog();
  if (!found) {
    return {
      ok: false,
      status: 'unavailable',
      partial: false,
      error: `no envlog-capable Luau binary${options.binaryPath ? ` (${options.binaryPath} failed the capability probe)` : ''}: bin/luau-envlog missing or lacks the host bridge (build it with: node scripts/build-native.mjs; the runtime needs setfenv, stock bin/luau has only loadstring)`,
      elapsedMs: Date.now() - started,
      records: [],
      summary: [],
      runtimeProfile: profile,
      engine: 'Environment Logger',
      route: 'envlog',
    };
  }
  if (profile === 'premium') {
    return {
      ok: false,
      status: 'unavailable',
      partial: false,
      error: 'premium envlog profile needs its host binary rebuild from the archive '
        + '`artifacts/lph-v152-host-engine-iLB09l/Repl.cpp` snapshot (absent from our extract); legacy profile is available',
      elapsedMs: Date.now() - started,
      records: [],
      summary: [],
      runtimeProfile: profile,
      engine: 'Environment Logger',
      route: 'envlog',
    };
  }

  const tempRoot = path.join(os.tmpdir(), 'bypassx-envlog');
  fs.mkdirSync(tempRoot, { recursive: true });
  const tmpDir = fs.mkdtempSync(path.join(tempRoot, 'run_'));
  const harnessPath = path.join(tmpDir, 'harness.luau');
  const diagnostics = [];
  try {
    const runSource = instrumentGcObjects(source, tmpDir, diagnostics);
    const runOptions = { ...options, luneReflection: reflection, moggedCompat: false, runtimeProfile: profile };
    fs.writeFileSync(harnessPath, buildHarness(runSource, runOptions), 'latin1');
    const res = await runLuau(found.path, harnessPath, timeoutMs);
    const records = [...diagnostics, ...parseStream(res.stdout)];
    if (!res.timedOut && (res.code !== 0 || !res.stdout.includes(MARK_END))) {
      records.push({ kind: 'error', where: 'driver',
        message: (res.error || res.stderr || '').trim().slice(0, 2000) || `Luau exited without a completed trace (exit ${res.code})` });
    }
    const summary = summarize(records);
    const dump = renderTape(records);
    const errors = records.filter((r) => r.kind === 'error');
    const fatal = errors.find((r) => r.where === 'compile' || r.where === 'driver');
    const limits = records.filter((r) => r.kind === 'limit');
    const protectedCalls = records.filter((r) => r.kind === 'protected-summary');
    const statistics = records.find((r) => r.kind === 'statistics')?.operations || null;
    const scheduler = records.find((r) => r.kind === 'scheduler') || null;
    const activity = records.filter((r) => !['replay', 'note', 'protected-summary', 'execution',
      'statistics', 'scheduler', 'task', 'filesystem', 'callback', 'callback-run', 'callback-end', 'module-state', 'limit', 'error', 'instrumentation'].includes(r.kind));
    const returned = records.find((r) => r.kind === 'execution');
    const coverage = { observedEvents: activity.length, noActivity: activity.length === 0,
      globalNamespace: options.globalNamespace === 'executor' ? 'executor' : 'shared',
      returnedTypes: returned?.returnedTypes || [], returnedFunctionsInvoked: false,
      payloadCoverageEstablished: false,
      protectedCallObservation: options.observeProtectedCalls === false ? 'native (disabled)' : 'wrapped',
      observerMayAffectStackProbes: options.observeProtectedCalls !== false,
      message: activity.length === 0
        ? 'No observable API activity; declared/returned functions and unvisited paths were not executed automatically'
        : 'Observed execution only; unvisited paths and anti-tamper outcomes are not established' };

    if (fatal) {
      return {
        ok: false,
        status: fatal.where === 'compile' ? 'compile error' : 'driver error',
        partial: true,
        timedOut: res.timedOut,
        error: fatal.message,
        elapsedMs: Date.now() - started,
        records,
        summary,
        dump,
        traceFormat: 'ordered-v1',
        statistics,
        protectedCalls,
        scheduler,
        coverage,
        runtimeProfile: profile,
        engine: 'Environment Logger',
        route: 'envlog',
      };
    }
    return {
      ok: true,
      timedOut: res.timedOut,
      partial: res.timedOut || limits.length > 0 || errors.length > 0 || diagnostics.length > 0,
      status: res.timedOut ? 'partial / timeout'
        : limits.length ? 'partial / simulation limit'
        : errors.length ? 'runtime error'
        : diagnostics.length ? 'partial / instrumentation unavailable' : 'finished',
      simulationLimits: limits,
      protectedCalls,
      coverage,
      elapsedMs: Date.now() - started,
      records,
      summary,
      dump,
      traceFormat: 'ordered-v1',
      statistics,
      scheduler,
      robloxReflectionVersion: reflection.version,
      runtimeProfile: profile,
      engine: 'Environment Logger',
      route: 'envlog',
      fetchedLinks: Object.keys(options.httpMap || {}).length,
      stderr: res.stderr,
    };
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* tmp only */ }
  }
}
