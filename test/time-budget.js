/**
 * Time-budget regression tests — the "deobfuscation time budget exceeded" crash.
 *
 * Previously a stage() call after the outer deadline THREW, so the Discord
 * reply collapsed to "Deobfuscation stopped — Request could not be completed"
 * whenever a run's lanes summed past ENGINE_TIMEOUT_S. The pipeline must never
 * throw for a spent budget: it skips lanes that no longer fit, keeps every
 * per-lane timeout clamped to what remains, and still delivers the best
 * recovery (or the honest static peel) with a budget note attached.
 *
 * Run: node test/time-budget.js
 */
import assert from 'node:assert';
import { CONFIG } from '../src/config.js';
import { deobfuscate } from '../src/pipeline.js';

let pass = 0;
let fail = 0;
async function okAsync(name, fn) {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
    pass += 1;
  } catch (e) {
    console.error(`  ✗ ${name}\n    ${e?.stack || e}`);
    fail += 1;
  }
}

// A banner-tagged Luraph v15.1 sample that routes into the Luraph lanes.
const LURAPH_SAMPLE = Buffer.from(`-- Luraph Obfuscator v15.1
local payload = "SGVsbG8gV29ybGQhIFRoaXMgaXMgYSBkZWNvZGVkIHBheWxvYWQu"
local function main()
  print("Luraph v15 protected payload executing")
  return "budget_regression_marker"
end
return main()
`, 'utf8');

const WYN_SAMPLE = Buffer.from(`--[[
  wYnFuscate 2026Q3
  enhanced-vm-compress requires load/loadstring
]]
local function main()
  local flag = "wynfuscate_regression_marker"
  return flag
end
return main()
`, 'utf8');

const ORIGINAL_TIMEOUT = CONFIG.engineTimeoutMs;

async function runWithBudget(ms, buffer, filename) {
  CONFIG.engineTimeoutMs = ms;
  try {
    const stages = [];
    const result = await deobfuscate({
      buffer,
      filename,
      onStage: (name, detail) => stages.push({ name, detail }),
    });
    return { result, stages };
  } finally {
    CONFIG.engineTimeoutMs = ORIGINAL_TIMEOUT;
  }
}

console.log('time-budget: expired budget must not throw');

await okAsync('expired budget still returns ok:true with honest static peel + note', async () => {
  const { result } = await runWithBudget(0, LURAPH_SAMPLE, 'luraph-budget-test.lua');
  assert.strictEqual(result.ok, true, 'deobfuscate must not reject on an expired budget');
  assert.ok(typeof result.code === 'string' && result.code.length > 0, 'must deliver non-empty output');
  assert.ok(
    /Time budget \(\d+s\) reached/.test(result.partialNote || ''),
    `expected a budget note on the result, got: ${result.partialNote}`,
  );
});

await okAsync('no lane runs after an expired budget (all lanes skipped)', async () => {
  const { result } = await runWithBudget(0, LURAPH_SAMPLE, 'luraph-budget-test.lua');
  const names = (result.stages || []).map((s) => s.name);
  assert.ok(names.some((n) => /miss/.test(n) && /skipped|budget/i.test(JSON.stringify(result.stages))), 'expected skipped lanes in the stage trace');
  assert.ok(!names.includes('luraph15:ext-hit'), 'must not report a lane hit after the budget is spent');
});

await okAsync('tiny positive budget clamps lanes and returns within a small margin', async () => {
  const t0 = Date.now();
  const { result } = await runWithBudget(1_200, WYN_SAMPLE, 'wyn-budget-test.lua');
  const elapsed = Date.now() - t0;
  assert.strictEqual(result.ok, true, 'deobfuscate must not reject for a tiny budget');
  assert.ok(result.code.trim().length > 0, 'must deliver non-empty output');
  // Only local fast-failing probes may run; no long lane may consume wall clock.
  assert.ok(elapsed < 15_000, `tiny budget took too long: ${elapsed}ms`);
});

await okAsync('budget is restored after the test', async () => {
  assert.strictEqual(CONFIG.engineTimeoutMs, ORIGINAL_TIMEOUT);
});

console.log(`\ntime-budget: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
