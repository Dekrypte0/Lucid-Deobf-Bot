/**
 * envlog suite (rebuilt v2.39.0) — the evidence store (v2.25.0) + the bot
 * self-guard gates (v2.27.0): record/bootAudit/summary, SELFHASH stability,
 * penalize grading, gateStatus observability-first semantics.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as evidence from '../src/antitamper/evidence.js';
import * as selfguard from '../src/antitamper/selfguard.js';

test('evidence record + summary aggregate env events', () => {
  evidence.bootAudit(); // mimic the boot wiring (index.js calls it at startup)
  evidence.record({ type: 'envlog', envWrites: { game: 3 }, envReads: { getgenv: 5 } });
  evidence.record({ type: 'defuse', vectors: [{ id: 'lph-crash', count: 2 }], bytesSaved: 1234, file: 'x.lua' });
  const s = evidence.summary();
  assert.equal(s.booted, true, 'summary marks boot state');
  assert.ok(s.envWrites.some((x) => x.name === 'game' && x.count >= 3));
  assert.ok(s.envReads.some((x) => x.name === 'getgenv' && x.count >= 5));
  assert.ok(s.last.some((e) => e.type === 'defuse'));
});

test('self-guard: boot is idempotent, gateStatus answers, penalize grades', () => {
  const a = selfguard.bootAudit();
  const b = selfguard.bootAudit();
  assert.ok(a && b, 'bootAudit never returns nothing');
  const st1 = selfguard.gateStatus();
  assert.ok(st1.started, 'self-guard started');
  assert.ok(['audited', 'open'].includes(st1.gate));
  const before = st1.score;
  selfguard.penalize('uncaught-exception', 2);
  selfguard.penalize('unhandled-rejection', 1);
  const st2 = selfguard.gateStatus();
  assert.equal(st2.score, before + 3, 'weights accumulate');
  assert.ok(st2.scoreLimitHits >= 0);
});

test('score gate re-arms after crossing the limit without crashing', () => {
  for (let i = 0; i < 12; i++) selfguard.penalize('test-weight', 1);
  const st = selfguard.gateStatus();
  assert.ok(st.scoreLimitHits >= 1, 'limit crossing recorded');
  assert.ok(st.score < 8, 're-armed after each crossing');
});

test('evidence store never throws on hostile input', () => {
  evidence.record(null);
  evidence.record(undefined);
  evidence.record(42);
  evidence.record({});
  assert.ok(evidence.summary().total >= 0);
});
