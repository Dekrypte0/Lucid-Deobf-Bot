'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { getInputLimits } = require('./input-limits');
const parser = require('./snowveil-static');
const printer = require('./snowveil-beautify');
const { Normalizer, visit } = require('./fulcrum-ast');
const { detect, STATIC_ROUTE: ROUTE } = require('./fulcrum-signature');
const { cleanup } = require('./fulcrum-cleanup');
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function payloadEnvelope(ast, original, evaluator) {
  if (!evaluator || evaluator.environmentWrites || evaluator.disabled.has('loadstring') || evaluator.disabled.has('assert')) return null;
  const { unwrap, key } = require('./snowveil-initializer');
  let body = ast.body, binding, compilation;
  if (body.length === 2 && body[0].type === 'AstStatLocal' && body[0].vars.length === 1 && body[0].values.length === 1) {
    binding = key(body[0].vars[0]); compilation = unwrap(body[0].values[0]); body = body.slice(1);
  }
  if (body.length !== 1) return null;
  const st = body[0], returning = st.type === 'AstStatReturn';
  let invocation = returning && st.list.length === 1 ? unwrap(st.list[0]) : st.type === 'AstStatExpr' ? unwrap(st.expr) : null;
  if (invocation?.type !== 'AstExprCall' || invocation.self) return null;
  if (binding) { if (unwrap(invocation.func)?.type !== 'AstExprLocal' || key(unwrap(invocation.func)) !== binding) return null; }
  else compilation = unwrap(invocation.func);
  if (compilation?.type === 'AstExprCall' && unwrap(compilation.func)?.type === 'AstExprGlobal'
    && unwrap(compilation.func).global === 'assert' && compilation.args.length === 1) compilation = unwrap(compilation.args[0]);
  if (compilation?.type !== 'AstExprCall' || compilation.self || unwrap(compilation.func)?.type !== 'AstExprGlobal'
    || unwrap(compilation.func).global !== 'loadstring' || compilation.args.length !== 1) return null;
  const source = unwrap(compilation.args[0]);
  if (source?.type !== 'AstExprConstantString' || source.value.includes('\ufffd')) return null;
  let localArgument = false; invocation.args.forEach(arg => visit(arg, n => { if (n.type === 'AstExprLocal') localArgument = true; }));
  if (localArgument) return null;
  const args = invocation.args.length ? printer.print({ type: 'AstStatBlock', body: [{ type: 'AstStatReturn', list: invocation.args }] }, original, { pretty: true }).replace(/^return /, '').trim() : '';
  return { sha256: sha256(Buffer.from(source.value, 'latin1')), args, returning };
}

async function run(source, options = {}) {
  const started = Date.now(); let directory;
  const base = { route: ROUTE, detected: 'Fulcrum', partial: true, sourceRecovered: false,
    protectedPayloadExecuted: false, inputCodeExecuted: false, artifactKind: 'structured-candidate', outputExtension: '.lua' };
  try {
    if (!Buffer.isBuffer(source) && typeof source !== 'string') throw Error('Provide Lua source as text or bytes');
    if (options.encoding && !['utf8', 'latin1'].includes(options.encoding)) throw Error('Unsupported source encoding');
    const bytes = Buffer.isBuffer(source) ? source : Buffer.from(source, options.encoding || 'utf8');
    if (!Buffer.from(bytes.toString('utf8'), 'utf8').equals(bytes)) throw Error('Fulcrum input must be valid UTF-8');
    const limits = getInputLimits();
    if (!bytes.length || bytes.length > limits.maxBytes) throw Error(bytes.length ? limits.tooLarge : 'Empty Fulcrum input');
    if (options.task !== 'payload' && !detect(bytes)) throw Error('No Fulcrum banner was detected');
    const root = process.env.OPENCODE_TMP || path.join(os.tmpdir(), 'opencode'); fs.mkdirSync(root, { recursive: true });
    directory = options.directory || fs.mkdtempSync(path.join(root, 'fulcrum_'));
    const input = path.join(directory, 'input.luau'), outputFile = path.join(directory, 'output.luau');
    fs.writeFileSync(input, bytes);
    const ast = await parser.parse(input, 30000);
    let evaluator;
    if (['decode', 'payload'].includes(options.task)) {
      evaluator = new (require('./fulcrum-evaluate').DecoderEvaluator)(ast, bytes.toString('utf8'), directory, options);
      await evaluator.decodeLiterals(ast);
    }
    let inputFunctions = 0;
    visit(ast, n => { if (n.type === 'AstExprFunction') inputFunctions++; });
    let normalizer, normalized;
    for (let round = 0; ; round++) {
      normalizer = new Normalizer({ ...options, evaluator });
      normalized = normalizer.normalize(evaluator ? structuredClone(ast) : ast);
      if (!evaluator || round >= 8 || !await evaluator.flush()) break;
    }
    const cleaned = cleanup(normalized);
    const formatting = { engine: 'fulcrum-ast-beautify-v2', indent: 4, width: 120,
      precedenceAware: true, printableStrings: true, ...cleaned.stats };
    const output = (evaluator ? '-- Fulcrum dynamically decoded candidate; unresolved code retained; equivalence unverified.\n'
      : '-- PARTIAL Fulcrum structured candidate; whole-program equivalence is unverified.\n')
      + printer.print(cleaned.ast, bytes.toString('utf8'), { indent: 4, width: 120, pretty: true });
    if (Buffer.byteLength(output) > 16 * 1024 * 1024) throw Error('Fulcrum output exceeds 16 MB');
    fs.writeFileSync(outputFile, output); await parser.parse(outputFile, 30000);
    let functions = 0, residualDispatchers = 0;
    visit(cleaned.ast, n => {
      if (n.type === 'AstExprFunction') functions++;
      if (['AstStatWhile', 'AstStatRepeat'].includes(n.type)) {
        const first = n.body.body[0], second = n.body.body[1];
        if (normalizer.sites.get(n.location)?.status === 'retained' || first?.type === 'AstStatLocal' && second?.type === 'AstStatLocal'
          && ['FloorDiv', 'Mod'].includes(second.values?.[0]?.op)) residualDispatchers++;
      }
    });
    const sites = [...normalizer.sites.values()];
    const stats = { ...normalizer.stats, ...(evaluator ? { dynamic: evaluator.stats } : {}), inputFunctions, functions, dispatcherSites: sites.length,
      transformedSites: sites.filter(site => site.status !== 'retained').length, residualDispatchers,
      inputBytes: bytes.length, outputBytes: Buffer.byteLength(output) };
    const report = { format: evaluator ? 'fulcrum-dynamic-decoding-v1' : 'fulcrum-static-recovery-v1', quality: { ...base,
      ...(evaluator ? { decoderCodeExecuted: evaluator.stats.executedDecoders > 0, nativeEvaluationExecuted: evaluator.stats.executedCalls > 0 } : {}), syntaxValidated: true, equivalenceVerified: false,
      limitation: 'Recognized arithmetic control flow is simplified statically. Unknown calls and unresolved loops are retained; original names and whole-program behavior are not certified.' },
      input: { bytes: bytes.length, sha256: sha256(bytes) }, output: { bytes: Buffer.byteLength(output), sha256: sha256(Buffer.from(output)) },
      stats, formatting, dispatcherSites: sites, unresolved: sites.filter(site => site.status === 'retained'), diagnostics: [...normalizer.diagnostics, ...(evaluator?.diagnostics || [])] };
    if (evaluator) {
      report.payloadEnvelope = payloadEnvelope(cleaned.ast, bytes.toString('utf8'), evaluator);
      report.decoderExecution = { engine: 'Luau', memoryMiB: 256, batchTimeoutMs: 5000, maxOutputBytes: 4 * 1048576,
        standardLibraries: 'Stock Luau libraries; explicit library or environment writes disable the affected evaluation',
        successfulEvaluations: evaluator.stats.executedCalls, successfulLocalDecoderCalls: evaluator.stats.executedDecoders };
    }
    return { ...base, ok: true, error: null, output, stats, report, elapsedMs: Date.now() - started };
  } catch (error) {
    return { ...base, ok: false, output: '', error: error.message, elapsedMs: Date.now() - started };
  } finally { if (directory && !options.directory) fs.rmSync(directory, { recursive: true, force: true }); }
}
async function format(bytes, options) {
  try {
    const input = path.join(options.directory, 'input.luau'), outputFile = path.join(options.directory, 'output.luau');
    const ast = await parser.parse(input, 10000);
    const output = printer.print(ast, bytes.toString('utf8'), { pretty: true, indent: 4, width: 120 });
    if (Buffer.byteLength(output) > 16 * 1024 * 1024) throw Error('Fulcrum trace exceeds 16 MB');
    fs.writeFileSync(outputFile, output); await parser.parse(outputFile, 10000);
    return { ok: true, output, formatting: { engine: 'fulcrum-trace-beautify-v1', indent: 4, syntaxValidated: true } };
  } catch (error) { return { ok: false, output: '', error: error.message }; }
}
module.exports = { detect, run, format, ROUTE };
