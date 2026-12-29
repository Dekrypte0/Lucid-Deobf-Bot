'use strict';

const path = require('node:path');
const { execFile } = require('node:child_process');
const config = require('../config');

const parser = path.join(config.root, 'vendor/luau', process.platform === 'win32' ? 'luau-ast.exe' : 'luau-ast');

function parse(file, timeoutMs = 20_000) {
  return new Promise((resolve, reject) => {
    execFile(parser, [file], { encoding: 'buffer', timeout: timeoutMs, maxBuffer: 96 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      if (error) { reject(Error(`Luau parser failed: ${String(stderr?.length ? stderr : error.message).slice(0, 400)}`)); return; }
      try {
        // The exporter writes Lua string bytes directly, including invalid UTF-8.
        const ast = JSON.parse(stdout.toString('latin1'));
        if (!ast.root || ast.errors?.length) throw Error('Invalid Luau syntax');
        resolve(ast.root);
      } catch (error) { reject(Error(`Luau parser output is invalid: ${error.message}`)); }
    });
  });
}

module.exports = { parse };
