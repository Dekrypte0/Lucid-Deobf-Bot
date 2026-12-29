'use strict';

const ROUTE = 'fulcrum-dynamic-deob';
const ENV_ROUTE = 'fulcrum-runtime-env';
const STATIC_ROUTE = 'fulcrum-static-control-flow';
function detect(source) {
  const text = Buffer.isBuffer(source) ? source.toString('latin1') : String(source || '');
  if (!/^\s*--[^\r\n]*\bobfuscated by Fulcrum\b/i.test(text.slice(0, 4096))) return null;
  return { name: 'fulcrum', label: 'Fulcrum', version: null, confidence: 1, supported: true, route: ROUTE };
}
module.exports = { detect, ROUTE, STATIC_ROUTE, ENV_ROUTE };
