/**
 * envlog runtime bundler (v2.41.0) — ESM port of the MEGA archive's
 * lua-deobfuscator-bot `src/envlog/bundle.js`.
 *
 * Concatenates the Luau runtime modules into a single harness prelude:
 * each module file is wrapped in a named function and registered in the
 * `__MODULES` table, exactly like the archive's own bundler, so the module
 * wiring in runner.mjs's harness tail is byte-compatible with the original.
 *
 * Two profiles ship (see README.md):
 *   · legacy  — runtime-legacy/  (pre-2026-12-07 snapshot, 19 modules)
 *   · premium — runtime/         (upgraded logger, 29 modules; needs the
 *     missing `artifacts/` host snapshot to rebuild its binary, so the
 *     runner defaults to legacy — see runner.mjs capability probe)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const LEGACY_MODULES = [
  'datetime.luau',
  'random.luau',
  'datatypes.luau',
  'trace.luau',
  'analysis.luau',
  'classes.luau',
  'services.luau',
  'api.luau',
  'dumper.luau',
  'path2d.luau',
  'instances.luau',
  'reflection.luau',
  'unicode-data.luau',
  'unicode.luau',
  'spatial.luau',
  'world.luau',
  'modules.luau',
  'filesystem.luau',
  'envlog.luau',
];

export const PREMIUM_MODULES = [
  'datetime.luau',
  'random.luau',
  'brick-colors.luau',
  'font-metrics.luau',
  'datatypes.luau',
  'trace.luau',
  'analysis.luau',
  'classes.luau',
  'services.luau',
  'api.luau',
  'dumper.luau',
  'path2d.luau',
  'instances.luau',
  'reflection.luau',
  'executor-properties.luau',
  'api-validation.luau',
  'curves.luau',
  'unicode-data.luau',
  'unicode.luau',
  'spatial.luau',
  'text-layout.luau',
  'gui-layout.luau',
  'animation.luau',
  'world.luau',
  'modules.luau',
  'filesystem.luau',
  'executor-codecs.luau',
  'executor-support.luau',
  'envlog.luau',
];

// datatypes.luau receives its dependency modules as constructor arguments
// (exactly the archive bundler's wiring).
const MODULE_DEPS = {
  legacy: { 'datatypes.luau': ['datetime.luau', 'random.luau'] },
  premium: { 'datatypes.luau': ['datetime.luau', 'random.luau', 'brick-colors.luau'] },
};

export function runtimeDir(profile) {
  return profile === 'premium'
    ? path.join(HERE, 'runtime')
    : path.join(HERE, 'runtime-legacy');
}

export function buildRuntime(profile = 'legacy') {
  const modules = profile === 'premium' ? PREMIUM_MODULES : LEGACY_MODULES;
  const deps = (MODULE_DEPS[profile] || {})['datatypes.luau'] || [];
  const dir = runtimeDir(profile);
  const parts = [];
  for (const name of modules) {
    const file = path.join(dir, name);
    let body = fs.readFileSync(file, 'utf8');
    body = body.replace(/^--!nocheck\s*\r?\n/, '');
    const id = `__mod_${name.replace(/\W/g, '_')}`;
    const depArgs = name === 'datatypes.luau'
      ? deps.map((d) => `__MODULES[${JSON.stringify(d)}]`).join(', ')
      : '';
    parts.push(`local function ${id}(...)\n${body}\nend\n` +
      `__MODULES[${JSON.stringify(name)}] = ${id}(${depArgs})`);
  }
  return `local __MODULES = {}\n${parts.join('\n')}\n`;
}
