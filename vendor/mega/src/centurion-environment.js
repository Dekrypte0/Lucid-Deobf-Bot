'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const MOD = 4294967296;

function u32(value, label) {
  assert(Number.isInteger(value) && value >= 0 && value < MOD, 'Invalid ' + label);
  return value;
}

function byteEncoder(options) {
  let hashOne = u32(options?.hashOne, 'initial hash one');
  let hashTwo = u32(options?.hashTwo, 'initial hash two');
  const maxBytes = options?.maxBytes ?? 1024 * 1024;
  assert(Number.isSafeInteger(maxBytes) && maxBytes >= 0 && maxBytes <= 32 * 1024 * 1024, 'Invalid observation byte limit');
  const output = [];
  const byte = value => {
    if (output.length >= maxBytes) throw Error('Environment observation byte limit exceeded');
    value &= 255;
    hashOne = (hashOne * 65599 + value + 1) % MOD;
    hashTwo = (hashTwo * 65521 + ((hashOne ^ value) >>> 0)) % MOD;
    output.push(value ^ (hashTwo >>> 16 & 255));
  };
  const finish = () => {
    const transformedBytes = Buffer.from(output);
    return { hashOne, hashTwo, transformedBytes,
      sha256: crypto.createHash('sha256').update(transformedBytes).digest('hex') };
  };
  return { byte, finish, maxBytes, length: () => output.length, hashes: () => ({ hashOne, hashTwo }) };
}

function encodeObservationBytes(bytes, options) {
  assert(Buffer.isBuffer(bytes) || Array.isArray(bytes), 'Expected raw environment observation bytes');
  const encoder = byteEncoder(options);
  assert(bytes.length <= encoder.maxBytes, 'Environment observation byte limit exceeded');
  for (const value of bytes) {
    assert(Number.isInteger(value) && value >= 0 && value <= 255, 'Invalid raw environment observation byte');
    encoder.byte(value);
  }
  return encoder.finish();
}

function encodeObservations(observations, options) {
  assert(Array.isArray(observations), 'Expected environment observations');
  const encoder = byteEncoder(options);
  const { byte, maxBytes } = encoder;
  const word = (value, mask) => {
    for (let shift = 24; shift >= 0; shift -= 8) byte((value >>> shift & 255) ^ (mask >>> shift & 255));
  };
  for (const [index, entry] of observations.entries()) {
    assert(entry && typeof entry === 'object', 'Invalid environment observation');
    const resolved = options?.resolveMask ? options.resolveMask(entry, { ...encoder.hashes(), index }) : entry.mask;
    const mask = resolved === undefined ? 0 : u32(resolved, 'observation mask');
    if (entry.kind === 'number') {
      let value = entry.value;
      assert(typeof value === 'number' && Number.isFinite(value), 'Invalid numeric observation');
      let negative = value < 0;
      if (negative) value = -value;
      if (value < 4503599627370496) value = Math.floor(value + 0.5);
      if (options?.normalizeRoundedZero && value === 0) negative = false;
      byte(2);byte((negative ? 1 : 0) ^ (mask & 255));
      word(Math.floor(value / MOD), mask);word(value % MOD, mask);
    } else if (entry.kind === 'string') {
      let data;
      if (Buffer.isBuffer(entry.value)) data = entry.value;
      else {
        assert(typeof entry.value === 'string' && !/[^\x00-\xff]/.test(entry.value), 'Expected a byte-preserving Lua string');
        data = Buffer.from(entry.value, 'latin1');
      }
      if (data.length > maxBytes - encoder.length() - 5) throw Error('Environment observation byte limit exceeded');
      byte(3);word(data.length, mask);
      for (let index = 0; index < data.length; index++) byte(data[index] ^ (mask >>> (index % 4 * 8) & 255));
    } else if (entry.kind === 'boolean') {
      assert(typeof entry.value === 'boolean', 'Invalid boolean observation');
      byte(4);byte((entry.value ? 1 : 0) ^ (mask & 255));
    } else throw Error('Unknown environment observation kind: ' + entry.kind);
  }
  return encoder.finish();
}

function finalizeTranscript(encoded) {
  assert(encoded && Buffer.isBuffer(encoded.transformedBytes), 'Expected an encoded environment transcript');
  const tail = Buffer.alloc(8);
  tail.writeUInt32BE(u32(encoded.hashOne, 'final hash one'), 0);
  tail.writeUInt32BE(u32(encoded.hashTwo, 'final hash two'), 4);
  const digest = crypto.createHash('sha256').update(encoded.transformedBytes).update(tail).digest();
  return { digest, firstHalf: digest.subarray(0, 16), secondHalf: digest.subarray(16) };
}

function deriveEnvironmentPrefix(transcript, firstSalt, secondSalt) {
  assert(Buffer.isBuffer(transcript?.firstHalf) && transcript.firstHalf.length === 16, 'Expected finalized environment transcript');
  const salt = value => {
    if (Buffer.isBuffer(value)) return value;
    assert(typeof value === 'string' && !/[^\x00-\xff]/.test(value), 'Expected a byte-preserving salt');
    return Buffer.from(value, 'latin1');
  };
  return crypto.createHash('sha256').update(transcript.firstHalf).update(salt(firstSalt)).update(salt(secondSalt)).digest();
}

module.exports = { encodeObservations, encodeObservationBytes, finalizeTranscript, deriveEnvironmentPrefix };
