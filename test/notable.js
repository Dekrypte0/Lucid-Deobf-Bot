/**
 * notable suite (v2.25.0, rebuilt v2.39.0) — the notable-string classifier.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { scanNotable, kindLabel } from '../src/notable.js';

test('webhook URLs are flagged', () => {
  const out = scanNotable(['see https://discord.com/api/webhooks/123456789012345678/AbCdEfGhIjKlMnOpQrStUvWxYz1234567890 end']);
  assert.ok(out.some((x) => x.kind === 'webhook'));
});

test('bot/credential token shapes are flagged', () => {
  const fake = ['MTIzNDU2Nzg5', 'MDEyMzQ1Njc4'].join('') + '.XXXXXX.' + 'Y' + 'y'.repeat(26);
  const out = scanNotable([`token = "${fake}"`]);
  assert.ok(out.some((x) => x.kind === 'token'));
});

test('IP-logger hosts are flagged before generic URL', () => {
  const out = scanNotable(['check http://iplogger.org/2abc def']);
  const kinds = out.map((x) => x.kind);
  assert.ok(kinds.includes('iplogger'));
  assert.ok(!kinds.includes('loader'));
});

test('remote loader URLs flagged as loader, deduped vs url', () => {
  const out = scanNotable(['loadstring(game:HttpGet("https://raw.githubusercontent.com/x/y/main/a.lua"))()']);
  const kinds = out.map((x) => x.kind);
  assert.ok(kinds.includes('loader'));
  assert.ok(!kinds.includes('url'), 'loader wins over plain url for the same string');
});

test('session material + executor refs flagged', () => {
  const out = scanNotable([
    'game:GetService("Players").LocalPlayer',
    '.ROBLOSECURITY = "AAAAAAAAAAABBEEEEEEEECCCCCCCCDDDdddddddd=="',
    'identifyexecutor() == "Synapse"',
  ]);
  const kinds = out.map((x) => x.kind);
  assert.ok(kinds.includes('cookie'));
  assert.ok(kinds.includes('exec'));
});

test('plain strings produce nothing; output capped + deduped', () => {
  const flat = scanNotable(['just a string', 'nothing to see', 'hello world']);
  assert.deepEqual(flat, []);
  const many = Array.from({ length: 300 }, (_, i) => `https://raw.githubusercontent.com/x/y/main/file${i}.lua`);
  const out = scanNotable(many);
  assert.ok(out.length <= 96, 'total cap respected');
  assert.ok(new Set(out.map((x) => x.s)).size === out.length, 'no duplicates');
});

test('kindLabel maps kinds to human labels', () => {
  assert.equal(kindLabel('webhook'), 'Discord webhook');
  assert.equal(kindLabel('token'), 'credential/token');
  assert.equal(kindLabel('made-up'), 'made-up');
});
