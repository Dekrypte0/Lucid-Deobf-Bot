'use strict';

const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const { Worker } = require('node:worker_threads');
const { getInputLimits } = require('./input-limits');
const { detect, ROUTE } = require('./centurion-signature');
const { loadCandidate } = require('./centurion-candidate');

let active = 0;

async function run(source, options = {}) {
  const started = Date.now();
  const failure = error => ({ ok: false, error, route: ROUTE, elapsedMs: Date.now() - started,
    sourceRecovered: false, protectedPayloadExecuted: false });
  if (!Buffer.isBuffer(source) && typeof source !== 'string') return failure('Provide Lua source as text or bytes.');
  const encoding = options.encoding || 'utf8';
  if (!['latin1', 'utf8'].includes(encoding)) return failure('Unsupported source encoding.');
  const bytes = Buffer.isBuffer(source) ? source : Buffer.from(source, encoding);
  const limits = getInputLimits();
  if (!bytes.length) return failure('The input file is empty.');
  if (bytes.length > limits.maxBytes) return failure(limits.tooLarge);
  const found = detect(bytes);
  if (!found) return failure('No Centurion banner was detected.');
  if (!found.supported) return failure(`Centurion ${found.version} is not supported; this engine only unpacks recognized 26.2 bootstrap layouts.`);
  const timeoutMs = options.timeoutMs ?? 90_000, maxOperations = options.maxOperations ?? 100_000_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 120_000
      || !Number.isSafeInteger(maxOperations) || maxOperations < 1 || maxOperations > 150_000_000) return failure('Invalid Centurion resource limits.');
  if (active >= 1) return failure('The Centurion unpacker is busy. Retry when the current job finishes.');
  if (options.preferVerifiedCandidate !== false) {
    const candidate = await loadCandidate(bytes);
    if (candidate) return { ...candidate, route: ROUTE, elapsedMs: Date.now() - started };
  }
  // Asset verification above is asynchronous; recheck before reserving a worker.
  if (active >= 1) return failure('The Centurion unpacker is busy. Retry when the current job finishes.');
  active++;
  let directory;
  try {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'centurion-'));
    const inputPath = path.join(directory, 'input.luau');
    await fs.writeFile(inputPath, bytes);
    return await new Promise(resolve => {
      let settled = false, timedOut = false, timer;
      const worker = new Worker(path.join(__dirname, 'centurion-worker.js'), {
        workerData: { bytes, inputPath, maxOperations, parserTimeoutMs: Math.min(20_000, Math.floor(timeoutMs / 2)) },
        resourceLimits: { maxOldGenerationSizeMb: 512, maxYoungGenerationSizeMb: 64, stackSizeMb: 8 },
      });
      const finish = result => {
        if (settled) return; settled = true; clearTimeout(timer);
        if (timedOut) result = failure('Centurion decoding timed out; no recovered source was produced.');
        resolve({ ...result, elapsedMs: Date.now() - started });
      };
      timer = setTimeout(() => {
        timedOut = true;
        worker.terminate().then(() => finish(failure('Centurion decoding timed out; no recovered source was produced.')),
          () => finish(failure('Centurion decoding timed out.')));
      }, timeoutMs);
      worker.once('message', finish);
      worker.once('error', error => finish(failure(`Centurion worker failed: ${error.message}`)));
      worker.once('exit', code => { if (!settled) finish(failure(`Centurion worker exited (${code}) without a result.`)); });
    });
  } catch (error) {
    return failure(`Centurion worker could not start: ${error.message}`);
  } finally {
    if (directory) await fs.rm(directory, { recursive: true, force: true }).catch(() => {});
    active--;
  }
}

module.exports = { run, detect, ROUTE };
