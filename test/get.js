/**
 * get suite (v2.32.0, rebuilt v2.39.0) — .get wrapper extraction, sniffing,
 * executor-UA fetch flow (local server) and the deobf chain handoff.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { extractUrlFromLoader, sniffLoader, default as getCmd } from '../src/commands/get.js';

test('extractUrlFromLoader: bare / wrapped / quoted / loader line', () => {
  assert.equal(extractUrlFromLoader('https://x-hub.pages.dev/script'), 'https://x-hub.pages.dev/script');
  assert.equal(extractUrlFromLoader('loadstring(game:HttpGet("https://x-hub.pages.dev/script"))()'), 'https://x-hub.pages.dev/script');
  assert.equal(extractUrlFromLoader("loadstring(game:HttpGet('https://a.b/c.lua'))()"), 'https://a.b/c.lua');
  assert.equal(extractUrlFromLoader('game:HttpGet("https://a.b/c?x=1&y=2")'), 'https://a.b/c?x=1&y=2');
  assert.equal(extractUrlFromLoader('not a url at all'), null);
});

test('sniffLoader identifies the gated families', () => {
  assert.equal(sniffLoader(Buffer.from('--[[ Protected with MoonSec V3 ]]')), 'MoonSec V3');
  assert.equal(sniffLoader(Buffer.from('LPH_NO_VIRTUALIZE=function() end')), 'Luraph');
  assert.equal(sniffLoader(Buffer.from('print("hi")')), null);
});

test('command module shape + fetch flow with a stubbed executor fetch', { timeout: 60_000 }, async () => {
  assert.equal(typeof getCmd.run, 'function');
  assert.equal(getCmd.name, 'get');
  // Stub the global fetch (safeFetch path) — a local live server would trip
  // the SSRF private-host guard, which is itself asserted below.
  const origFetch = globalThis.fetch;
  let seenHeaders = null;
  globalThis.fetch = async (input, init = {}) => {
    seenHeaders = init.headers || {};
    return new Response('print("served payload")\n', { status: 200, headers: { 'content-type': 'text/plain' } });
  };
  try {
    const { safeFetch } = await import('../src/fetchurl.js');
    // a real resolvable hostname (assertPublicHost passes) with a stubbed body
    const r = await safeFetch('https://raw.githubusercontent.com/x/y/main/a.lua', {
      maxBytes: 1024 * 1024, headers: { 'user-agent': 'Roblox/Win32' },
    });
    assert.ok(r?.buffer?.length, 'stubbed executor-UA fetch succeeds');
    assert.match(r.buffer.toString('utf8'), /served payload/);
    assert.equal(seenHeaders['user-agent'], 'Roblox/Win32');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('SSRF private-host guard still applies inside the flow', { timeout: 30_000 }, async () => {
  const { assertPublicHost } = await import('../src/fetchurl.js');
  await assert.rejects(() => assertPublicHost('127.0.0.1'));
  await assert.rejects(() => assertPublicHost('169.254.169.254'));
});
