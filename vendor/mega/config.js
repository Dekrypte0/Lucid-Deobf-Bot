'use strict';

// Config shim for the vendored MEGA-archive engines (Centurion 26.2 VM
// unpacker + the SnowVeil static core it shares). The archive's modules read
// exactly one field from this file: `root`, used to locate the vendored
// `vendor/luau/luau-ast` parser binary. It resolves to this directory, whose
// `vendor/luau/luau-ast` symlinks the repo's own luraph-lord parser build
// (Linux) — the archive's Windows `.exe` copy sits next to it untouched.
// No dotenv, no Discord token, no environment surfacing.

const path = require('node:path');

module.exports = {
  root: __dirname,
};
