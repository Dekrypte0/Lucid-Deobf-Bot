import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { runLuraphRust, probeLuraphRust } from '../src/luraph-rust.js';

const candidates = [
  'test/fixtures/luraph-v15.1-cf96f658de290478.lua',
  'test/fixtures/luraph-v15.1-6a35e90516a17661.lua',
];
const probe = probeLuraphRust();
assert.equal(probe.available, true, `native Luraph Rust VM unavailable: ${probe.reason}`);
for (const file of candidates) {
  if (!fs.existsSync(file)) continue;
  const input = fs.readFileSync(file, 'utf8');
  const started = Date.now();
  const result = await runLuraphRust(input, { timeoutMs: 90_000, version: 'v15.1', verbose: true });
  assert.ok(result, `${file}: native Rust VM produced no valid output`);
  console.log(JSON.stringify({
    sample: path.basename(file),
    elapsedMs: Date.now() - started,
    outputBytes: result.code.length,
    complete: result.complete,
    functions: result.functions,
    unlifted: result.unlifted,
    unliftedDetails: result.unliftedDetails,
    how: result.how,
  }));
  assert.equal(result.verification.status, 'verified', `${file}: invalid emitted source`);
  if (!result.complete) {
    if (process.env.LURAPH_DIAGNOSTIC_OUTPUT) {
      fs.writeFileSync(process.env.LURAPH_DIAGNOSTIC_OUTPUT, result.code, { mode: 0o600 });
      console.error(`PARTIAL_LIFT_SAVED ${process.env.LURAPH_DIAGNOSTIC_OUTPUT}`);
    }
    console.error(`INCOMPLETE_NATIVE_VM_RESULT ${JSON.stringify({ file, ...result, code: undefined })}`);
    assert.fail(`${file}: wanted a complete CFG/SSA source lift, got ${result.how}`);
  }
  assert.ok(result.code.length < input.length * 0.5,
    `${file}: candidate output is not materially devirtualized (${result.code.length}/${input.length})`);
}
