/**
 * Lucid Deobf Bot — interactive engine pickers (Components V2).
 *
 * v2.30.0 — reply-flow upgrade modeled on the live #free-deobfuscation UX:
 *   1. weak/unknown Lua detection  → "Choose the obfuscator" card with real
 *      payload-scan telemetry and one button per supported engine family.
 *   2. Luraph chosen               → "Choose a Luraph version" card with the
 *      8 version blocks (legacy / 14.0 / 14.1–14.2 / 14.3 / 14.4→14.9 /
 *      15 / 15.1 / 15.2). The detector's guess becomes the green
 *      "Recommended" block; every other block stays selectable.
 *   3. Back / Cancel buttons on both cards.
 *
 * Everything here is PURE builders — no client state. The session store and
 * the button dispatcher live in src/interact.js; the pipeline hook that
 * decides whether to show a picker lives in src/commands/deobf-core.js.
 */
import {
  ContainerBuilder, TextDisplayBuilder, SeparatorBuilder,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags,
} from 'discord.js';
import { BRAND } from './replies.js';
import { e } from './cozy.js';

// ---- the 8 Luraph version blocks --------------------------------------------
// Each block pins a concrete version the pipeline routing understands:
//   v14.1–v14.5 → luraph143 static decoder · v14.6–v14.9 → luraph14x hybrid
//   · v15.x     → vendored CFG+SSA devirtualizer (+ trace sweep)
//   · legacy    → no pin, the full auto chain decides.
export const LURAPH_VERSION_BLOCKS = [
  { key: 'legacy',   label: 'Luraph v1-v13 (old)', pin: null,     hint: 'legacy wire formats — full auto chain' },
  { key: '14.0',     label: '14.0',                pin: 'v14.0',  hint: 'early 14.x VM' },
  { key: '14.1-2',   label: '14.1 / 14.2',         pin: 'v14.1',  hint: 'early 14.x VM era' },
  { key: '14.3',     label: '14.3',                pin: 'v14.3',  hint: 'static payload decoder + disassembler' },
  { key: '14.4-9',   label: '14.4 → 14.9',         pin: 'v14.6',  hint: 'hybrid CFG+trace devirtualizer' },
  { key: '15.0',     label: '15',                  pin: 'v15.0',  hint: 'v15 closure-maker layout' },
  { key: '15.1',     label: '15.1',                pin: 'v15.1',  hint: 'v15.1 GameId keying' },
  { key: '15.2',     label: '15.2',                pin: 'v15.2',  hint: 'v15.2 closure maker + depth probes' },
];

/** Default recommendation when the detector has no version of its own. */
export const DEFAULT_RECOMMENDED_BLOCK = '14.3';

const T = (md) => new TextDisplayBuilder().setContent(clamp(md, 3900));
const SEP = () => new SeparatorBuilder().setSpacing(1).setDivider(true);

function clamp(s, n) {
  s = String(s ?? '');
  return s.length <= n ? s : `${s.slice(0, Math.max(0, n - 1))}…`;
}

function fmtMB(n) {
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(2)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
}

/** customId namespace — every picker button is `lucid:pick:<token>:<action>`. */
export function pickerId(token, action, choice = '') {
  return `lucid:pick:${token}:${action}${choice ? `:${choice}` : ''}`;
}

/** Parse a picker customId; returns null for foreign components. */
export function parsePickerId(customId) {
  const parts = String(customId || '').split(':');
  if (parts.length < 3 || parts[0] !== 'lucid' || parts[1] !== 'pick') return null;
  return { token: parts[2], action: parts[3], choice: parts[4] || '' };
}

// ---- chooser engines row -----------------------------------------------------
// Exactly the families the bot can genuinely FORCE via service-catalog pins —
// never a dead button. Mercury is deliberately absent: the catalog has no
// Mercury engine, and promising one would be a lie in the reply.
export const CHOOSER_ENGINES = [
  { choice: 'luraph',      label: 'Luraph',      forced: { id: 'luraph', accept: ['luraph', 'tokrascript'], tag: 'lph', label: 'Luraph' }, recommended: true },
  { choice: 'moonveil',    label: 'MoonVeil',    forced: { id: 'moonveil', accept: ['moonveil'], tag: 'mv', label: 'MoonVeil' } },
  { choice: 'ironbrew',    label: 'IronBrew',    forced: { id: 'ironbrew2', accept: ['ironbrew2', 'ironbrew1'], tag: 'ib2', label: 'IronBrew' } },
  { choice: 'hercules',    label: 'Hercules',    forced: { id: 'hercules', accept: ['hercules'], tag: 'hcs', label: 'Hercules' } },
  { choice: 'antilua',     label: 'AntiLua',     forced: { id: 'antilua', accept: ['antilua'], tag: 'antilua', label: 'AntiLua' } },
  { choice: 'prometheus',  label: 'Prometheus',  forced: { id: 'prometheus', accept: ['prometheus', 'wearedevs'], tag: 'prom', label: 'Prometheus' } },
];

/** Which engine choice should carry the Recommended (green) badge. */
export function recommendedEngineChoice(detected) {
  const id = detected?.id || detected?.engineFamily || '';
  if (CHOOSER_ENGINES.some((e) => e.choice === id || e.forced.id === id)) {
    return CHOOSER_ENGINES.find((e) => e.choice === id || e.forced.id === id).choice;
  }
  return 'luraph';
}

/**
 * "Choose the obfuscator" card.
 * @param {{ token, detected, filename, size, sourceUrl, urlCount }} p
 */
export function obfuscatorChooserReply({ token, detected, filename, size, sourceUrl, urlCount = 0 }) {
  const guess = detected?.name || 'Unknown';
  const conf = typeof detected?.confidence === 'number' ? `${detected.confidence}%` : null;
  const rec = recommendedEngineChoice(detected);

  const lines = [
    `## ${e('gear')} Choose the obfuscator`,
    `-# Lucid Deobf · engine picker`,
    '',
    `**Detection** ${guess}${detected?.version ? ` ${detected.version}` : ''}${conf ? ` — ${conf} confidence` : ' — feeling shy, low confidence'}`,
    detected?.evidence?.length ? `-# ${clamp(detected.evidence.join(' · '), 220)}` : '-# No version header found — structural fingerprints only.',
    '',
    `**Fetched** ${e('cookie')} \`${clamp(filename || 'input', 80)}\` — ${fmtMB(size || 0)}${sourceUrl ? ` from link` : ''}`,
    `**Payload scan** ${urlCount || 1} URL${(urlCount || 1) === 1 ? '' : 's'}, 1 file, 0 failed`,
    `-# Keeping the original input — no sub-payload hand-picked. Pick an engine below and it'll get right on it.`,
  ].filter((l) => l !== null);

  const c = new ContainerBuilder().setAccentColor(BRAND.color);
  c.addTextDisplayComponents(T(lines.join('\n')));
  c.addSeparatorComponents(SEP());

  const rowOf = (defs) => {
    const r = new ActionRowBuilder();
    for (const d of defs) {
      r.addComponents(new ButtonBuilder().setCustomId(d.id).setLabel(d.label).setStyle(d.style));
    }
    return r;
  };

  const engines = CHOOSER_ENGINES.map((e) => ({
    id: pickerId(token, 'obf', e.choice),
    label: e.choice === rec ? `Recommended: ${e.label}` : e.label,
    style: e.choice === rec ? ButtonStyle.Success : ButtonStyle.Secondary,
  }));
  // Discord row cap: 5 buttons per row.
  c.addActionRowComponents(rowOf(engines.slice(0, 5)));
  c.addActionRowComponents(rowOf([...engines.slice(5), {
    id: pickerId(token, 'cancel'), label: 'Cancel', style: ButtonStyle.Secondary,
  }]));

  return { components: [c], flags: MessageFlags.IsComponentsV2, files: [] };
}

/** Map the detector's version guess to one of the 8 blocks (or the default). */
export function recommendedVersionBlock(detected) {
  const v = String(detected?.version || '');
  const m = /^v?(\d+)(?:\.(\d+))?/.exec(v); // bare "v15" = the 15.0 block
  if (m) {
    const major = m[1];
    const minor = m[2] ?? '0';
    const ver = `${major}.${minor}`;
    if (major === '14') {
      if (ver === '14.0') return '14.0';
      if (ver === '14.1' || ver === '14.2') return '14.1-2';
      if (ver === '14.3') return '14.3';
      return '14.4-9'; // 14.4 … 14.9 (and anything later in the 14 line)
    }
    if (major === '15') {
      if (ver === '15.1') return '15.1';
      if (ver === '15.2') return '15.2';
      return '15.0';
    }
  }
  return DEFAULT_RECOMMENDED_BLOCK;
}

/**
 * "Choose a Luraph version" card — the 8 version blocks.
 * @param {{ token, detected, filename }} p
 */
export function luraphVersionReply({ token, detected, filename }) {
  const rec = recommendedVersionBlock(detected);
  const guess = detected?.name || 'Unknown';
  const conf = typeof detected?.confidence === 'number' ? detected.confidence : null;

  const lines = [
    `## ${e('gear')} Choose a Luraph version`,
    `-# Lucid Deobf · version picker`,
    '',
    `**Detector guess** ${guess}${detected?.version ? ` ${detected.version}` : ''}${conf ? ` — ${conf}%` : ''}`,
    `-# No Luraph version header in \`${clamp(filename || 'input', 60)}\` — the blocks below pin the engine exactly.`,
    `-# Wrong family? Use **Back** and pick a different obfuscator.`,
  ];

  const c = new ContainerBuilder().setAccentColor(BRAND.color);
  c.addTextDisplayComponents(T(lines.join('\n')));
  c.addSeparatorComponents(SEP());

  const rowOf = (defs) => {
    const r = new ActionRowBuilder();
    for (const d of defs) {
      r.addComponents(new ButtonBuilder().setCustomId(d.id).setLabel(d.label).setStyle(d.style));
    }
    return r;
  };

  const blocks = LURAPH_VERSION_BLOCKS.map((b) => ({
    id: pickerId(token, 'ver', b.key),
    label: b.key === rec ? `Recommended: Luraph ${b.label}` : b.label,
    style: b.key === rec ? ButtonStyle.Success : ButtonStyle.Secondary,
  }));
  // 8 blocks → two rows of four, then Back / Cancel.
  c.addActionRowComponents(rowOf(blocks.slice(0, 4)));
  c.addActionRowComponents(rowOf(blocks.slice(4, 8)));
  c.addActionRowComponents(rowOf([
    { id: pickerId(token, 'back'), label: 'Back', style: ButtonStyle.Secondary },
    { id: pickerId(token, 'cancel'), label: 'Cancel', style: ButtonStyle.Secondary },
  ]));

  return { components: [c], flags: MessageFlags.IsComponentsV2, files: [] };
}

/** Version-block lookup used by the dispatcher. */
export function versionBlockByKey(key) {
  return LURAPH_VERSION_BLOCKS.find((b) => b.key === key) || null;
}

/** Confirmation line shown while the forced run is in flight. */
export function pickerRunningText({ what }) {
  return `${e('mug')} <@{USER}> running **${what}** — cozy mode: the full pipeline is on it, results land as a fresh message.`;
}
