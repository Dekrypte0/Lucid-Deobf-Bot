/**
 * Lucid Deobf Bot — cozy emoji kit (v2.35.0).
 *
 * Custom application emojis, hand-drawn in the cozy palette:
 *   charcoal #17171D outline · cream #F0ECE6 · lavender #9A8BC0 ·
 *   moonlit #8798B8 · rose #AE7785 · sage #9EB5A8 · graphite #343643 ·
 *   pale-lavender #C8BDE2 highlight. One thick outline + one main fill +
 *   one accent + one small highlight each — crisp at Discord's small size.
 *
 * At startup the PNGs in assets/emojis are uploaded to the APPLICATION's
 * emoji set (REST /applications/:id/emojis) so every server can use them
 * without the bot needing emoji slots in any guild. `e(key)` returns the
 * `<:cozyMoon:123>` string (or a tasteful unicode fallback while offline /
 * if the upload failed — replies never break because of decoration).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { logger } from './logger.js';

const ASSET_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../assets/emojis',
);

/** key -> { discord name, unicode fallback } */
export const COZY_EMOJIS = {
  moon:   { name: 'cozyMoon',   fallback: '🌙' },
  spark:  { name: 'cozySpark',  fallback: '✨' },
  cloud:  { name: 'cozyCloud',  fallback: '☁️' },
  mug:    { name: 'cozyMug',    fallback: '☕' },
  leaf:   { name: 'cozyLeaf',   fallback: '🍃' },
  rose:   { name: 'cozyRose',   fallback: '🌸' },
  cookie: { name: 'cozyCookie', fallback: '🍪' },
  star:   { name: 'cozyStar',   fallback: '⭐' },
  gear:   { name: 'cozyGear',   fallback: '⚙️' },
  drop:   { name: 'cozyDrop',   fallback: '💧' },
};

/** Rendered custom emojis, filled by initCozyEmojis(): key -> `<:name:id>` */
const rendered = new Map();

/**
 * The cozy emoji for a key — custom `<:cozyMoon:id>` once uploaded,
 * unicode fallback before/otherwise. Never throws, never returns empty.
 */
export function e(key) {
  const hit = rendered.get(key);
  if (hit) return hit;
  return COZY_EMOJIS[key]?.fallback || '';
}

/** Application emoji names must match ^[a-z0-9_]{2,32}$/i — ours are safe. */
function safeName(name) {
  return String(name).replace(/[^a-zA-Z0-9_]/g, '').slice(0, 32);
}

function readPngs() {
  const out = [];
  try {
    for (const [key, def] of Object.entries(COZY_EMOJIS)) {
      const file = path.join(ASSET_DIR, `${def.name}.png`);
      if (!fs.existsSync(file)) {
        logger.warn({ file }, 'cozy emoji asset missing — falling back to unicode');
        continue;
      }
      const buf = fs.readFileSync(file);
      if (!buf.length || buf.length > 256 * 1024) {
        logger.warn({ file, bytes: buf.length }, 'cozy emoji asset unusable — falling back to unicode');
        continue;
      }
      out.push({ key, name: safeName(def.name), buf });
    }
  } catch (err) {
    logger.warn({ err: String(err?.message || err).slice(0, 200) }, 'cozy emoji assets unreadable');
  }
  return out;
}

/**
 * Upload missing emojis to the application emoji set and fill the render
 * cache. Idempotent: existing emojis (by name) are reused, only gaps POST.
 * Never throws — decoration must not delay or break startup.
 */
export async function initCozyEmojis(client) {
  try {
    const appId = client?.application?.id || client?.user?.id;
    if (!appId || !client?.rest) {
      logger.warn({}, 'cozy emojis: no application id yet — unicode fallbacks stay active');
      return;
    }
    const assets = readPngs();
    if (!assets.length) return;

    const existing = await client.rest.get(`/applications/${appId}/emojis`);
    const byName = new Map((existing?.items || existing || []).map((em) => [em.name, em]));
    let created = 0;

    for (const asset of assets) {
      const hit = byName.get(asset.name);
      if (hit?.id) {
        rendered.set(asset.key, `<:${hit.name}:${hit.id}>`);
        continue;
      }
      try {
        const made = await client.rest.post(`/applications/${appId}/emojis`, {
          body: {
            name: asset.name,
            image: `data:image/png;base64,${asset.buf.toString('base64')}`,
          },
        });
        rendered.set(asset.key, `<:${made.name}:${made.id}>`);
        created += 1;
      } catch (err) {
        const msg = String(err?.message || err).slice(0, 160);
        // 429/500-class hiccups are non-fatal — next boot retries the gap.
        logger.warn({ emoji: asset.name, err: msg }, 'cozy emoji upload skipped');
      }
    }

    logger.info(
      { total: rendered.size, created, assets: assets.length },
      'cozy emojis ready — application set in sync',
    );
  } catch (err) {
    logger.warn(
      { err: String(err?.message || err).slice(0, 200) },
      'cozy emoji sync failed — unicode fallbacks stay active',
    );
  }
}
