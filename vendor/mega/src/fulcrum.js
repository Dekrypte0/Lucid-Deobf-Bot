'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { getInputLimits } = require('./input-limits');
const { detect, ROUTE, STATIC_ROUTE } = require('./fulcrum-signature');
let active = 0;

async function runTask(source, options = {}, task = 'static') {
  const started = Date.now(); let directory, worker, admitted = false;
  const failure = error => ({ ok: false, output: '', error, route: STATIC_ROUTE, detected: 'Fulcrum',
    elapsedMs: Date.now() - started, partial: true, sourceRecovered: false,
    protectedPayloadExecuted: false, inputCodeExecuted: false });
  try {
    options.signal?.throwIfAborted();
    if (!Buffer.isBuffer(source) && typeof source !== 'string') return failure('Provide Lua source as text or bytes');
    if (options.encoding && !['utf8', 'latin1'].includes(options.encoding)) return failure('Unsupported source encoding');
    const bytes = Buffer.isBuffer(source) ? source : Buffer.from(source, options.encoding || 'utf8');
    const limits = getInputLimits();
    if (!bytes.length || bytes.length > limits.maxBytes) return failure(bytes.length ? limits.tooLarge : 'Empty Fulcrum input');
    if (!Buffer.from(bytes.toString('utf8'), 'utf8').equals(bytes)) return failure('Fulcrum input must be valid UTF-8');
    if (task === 'static' && !detect(bytes)) return failure('No Fulcrum banner was detected');
    if (active >= 2) return failure('Fulcrum workers are busy; try again after the current requests finish');
    admitted = true; active++;
    const root = process.env.OPENCODE_TMP || path.join(os.tmpdir(), 'opencode');
    await fs.mkdir(root, { recursive: true }); directory = await fs.mkdtemp(path.join(root, 'fulcrum_'));
    await fs.writeFile(path.join(directory, 'input.luau'), bytes);
    const timeoutMs = Math.min(Math.max(Number(options.timeoutMs) || 60000, 100), 120000);
    worker = new Worker(path.join(__dirname, 'fulcrum-worker.js'), {
      workerData: { directory, task, maxOperations: Math.min(Math.max(Number(options.maxOperations) || 2_000_000, 1), 4_000_000) },
      resourceLimits: { maxOldGenerationSizeMb: 512, maxYoungGenerationSizeMb: 64, stackSizeMb: 16 }, stdout: true,
    });
    worker.stdout.resume();
    const result = await new Promise(resolve => {
      const timer = setTimeout(() => finish(failure('Fulcrum analysis timed out')), timeoutMs);
      const onAbort = () => finish(failure('Fulcrum analysis cancelled'));
      const finish = result => { clearTimeout(timer); options.signal?.removeEventListener('abort', onAbort); resolve(result); };
      options.signal?.addEventListener('abort', onAbort, { once: true });
      if (options.signal?.aborted) onAbort();
      worker.once('message', finish);
      worker.once('error', error => finish(failure(error.message)));
      worker.once('exit', code => finish(failure(`Fulcrum worker exited without a result (${code})`)));
    });
    options.signal?.throwIfAborted();
    return { ...result, elapsedMs: Date.now() - started };
  } catch (error) { if (options.signal?.aborted) throw error; return failure(error.message); }
  finally {
    if (worker) await worker.terminate();
    if (directory) await fs.rm(directory, { recursive: true, force: true }).catch(() => {});
    if (admitted) active--;
  }
}
const runStatic = (source, options = {}) => runTask(source, options, 'static');
const decode = (source, options = {}) => runTask(source, options, 'decode');
const decodePayload = (source, options = {}) => runTask(source, options, 'payload');
const formatTrace = (source, options = {}) => runTask(source, options, 'format');
function run(source, options = {}) {
  if (!options.encoding && options.inputEncoding) options = { ...options, encoding: options.inputEncoding };
  if (options.mode === 'static') return runStatic(source, options);
  if (['runtime', 'envlog'].includes(options.mode)) return require('./fulcrum-runtime').run(source, options);
  if (options.mode && options.mode !== 'deob') return Promise.resolve({ ok: false, output: '', error: 'Unknown Fulcrum mode', route: ROUTE });
  return require('./fulcrum-deob').run(source, options);
}
module.exports = { detect, run, runStatic, decode, decodePayload, formatTrace, ROUTE, STATIC_ROUTE };
