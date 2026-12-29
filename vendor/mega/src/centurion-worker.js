'use strict';

const { parentPort, workerData } = require('node:worker_threads');
const { parse } = require('./centurion-parse');
const { unpack } = require('./centurion-unpack');

async function main() {
  try {
    const bytes = Buffer.from(workerData.bytes);
    const ast = await parse(workerData.inputPath, workerData.parserTimeoutMs);
    parentPort.postMessage(unpack(ast, bytes, { maxOperations: workerData.maxOperations }));
  } catch (error) {
    parentPort.postMessage({ ok: false, error: String(error.message || error).slice(0, 600), location: error.location || null,
      sourceRecovered: false, protectedPayloadExecuted: false });
  }
}

main();
