'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parentPort, workerData } = require('node:worker_threads');
const engine = require('./fulcrum-static');
(workerData.task === 'format' ? engine.format : engine.run)(fs.readFileSync(path.join(workerData.directory, 'input.luau')), workerData)
  .then(result => parentPort.postMessage(result))
  .catch(error => { throw error; });
