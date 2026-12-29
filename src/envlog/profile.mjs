/**
 * Runtime profile selection — port of the archive's src/envlog/runtime-profile.js.
 * Read BEFORE importing runner modules (the archive's own load-order rule).
 */
export const runtimeProfile = process.env.BOT_PROFILE === 'premium' ? 'premium' : 'legacy';
