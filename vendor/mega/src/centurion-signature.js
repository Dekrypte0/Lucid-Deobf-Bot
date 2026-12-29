'use strict';

const ROUTE = 'centurion-26.2-vm-unpack-partial';

function detect(source) {
  const text = Buffer.isBuffer(source) ? source.toString('latin1') : String(source || '');
  const head = text.slice(0, 4096).replace(/^(?:\uFEFF|\xEF\xBB\xBF)/, '');
  const banner = /^\s*--[ \t]*This file was obfuscated with Centurion[ \t]+v?(\d+(?:\.\d+)+)[ \t]*\|[ \t]*https:\/\/centurion\.best\/?[ \t]*(?:\r?\n|$)/i.exec(head);
  if (!banner) return null;
  const version = banner[1], supported = version === '26.2';
  return {
    name: `centurion_v${version.replace(/\./g, '_')}`, family: 'centurion', version,
    label: `Centurion ${version}`, confidence: 1, supported,
    route: supported ? ROUTE : 'unsupported', command: 'cent',
    sourceRecoverySupported: false, partial: supported, recoveryKind: supported ? 'partial-vm-ir' : null,
  };
}

module.exports = { detect, ROUTE };
