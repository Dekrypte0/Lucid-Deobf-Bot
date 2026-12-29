'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');

const MAX_INPUT_MIB = 4;
const MAX_INPUT_BYTES = MAX_INPUT_MIB * 1024 * 1024;
const INPUT_TOO_LARGE = `The file is larger than ${MAX_INPUT_MIB} MB.`;
const PERSONAL_USER_ID = '1069654923282747473';
const inputUser = new AsyncLocalStorage();
const defaultLimits = Object.freeze({ maxMiB: MAX_INPUT_MIB, maxBytes: MAX_INPUT_BYTES, tooLarge: INPUT_TOO_LARGE });
const personalLimits = Object.freeze({ maxMiB: 32, maxBytes: 32 * 1024 * 1024, tooLarge: 'The file is larger than 32 MB.' });

function getInputUserId() {
  return inputUser.getStore();
}

function getInputLimits(userId = getInputUserId()) {
  return userId === PERSONAL_USER_ID ? personalLimits : defaultLimits;
}

function withInputUser(userId, callback) {
  return inputUser.run(typeof userId === 'string' ? userId : undefined, callback);
}

module.exports = { MAX_INPUT_MIB, MAX_INPUT_BYTES, INPUT_TOO_LARGE, getInputLimits, getInputUserId, withInputUser };
