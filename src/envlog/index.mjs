/**
 * envlog runtime entry (v2.41.0) — profile selection + public exports.
 *
 * `BOT_PROFILE=premium` selects the premium runtime (refused at run time
 * while its host binary cannot be rebuilt — see runner.mjs); everything
 * else defaults to legacy, matching the archive bot's own default.
 */
import { runtimeProfile as selectedProfile } from './profile.mjs';
import {
  runEnvLogger as rawRun,
  buildHarness,
  parseStream,
  summarize,
  renderTape,
  instrumentGcObjects,
  exactLongStringExpression,
  findLuauEnvlog,
  findLuauAst,
  MARK_BEGIN,
  MARK_END,
} from './runner.mjs';

export const runtimeProfile = selectedProfile;

export async function runEnvLogger(source, options = {}) {
  const result = await rawRun(source, { ...options, runtimeProfile: options.runtimeProfile || selectedProfile });
  return { ...result, runtimeProfile: options.runtimeProfile || selectedProfile };
}

export {
  buildHarness,
  parseStream,
  summarize,
  renderTape,
  instrumentGcObjects,
  exactLongStringExpression,
  findLuauEnvlog,
  findLuauAst,
  MARK_BEGIN,
  MARK_END,
};
