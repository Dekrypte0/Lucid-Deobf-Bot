/**
 * Lucid Deobf Bot — Discord reply builders (Components V2).
 *
 * Minimalist dark-mode design system:
 *   Every card adheres to a disciplined visual grid:
 *     1. HEADER   — `## <glyph> Title` + single `-#` subtitle (optional avatar thumbnail)
 *     2. METRICS  — aligned `**Label** · value` rows
 *     3. BODY     — concise code preview (escaped fences) or scannable findings
 *     4. ACTIONS  — Pastefy / Raw / Invite buttons & clean file attachment
 *
 * Strictly stays within Discord's 4000-char V2 TextDisplay budget & 8 MB limit.
 */
import crypto from 'node:crypto';
import {
  MessageFlags, ContainerBuilder, TextDisplayBuilder, SectionBuilder, ThumbnailBuilder,
  SeparatorBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, AttachmentBuilder, FileBuilder,
} from 'discord.js';
import { TIER, SERVICES } from './detect.js';
import { kindLabel } from './notable.js';
import { SERVICE_COMMANDS, serviceCommandLines, serviceUsageLine } from './service-catalog.js';
import { CONFIG } from './config.js';
import { prettyEngine } from './pretty.js';
import { e } from './cozy.js';

/**
 * v2.35.0 — cozy lazy palette (user-pinned):
 *   dusty lavender #9A8BC0 · moonlit blue #8798B8 · soft sage #9EB5A8 ·
 *   pale lavender #C8BDE2 · muted rose #AE7785 · cream #F0ECE6 ·
 *   graphite #343643 · charcoal outline #17171D.
 */
export const BRAND = {
  color: 0x9a8bc0, // dusty lavender — main brand stripe
  info: 0x8798b8,  // moonlit blue
  ok: 0x9eb5a8,    // soft sage
  warn: 0xc8bde2,  // pale lavender highlight
  err: 0xae7785,   // muted rose
  name: 'Lucid Deobf',
};

// ---- low-level helpers ------------------------------------------------------

const T = (md) => new TextDisplayBuilder().setContent(clamp(md, 3900));
const SEP = () => new SeparatorBuilder().setSpacing(1).setDivider(true);

function clamp(s, n) {
  s = String(s ?? '');
  return s.length <= n ? s : `${s.slice(0, Math.max(0, n - 1))}…`;
}

function container(accent, build) {
  const c = new ContainerBuilder().setAccentColor(accent);
  build(c);
  return c;
}

function linkRow(defs) {
  const row = new ActionRowBuilder();
  for (const d of defs) {
    row.addComponents(
      new ButtonBuilder().setLabel(d.label).setStyle(ButtonStyle.Link).setURL(d.url),
    );
  }
  return row;
}

/** Wrap containers into a Components V2 message payload. */
export function v2(containers, { files = [], ephemeral = false } = {}) {
  const flags = MessageFlags.IsComponentsV2 | (ephemeral ? MessageFlags.Ephemeral : 0);
  return { components: containers, flags, files };
}

const TIER_LABEL = {
  [TIER.FULL]: '✓ Full Recovery',
  [TIER.PARTIAL]: '◐ Partial Recovery',
  [TIER.DETECT]: '○ Detect Only',
};

export function confidenceBar(pct) {
  const filled = Math.min(10, Math.max(0, Math.round(pct / 10)));
  return `${'▰'.repeat(filled)}${'▱'.repeat(10 - filled)}`;
}

function codeLangFromName(name) {
  const ext = String(name || '').toLowerCase();
  if (/\.(?:js|mjs|cjs|ts|jsx|tsx)$/.test(ext)) return 'js';
  if (/\.(?:py|pyw)$/.test(ext)) return 'py';
  if (/\.(?:lua|luau|glua|txt)$/.test(ext)) return 'lua';
  return '';
}

function sha12(data) {
  try {
    if (!data || !data.length) return null;
    return crypto.createHash('sha256').update(data).digest('hex').slice(0, 12);
  } catch {
    return null;
  }
}

function fmtSizeDelta(inBytes, outBytes) {
  if (!Number.isFinite(inBytes) || !Number.isFinite(outBytes)) return `${fmtBytes(outBytes || 0)}`;
  if (inBytes <= 0) return fmtBytes(outBytes);
  const deltaPct = Math.round(((outBytes - inBytes) / inBytes) * 100);
  const tag = deltaPct === 0 ? '±0%' : deltaPct > 0 ? `+${deltaPct}%` : `${deltaPct}%`;
  return `${fmtBytes(inBytes)} → ${fmtBytes(outBytes)} (${tag})`;
}

/** Crisp bounded preview: caps lines + chars and neutralizes nested fences. */
function previewSnippet(code, maxChars, maxLines = 12, paste = null) {
  const raw = String(code ?? '').replace(/\r\n/g, '\n').trimEnd();
  const safe = raw.replace(/```/g, '`\u200b``');
  const lines = safe.split('\n');
  let truncated = false;
  let kept = lines;
  if (lines.length > maxLines) {
    kept = lines.slice(0, maxLines);
    truncated = true;
  }
  let joined = kept.join('\n');
  const limit = Math.max(120, maxChars - 64);
  if (joined.length > limit) {
    joined = joined.slice(0, limit).trimEnd();
    truncated = true;
  }
  if (!truncated) return { text: joined, truncated: false };
  const hiddenLines = Math.max(0, lines.length - joined.split('\n').length);
  const hiddenChars = Math.max(0, raw.length - joined.length);
  const suffix = hiddenLines > 0
    ? `… +${hiddenLines} lines · ${hiddenChars} chars${paste ? ' in paste' : ''}`
    : `… +${hiddenChars} chars${paste ? ' in paste' : ''}`;
  return { text: `${joined}\n${suffix}`, truncated: true };
}

function attachOutputFile(c, files, buf, outName, paste, {
  noPasteNote = '-# Pastefy unavailable — full output attached below.',
  overLimitPasteNote = '-# Exceeds Discord 8 MB limit — full output in Pastefy link above.',
  overLimitTruncNote = '-# Pastefy unavailable & > 8 MB — attached first 7.9 MB.',
} = {}) {
  const safeName = safeAttachmentName(outName, 'output.lua');
  if (buf.length <= MAX_DISCORD_ATTACHMENT) {
    files.push(new AttachmentBuilder(buf, { name: safeName }));
    c.addFileComponents(new FileBuilder().setURL(`attachment://${safeName}`));
    if (!paste && noPasteNote) c.addTextDisplayComponents(T(noPasteNote));
  } else if (paste) {
    if (overLimitPasteNote) c.addTextDisplayComponents(T(overLimitPasteNote));
  } else {
    files.push(new AttachmentBuilder(buf.subarray(0, SAFE_TRUNC_SLICE), { name: safeName }));
    c.addFileComponents(new FileBuilder().setURL(`attachment://${safeName}`));
    if (overLimitTruncNote) c.addTextDisplayComponents(T(overLimitTruncNote));
  }
}

function fmtBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

function fmtUptime(s) {
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return d > 0 ? `${d}d ${h}h ${m}m` : h > 0 ? `${h}h ${m}m` : `${m}m`;
}

/** Brand header section (with optional bot avatar thumbnail). */
function brandHeader(c, title, subtitle, client) {
  const avatar = client?.user?.displayAvatarURL?.({ size: 128 });
  const text = subtitle ? `## ${title}\n-# ${subtitle}` : `## ${title}`;
  if (avatar) {
    c.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(T(text))
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(avatar)),
    );
  } else {
    c.addTextDisplayComponents(T(text));
  }
}

/** Uniform aligned facts block — clean `**Label** · value` rows. */
function facts(c, rows) {
  const body = rows.filter(Boolean).map((r) => `**${r.label}** · ${r.value}`).join('\n');
  if (!body) return;
  c.addTextDisplayComponents(T(body));
}

function addPasteButtons(c, paste, viewLabel = 'Open Paste') {
  if (!paste) return;
  const parts = paste.parts || [];
  if (parts.length > 1) {
    const shown = parts.slice(0, 4).map((p) => ({ label: `Part ${p.index}/${p.of}`, url: p.url }));
    c.addActionRowComponents(linkRow([...shown, { label: 'Raw', url: paste.rawUrl }]));
    const rest = parts.slice(4).map((p) => `[Part ${p.index}](${p.url})`).join(' · ');
    if (rest) c.addTextDisplayComponents(T(`-# Additional parts: ${clamp(rest, 340)}`));
  } else {
    c.addActionRowComponents(linkRow([
      { label: viewLabel, url: paste.url },
      { label: 'Raw', url: paste.rawUrl },
    ]));
  }
}

// ---- help -------------------------------------------------------------------

export function helpReply(prefix, client) {
  const highlights = SERVICES.slice(0, 10).map((s) => s.name).join(' · ');
  const card = container(BRAND.color, (c) => {
    brandHeader(c, `${e('moon')} Lucid Deobf`,
      'Cozy multi-layer deobfuscation · Lua, Luau & JavaScript — kick back, we peel', client);
    c.addSeparatorComponents(SEP());
    c.addTextDisplayComponents(T([
      '**Recovery & Detection**',
      `\`${prefix}deobf\` \`<file | link>\` — auto-detect & peel across static, VM & dynamic lifters`,
      `\`${prefix}get\` \`<link>\` — the script behind the web (HttpGet semantics — LuArmor/LuaProtect/x-hub hubs); add \`deobf\` to crack it on the spot`,
      `\`${prefix}lph\` \`${prefix}ms3\` \`${prefix}ms2\` \`${prefix}l\` +${Math.max(0, SERVICE_COMMANDS.length - 4)} more — targeted lifters (\`${prefix}families\`)`,
      `\`${prefix}detect\` \`<file | link>\` — signature fingerprint & layer analysis`,
      '',
      '**Security & Sandbox**',
      `\`${prefix}l\` \`<file | link>\` — sandbox environment logger (chunks, services, remotes, URLs)`,
      `\`${prefix}scan\` \`<file | link>\` — audit webhooks, tokens, loaders & evasion markers`,
      `\`${prefix}strings\` \`<file | link>\` — extract deduplicated printable constants`,
      '',
      '**Utilities & System**',
      `\`${prefix}beautify\` · \`${prefix}minify\` · \`${prefix}fetch\` · \`${prefix}paste\``,
      `\`${prefix}obf\` \`<file | link>\` — Xfuscator Lua protector (v3 VM virtualizer · v1 / v2 / v2.1 packers)`,
      `\`${prefix}stats\` · \`${prefix}history\` · \`${prefix}ping\` · \`${prefix}invite\``,
    ].join('\n')));
    c.addSeparatorComponents(SEP());
    c.addTextDisplayComponents(T(`-# **${SERVICES.length} Families** — ${highlights} · full index: \`${prefix}families\``));
  });
  return v2([card]);
}

// ---- families / supported ---------------------------------------------------

export function familiesReply(prefix) {
  const card = container(BRAND.color, (c) => {
    brandHeader(c, `${e('leaf')} Supported Services`,
      `${SERVICE_COMMANDS.length} dedicated commands · auto-routing enabled on ${prefix}deobf`, null);
    c.addSeparatorComponents(SEP());
    c.addTextDisplayComponents(T(serviceCommandLines(prefix).join('\n')));
    c.addSeparatorComponents(SEP());
    c.addTextDisplayComponents(T(`**${serviceUsageLine(prefix)}**\n-# Universal auto-detect: \`${prefix}deobf\` and \`${prefix}detect\`.`));
  });
  return v2([card]);
}

// ---- environment logger (.l) --------------------------------------------------

const LOGGER_VERDICTS = {
  source: {
    title: 'decrypted source captured at load()',
    detail: 'Payload decrypted in sandbox and intercepted at load()/loadstring().',
  },
  bytecode: {
    title: 'decrypted bytecode captured at load()',
    detail: 'Raw bytecode captured at load(). Run `.deobf` to lift into Lua source.',
  },
  pool: {
    title: 'decrypted string pool recorded',
    detail: 'Constant pools recovered in jail. Run `.deobf` for control-flow lifting.',
  },
  clean: {
    title: 'script ran clean — nothing sensitive recorded',
    detail: 'Execution completed cleanly with no load() payloads or network probes.',
  },
  norecord: {
    title: 'VM did not reach its payload',
    detail: 'Halted early behind environment checks. Try `.deobf` for static/VM passes.',
  },
};

/** .l card — concise telemetry summary + Pastefy buttons + recording attachment. */
export function loggerReply(report, paste, filename, prefix, fileBuffer = null) {
  const files = [];
  const v = LOGGER_VERDICTS[report.verdict] || LOGGER_VERDICTS.norecord;
  const accent = report.verdict === 'source' || report.verdict === 'bytecode'
    ? BRAND.ok
    : report.verdict === 'pool' ? BRAND.color : BRAND.warn;
  const card = container(accent, (c) => {
    brandHeader(c, `${e('cloud')} Environment Logger`, v.title, null);
    c.addSeparatorComponents(SEP());
    const svcCount = report.services?.length || 0;
    const remCount = report.remotes?.length || 0;
    const fileMeta = `${clamp(filename || 'input.lua', 52)}${report.sha256 ? ` · \`${report.sha256}\`` : ''}`;
    facts(c, [
      { label: 'Input', value: fileMeta },
      { label: 'Signature', value: report.signature || 'none' },
      { label: 'Sandbox', value: report.ran ? 'completed in jailed VM' : `halted early${report.runError ? ` · ${clamp(report.runError, 110)}` : ''}` },
      { label: 'Chunks', value: `${report.counts.total} captured (${report.counts.sources} source · ${report.counts.bytecode} bytecode · ${report.counts.data} data)` },
      { label: 'Strings', value: `${report.strings.kept.length} kept${report.strings.dropped ? ` (${report.strings.dropped} filtered)` : ''}` },
      { label: 'Surface', value: `${report.urls.length} URL(s) · ${svcCount} service(s) · ${remCount} remote(s) · ${report.env?.reads?.length || 0} env R / ${report.env?.writes?.length || 0} W` },
      { label: 'Flags', value: report.notable?.length ? `${report.notable.length} notable${report.notable.some((x) => x.kind === 'webhook' || x.kind === 'token') ? ' — ! exfil/credential markers' : ''}` : 'none' },
    ]);

    if (report.notable?.length && v2TextBudgetLeft(c) > 500) {
      c.addSeparatorComponents(SEP());
      c.addTextDisplayComponents(T([
        '**Notable Strings**',
        ...report.notable.slice(0, 5).map((x) => `· \`${kindLabel(x.kind)}\` — ${clamp(x.s.replace(/\s+/g, ' '), 100)}`),
      ].join('\n')));
    }

    if ((svcCount || remCount) && v2TextBudgetLeft(c) > 450) {
      c.addSeparatorComponents(SEP());
      const svcList = (report.services || []).slice(0, 6).map((s) => `\`${s.name}\``).join(', ');
      const remList = (report.remotes || []).slice(0, 4).map((r) => `\`${clamp(r.detail, 60)}\``).join(', ');
      c.addTextDisplayComponents(T([
        '**Roblox Surface**',
        svcList ? `· services: ${svcList}` : null,
        remList ? `· remotes: ${remList}` : null,
      ].filter(Boolean).join('\n')));
    }

    if ((report.env?.reads?.length || report.env?.writes?.length) && v2TextBudgetLeft(c) > 400) {
      c.addSeparatorComponents(SEP());
      c.addTextDisplayComponents(T([
        '**Global Environment**',
        report.env.reads.length ? `· reads: ${report.env.reads.slice(0, 8).map((r) => `\`${r.n}\``).join(', ')}` : null,
        report.env.writes.length ? `· writes: ${report.env.writes.slice(0, 8).map((w) => `\`${w.n}\``).join(', ')}` : null,
      ].filter(Boolean).join('\n')));
    }

    if (report.urls.length && v2TextBudgetLeft(c) > 350) {
      c.addSeparatorComponents(SEP());
      c.addTextDisplayComponents(T([
        '**Recorded URLs**',
        ...report.urls.slice(0, 5).map((u) => `· ${clamp(u, 110)}`),
      ].join('\n')));
    }

    c.addSeparatorComponents(SEP());
    c.addTextDisplayComponents(T(`-# ${v.detail}`));
    addPasteButtons(c, paste, 'View Recording');
    if (fileBuffer) {
      attachOutputFile(c, files, fileBuffer, 'environment-recording.lua', paste, {
        noPasteNote: '-# Pastefy unavailable — full recording attached above.',
        overLimitPasteNote: '-# Recording exceeds Discord 8 MB limit — full dump in Pastefy.',
        overLimitTruncNote: '-# Pastefy unavailable & > 8 MB — attached first 7.9 MB.',
      });
    }
  });
  return v2([card], { files });
}

// ---- detection report -------------------------------------------------------

export function detectionReply(detected, meta, prefix) {
  const { sizeLabel, fileLabel } = meta || {};
  const sourceRow = meta?.sourceUrl
    ? { label: 'Source', value: clamp(meta.sourceUrl, 120) }
    : null;

  if (detected.id === 'unknown' || !detected.confidence) {
    const card = container(BRAND.warn, (c) => {
      brandHeader(c, `${e('star')} Detection Report`, 'No matching obfuscator signature', null);
      c.addSeparatorComponents(SEP());
      facts(c, [
        { label: 'File', value: clamp(fileLabel || '—', 60) },
        { label: 'Size', value: sizeLabel || '—' },
        { label: 'Language', value: detected.lang || '—' },
        sourceRow,
      ]);
      c.addSeparatorComponents(SEP());
      c.addTextDisplayComponents(T(`-# Possibly plain source or custom packer — run \`${prefix}deobf\` to attempt full recovery.`));
    });
    return v2([card]);
  }

  const pct = detected.confidence;
  const card = container(BRAND.color, (c) => {
    brandHeader(c, `${e('star')} Detection Report`,
      `${detected.name}${detected.version ? ` ${detected.version}` : ''} · ${pct}% confidence`, null);
    c.addSeparatorComponents(SEP());
    facts(c, [
      { label: 'Confidence', value: `\`${confidenceBar(pct)}\` **${pct}%**` },
      { label: 'Tier', value: TIER_LABEL[detected.tier] || '◐ Partial Recovery' },
      { label: 'Language', value: detected.lang || '—' },
      { label: 'File', value: `${clamp(fileLabel || '—', 44)}${sizeLabel ? ` · ${sizeLabel}` : ''}` },
      sourceRow,
    ]);
    if (meta?.layers?.multi) {
      c.addSeparatorComponents(SEP());
      c.addTextDisplayComponents(T([
        '**Multi-Layer Stack**',
        `${clamp(meta.layers.summary, 300)}`,
        `-# \`${prefix}deobf\` peels wrappers sequentially.`,
      ].join('\n')));
    }
    if (detected.evidence?.length) {
      c.addSeparatorComponents(SEP());
      c.addTextDisplayComponents(T([
        '**Matched Indicators**',
        ...detected.evidence.slice(0, 6).map((x) => `· ${x}`),
      ].join('\n')));
    }
    const others = (detected.candidates || []).slice(1, 4)
      .map((cc) => `· ${cc.name}${cc.version ? ` ${cc.version}` : ''} — **${cc.confidence}%**`);
    if (others.length) {
      c.addSeparatorComponents(SEP());
      c.addTextDisplayComponents(T(['**Secondary Matches**', ...others].join('\n')));
    }
    c.addSeparatorComponents(SEP());
    c.addTextDisplayComponents(T(`-# Run \`${prefix}deobf\` on this input to extract readable source.`));
  });
  return v2([card]);
}

// ---- success ----------------------------------------------------------------

/** One verification badge line for the facts block. */
function verifiedFact(verification) {
  if (!verification) return null;
  if (verification.status === 'verified') {
    return { label: 'Syntax', value: `✓ ${clamp(verification.detail, 120)}` };
  }
  if (verification.status === 'failed') {
    return { label: 'Syntax', value: `⚠ check failed — ${clamp(verification.detail, 120)}` };
  }
  return { label: 'Syntax', value: `○ ${clamp(verification.detail || 'not verifiable', 120)}` };
}

const MAX_DISCORD_ATTACHMENT = 8 * 1024 * 1024;
const SAFE_TRUNC_SLICE = 7_900_000;

/** Sanitize filename for Discord AttachmentBuilder + FileBuilder attachment:// URL validator. */
function safeAttachmentName(raw, fallback = 'output.lua') {
  const cleaned = String(raw || fallback)
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80);
  return cleaned || fallback;
}

/** Total text characters across a ContainerBuilder's TextDisplayBuilder children. */
function v2TextBudgetLeft(c, maxTotal = 3700) {
  try {
    const j = c.toJSON();
    let used = 0;
    const walk = (n) => {
      if (!n || typeof n !== 'object') return;
      if (Array.isArray(n)) { for (const x of n) walk(x); return; }
      if (typeof n.content === 'string') used += n.content.length;
      if (Array.isArray(n.components)) walk(n.components);
    };
    walk(j.components);
    return Math.max(0, maxTotal - used);
  } catch {
    return 1400;
  }
}

export function successReply(result, paste, filename, sourceUrl, sourceNote) {
  const d = result.detected || {};
  const files = [];
  const stageTrail = (result.stages || []).map((s) => s.name).filter((n) => !String(n).endsWith(':miss')).slice(0, 6).join(' → ');
  const outBuf = result.binaryOutput ? (result.outputBuffer || Buffer.alloc(0)) : Buffer.from(result.code || '', 'utf8');
  const hash = sha12(outBuf);

  const card = container(BRAND.ok, (c) => {
    brandHeader(c, `${e('spark')} Deobfuscation Complete`,
      `${d.name || 'Unknown'}${d.version ? ` ${d.version}` : ''} · ${(result.stages || []).length} stages · ${((result.durationMs || 0) / 1000).toFixed(1)}s`, null);
    c.addSeparatorComponents(SEP());
    facts(c, [
      { label: 'Target', value: `${d.name || 'Unknown'}${d.version ? ` ${d.version}` : ''} (**${d.confidence ?? 0}%**)` },
      { label: 'Tier', value: TIER_LABEL[d.tier] || '◐ Partial Recovery' },
      result.layerSummary ? { label: (result.layers || []).length > 1 ? 'Layers' : 'Stack', value: clamp(result.layerSummary, 160) } : null,
      result.readability ? { label: 'Readability', value: `**${result.readability.score}/100** (${result.readability.grade})` } : null,
      verifiedFact(result.verification),
      { label: 'Output', value: `${fmtSizeDelta(result.originalSize, result.recoveredSize)}${hash ? ` · \`${hash}\`` : ''}` },
      { label: 'Engine', value: result.engine?.version ? prettyEngine(result.engine.version) : 'core' },
      { label: 'Input', value: `${clamp(filename || result.codeName || 'file', 54)}${sourceUrl ? ' (link)' : ''}` },
      sourceUrl ? { label: 'Source', value: clamp(sourceUrl, 120) } : null,
    ]);
    if (result.partialNote) {
      c.addSeparatorComponents(SEP());
      c.addTextDisplayComponents(T(`-# **Note** · ${clamp(result.partialNote, 500)}`));
    }

    if (result.binaryOutput) {
      const binBuf = outBuf;
      const outName = safeAttachmentName(result.codeName, 'unpacked.bin');
      if (binBuf.length <= MAX_DISCORD_ATTACHMENT) {
        files.push(new AttachmentBuilder(binBuf, { name: outName }));
        c.addSeparatorComponents(SEP());
        c.addTextDisplayComponents(T('**Binary Artifact** — attached below (text pastes cannot carry executables).'));
        c.addFileComponents(new FileBuilder().setURL(`attachment://${outName}`));
      } else {
        files.push(new AttachmentBuilder(binBuf.subarray(0, SAFE_TRUNC_SLICE), { name: outName }));
        c.addSeparatorComponents(SEP());
        c.addTextDisplayComponents(T(`**Binary Artifact** (${fmtBytes(binBuf.length)}) — exceeds Discord 8 MB limit; attached first 7.9 MB.`));
        c.addFileComponents(new FileBuilder().setURL(`attachment://${outName}`));
      }
    } else if (result.code) {
      c.addSeparatorComponents(SEP());
      addPasteButtons(c, paste, 'Open on Pastefy');
      const budget = Math.max(220, Math.min(1200, v2TextBudgetLeft(c) - 180));
      const { text: preview, truncated } = previewSnippet(result.code, budget, 12, paste);
      const lang = codeLangFromName(result.codeName || filename);
      c.addTextDisplayComponents(T(`**Preview**${truncated ? ' *(excerpt)*' : ''}\n\`\`\`${lang}\n${clamp(preview, budget)}\n\`\`\``));
      attachOutputFile(c, files, outBuf, result.codeName || 'deobfuscated.lua', paste);
      c.addTextDisplayComponents(T(`-# ${stageTrail ? `${stageTrail} · ` : ''}audit recovered output with \`.scan\``));
    }
  });
  return v2([card], { files });
}

// ---- failure ----------------------------------------------------------------

export function failureReply(result, prefix) {
  const d = result?.detected || {};
  const card = container(BRAND.warn, (c) => {
    brandHeader(c, `${e('drop')} Recovery Incomplete`,
      `${d.name || 'Unknown'}${d.version ? ` ${d.version}` : ''}${d.confidence ? ` · ${d.confidence}% match` : ''}`, null);
    c.addSeparatorComponents(SEP());
    c.addTextDisplayComponents(T(clamp(result?.note || 'No recoverable source was extracted from this build.', 700)));
    if (result?.stages?.length) {
      const recent = result.stages.slice(-8);
      const omitted = result.stages.length - recent.length;
      c.addSeparatorComponents(SEP());
      c.addTextDisplayComponents(T([
        `**Pipeline Trace**${omitted > 0 ? ` (last ${recent.length} of ${result.stages.length})` : ''}`,
        ...recent.map((s) => `· \`${s.name}\`${s.detail ? ` — ${clamp(s.detail, 80)}` : ''}`),
      ].join('\n')));
    }
    c.addSeparatorComponents(SEP());
    c.addTextDisplayComponents(T([
      '**Next Steps**',
      `1. Ensure input is the complete original payload (not a snippet or archive).`,
      `2. Inspect signature with \`${prefix}detect\`, or trace behavior via \`${prefix}l\`.`,
      `3. View targeted lifters in \`${prefix}families\`.`,
    ].join('\n')));
  });
  return v2([card]);
}

// ---- errors / small replies -------------------------------------------------

export function errorReply(title, message, { ephemeral = false } = {}) {
  const card = container(BRAND.err, (c) => {
    brandHeader(c, `${e('rose')} ${clamp(title, 100)}`, 'Request could not be completed', null);
    c.addSeparatorComponents(SEP());
    c.addTextDisplayComponents(T(clamp(message, 1500)));
  });
  return v2([card], { ephemeral });
}

export function cooldownReply(remainingMs) {
  const card = container(BRAND.warn, (c) => {
    brandHeader(c, '◷ Cooldown Active', 'Rate limit', null);
    c.addSeparatorComponents(SEP());
    c.addTextDisplayComponents(T(`Try again in **${Math.ceil(remainingMs / 1000)}s**.`));
  });
  return v2([card], { ephemeral: true });
}

export function pongReply({ wsPing, uptimeS, engine, version, guilds }) {
  const card = container(BRAND.ok, (c) => {
    brandHeader(c, `${e('spark')} System Online`, 'All subsystems cozy & nominal', null);
    c.addSeparatorComponents(SEP());
    facts(c, [
      { label: 'Gateway', value: `**${Math.round(wsPing || 0)} ms**` },
      { label: 'Uptime', value: fmtUptime(uptimeS || 0) },
      { label: 'Engine', value: engine?.available ? prettyEngine(engine.version) : 'initializing…' },
      { label: 'Version', value: `v${version || '1.0.0'}` },
      guilds != null ? { label: 'Guilds', value: String(guilds) } : null,
    ]);
  });
  return v2([card]);
}

export function inviteReply(url) {
  const card = container(BRAND.color, (c) => {
    brandHeader(c, `${e('heart')} Invite Lucid Deobf`, 'Minimal permissions · prefix & slash ready', null);
    c.addSeparatorComponents(SEP());
    c.addTextDisplayComponents(T('-# Permissions: Send Messages · Attach Files · Read Message History'));
    c.addActionRowComponents(linkRow([{ label: 'Add to Server', url }]));
  });
  return v2([card]);
}

// ---- stats ------------------------------------------------------------------

export function statsReply({ version, uptimeS, engine, jobs, guilds, memoryMb, discordReady, pingMs, owner, dbInfo = null, allTime = null }) {
  const rate = jobs.total > 0 ? Math.round((jobs.ok / jobs.total) * 100) : null;
  const dbLine = dbInfo?.enabled
    ? `Neon · ${dbInfo.connected ? 'connected' : 'connecting…'}${allTime ? ` (${allTime.ok}/${allTime.total} all-time)` : ''}`
    : 'not configured';
  const card = container(BRAND.color, (c) => {
    brandHeader(c, `${e('gear')} System Telemetry`, `v${version} · ${discordReady ? 'gateway connected' : 'connecting'}`, null);
    c.addSeparatorComponents(SEP());
    facts(c, [
      { label: 'Jobs', value: `**${jobs.ok}** ok · ${jobs.fail} fail · ${jobs.total} total` },
      { label: 'Success Rate', value: rate == null ? '—' : `**${rate}%**` },
      { label: 'Database', value: dbLine },
      { label: 'Uptime', value: fmtUptime(uptimeS) },
      { label: 'Engine', value: engine?.available ? prettyEngine(engine.version) : 'initializing…' },
      { label: 'Latency', value: `${Math.round(pingMs || 0)} ms` },
      guilds != null ? { label: 'Guilds', value: String(guilds) } : null,
      { label: 'Memory', value: `${(memoryMb || 0).toFixed(0)} MB` },
      owner ? { label: 'Owner', value: `<@${owner}>` } : null,
    ]);
  });
  return v2([card]);
}

// ---- owner ------------------------------------------------------------------

export function ownerOnlyReply(cmdName) {
  const card = container(BRAND.err, (c) => {
    brandHeader(c, `${e('rose')} Access Restricted`, 'Owner only · attempt logged', null);
    c.addSeparatorComponents(SEP());
    c.addTextDisplayComponents(T(`\`${cmdName}\` is restricted to the bot owner.\n-# This event has been recorded.`));
  });
  return v2([card], { ephemeral: true });
}

/** Blacklist enforcement block. */
export function blockedReply(kind) {
  const card = container(BRAND.err, (c) => {
    brandHeader(c, `${e('rose')} Access Blocked`, 'Blacklisted', null);
    c.addSeparatorComponents(SEP());
    c.addTextDisplayComponents(T(`This ${kind} is blocked from invoking commands.`));
  });
  return v2([card], { ephemeral: true });
}

/** Per-guild controls set from the owner dashboard. */
export function guildOffReply(title, detail) {
  const card = container(BRAND.warn, (c) => {
    brandHeader(c, `${e('drop')} ${clamp(title, 80)}`, 'Disabled for this server', null);
    c.addSeparatorComponents(SEP());
    c.addTextDisplayComponents(T(clamp(String(detail), 500)));
  });
  return v2([card], { ephemeral: true });
}

/** L2 pin rejections. */
export function pinReply({ locked, retryMs = 0, remaining = 0 }) {
  const card = container(BRAND.err, (c) => {
    brandHeader(c, locked ? `${e('rose')} Locked Out` : `${e('mug')} PIN Required`, 'Protection Layer 2', null);
    c.addSeparatorComponents(SEP());
    c.addTextDisplayComponents(T(locked
      ? `Too many invalid attempts — locked for **${Math.ceil(retryMs / 60_000)} min**.`
      : `A valid **PIN** is required for privileged commands.\n-# ${remaining} attempt(s) remaining before lockout.`));
  });
  return v2([card], { ephemeral: true });
}

/** L4 danger rate limit. */
export function dangerLimitedReply(reason) {
  const card = container(BRAND.warn, (c) => {
    brandHeader(c, '◷ Privileged Cooldown', 'Protection Layer 4', null);
    c.addSeparatorComponents(SEP());
    c.addTextDisplayComponents(T(clamp(String(reason), 400)));
  });
  return v2([card], { ephemeral: true });
}

/** L3 confirm cancelled/timeout. */
export function cancelledReply() {
  const card = container(BRAND.warn, (c) => {
    brandHeader(c, '○ Action Cancelled', 'No changes made', null);
    c.addSeparatorComponents(SEP());
    c.addTextDisplayComponents(T('Confirmation was not completed — nothing was executed.'));
  });
  return v2([card], { ephemeral: false });
}

/** .history — the user's recent deobf jobs from the Neon DB. */
export async function historyReply(userId) {
  const { describe, historyFor } = await import('./db.js');
  const d = describe();
  if (!d.enabled) {
    const card = container(BRAND.warn, (c) => {
      brandHeader(c, '◷ History Unavailable', 'Database not configured', null);
      c.addSeparatorComponents(SEP());
      c.addTextDisplayComponents(T('-# Job history requires `DATABASE_URL` to be configured on this host.'));
    });
    return v2([card], { ephemeral: true });
  }
  const rows = await historyFor(userId, 10);
  const card = container(BRAND.color, (c) => {
    brandHeader(c, `${e('cookie')} Job History`, rows.length ? `${rows.length} recent job(s)` : 'No recorded jobs', null);
    c.addSeparatorComponents(SEP());
    c.addTextDisplayComponents(T(rows.length
      ? rows.map((r) => {
        const at = r.created_at ? new Date(r.created_at).toISOString().replace('T', ' ').slice(0, 16) : '?';
        const fam = r.family || 'unknown';
        const pct = Number.isFinite(r.confidence) ? ` · ${r.confidence}%` : '';
        const link = r.paste_url ? ` — [Open Paste](${r.paste_url})` : '';
        return `${r.success ? '✓' : '!'} **${fam}**${pct} · \`${at} UTC\`${link}`;
      }).join('\n')
      : `-# No jobs recorded yet. Run \`.deobf\` on any script to start.`));
  });
  return v2([card], { ephemeral: true });
}

/** .owner panel — command list + live layer status. */
export function ownerPanelReply(prefix, { pinSet, db: dbInfo, danger }) {
  const rows = [
    '**Control**',
    `\`${prefix}eval\` \`<code>\` — sandboxed JS evaluation`,
    `\`${prefix}exec\` \`<cmd>\` — host shell execution`,
    `\`${prefix}restart\` · \`${prefix}shutdown\` — service lifecycle`,
    '',
    '**Server & Data**',
    `\`${prefix}db\` \`<sql | status>\` — database console`,
    `\`${prefix}setprefix\` \`<prefix | reset>\` — per-guild command prefix (default \`.\`)`,
    `\`${prefix}blacklist\` \`add|remove|list <id>\` — access control`,
    `\`${prefix}broadcast\` \`<text>\` · \`${prefix}dm\` \`<userId> <text>\` — messaging`,
    '',
    '**Telemetry & Ops**',
    `\`${prefix}activity\` \`<type> <text>\` · \`${prefix}setstatus\` \`<text>\` — presence`,
    `\`${prefix}env\` · \`${prefix}logs\` · \`${prefix}servers\` · \`${prefix}leave\` · \`${prefix}owner audit\``,
  ];
  const layers = [
    `**L1 Identity** · locked to <@${CONFIG.ownerId}>`,
    `**L2 PIN** · ${pinSet ? '✓ armed (3 failures → 15m lock)' : '○ inactive'}`,
    `**L3 Confirm** · single-use confirmation button (30s)`,
    `**L4 Rate Limit** · ${danger ? `${danger.capPerHour}/h · ${Math.round(danger.cooldownMs / 1000)}s cooldown · used ${danger.usedThisHour}` : '—'}`,
    `**L5 Audit** · ${dbInfo?.enabled ? `✓ Neon DB (${dbInfo.connected ? 'connected' : 'connecting…'}) + DM alerts` : '◐ console + DM alerts'}`,
  ];
  const card = container(BRAND.color, (c) => {
    brandHeader(c, `${e('gear')} Owner Control Panel`, 'Privileged operations · 5-layer protection active', null);
    c.addSeparatorComponents(SEP());
    c.addTextDisplayComponents(T(rows.join('\n')));
    c.addSeparatorComponents(SEP());
    c.addTextDisplayComponents(T(layers.join('\n')));
  });
  return v2([card], { ephemeral: true });
}

/** Owner tool output (eval / exec) — fenced, capped. */
export function ownerOutputReply({ title, ok = true, input, output, meta }) {
  const card = container(ok ? BRAND.color : BRAND.err, (c) => {
    brandHeader(c, `${ok ? e('spark') : e('rose')} ${clamp(title, 80)}`, ok ? 'Execution succeeded' : 'Execution failed', null);
    if (input) {
      c.addSeparatorComponents(SEP());
      c.addTextDisplayComponents(T(`**Input**\n\`\`\`\n${clamp(input, 900)}\n\`\`\``));
    }
    c.addSeparatorComponents(SEP());
    c.addTextDisplayComponents(T(`**Output**\n\`\`\`\n${clamp(output || '(no output)', 1800)}\n\`\`\``));
    if (meta?.length) {
      c.addTextDisplayComponents(T(`-# ${meta.map(clamp).join(' · ')}`));
    }
  });
  return v2([card], { ephemeral: true });
}

export function logsReply(lines) {
  const card = container(BRAND.color, (c) => {
    brandHeader(c, `${e('cloud')} Runtime Logs`, `${lines.length} lines · newest last`, null);
    c.addSeparatorComponents(SEP());
    c.addTextDisplayComponents(T(`\`\`\`\n${clamp(lines.join('\n') || '(no logs recorded)', 3400)}\n\`\`\``));
  });
  return v2([card], { ephemeral: true });
}

export function serversReply(guilds) {
  const rows = guilds.map((g) => `· **${clamp(g.name, 40)}** — ${g.memberCount ?? '?'} members · \`${g.id}\``);
  const card = container(BRAND.color, (c) => {
    brandHeader(c, `${e('leaf')} Connected Servers`, `${guilds.length} guild(s)`, null);
    c.addSeparatorComponents(SEP());
    c.addTextDisplayComponents(T(clamp(rows.join('\n') || '-# Not connected to any guilds.', 3400)));
  });
  return v2([card], { ephemeral: true });
}

export function statusSetReply(text) {
  const card = container(BRAND.ok, (c) => {
    brandHeader(c, `${e('spark')} Presence Updated`, 'Active now', null);
    c.addSeparatorComponents(SEP());
    c.addTextDisplayComponents(T(`**Watching** · ${clamp(text, 120)}`));
  });
  return v2([card], { ephemeral: true });
}

/** .setprefix success card — old → new, live on the next message. */
export function setPrefixReply(oldPrefix, newPrefix, isReset) {
  const card = container(BRAND.ok, (c) => {
    brandHeader(c, `${e('spark')} ${isReset ? 'Prefix Reset' : 'Prefix Updated'}`, 'Active immediately in this server', null);
    c.addSeparatorComponents(SEP());
    facts(c, [
      { label: 'Previous', value: `\`${oldPrefix}\`` },
      { label: 'Current', value: `\`${newPrefix}\`${isReset ? ' (default)' : ''}` },
    ]);
    c.addTextDisplayComponents(T(`-# Example: \`${newPrefix}deobf\` · slash commands remain unchanged.`));
  });
  return v2([card], { ephemeral: true });
}

// ---- obf (Xfuscator) ------------------------------------------------------------

const XF_LAYERS = {
  v3: 'VM virtualizer · fused MAC key schedule · anti-skid heartbeat',
  v1: 'per-byte XOR stream packer',
  v2: 'position-mixed keys · integrity MAC',
  'v2.1': 'position-mixed keys · integrity MAC · junk-byte interleave',
};

/** .obf success card — Xfuscator build delivered as paste + file. */
export function obfReply({ version, code, filename, sizeIn, sizeOut, paste, sourceUrl }) {
  const files = [];
  const card = container(BRAND.color, (c) => {
    brandHeader(c, `${e('spark')} Xfuscator Complete`, `Build ${version} · self-decoding runtime`, null);
    c.addSeparatorComponents(SEP());
    facts(c, [
      { label: 'Profile', value: `**${version}** · ${XF_LAYERS[version] || 'packer'}` },
      { label: 'Input', value: `${clamp(filename || 'file', 60)} · ${fmtBytes(sizeIn)}${sourceUrl ? ' (link)' : ''}` },
      { label: 'Output', value: `${fmtBytes(sizeOut)} Lua` },
      { label: 'Target', value: 'Lua 5.1–5.4 & Luau executors (self-contained loader)' },
      { label: 'Integrity', value: version === 'v1' ? 'strict key decode' : version === 'v3' ? 'fused key-schedule tamper poison · load() never called' : 'MAC tamper verification' },
    ]);
    c.addSeparatorComponents(SEP());
    addPasteButtons(c, paste, 'Open Paste');
    const { text: preview, truncated } = previewSnippet(code, 1000, 10, paste);
    c.addTextDisplayComponents(T(`**Preview**${truncated ? ' *(excerpt)*' : ''}\n\`\`\`lua\n${clamp(preview, 1200)}\n\`\`\``));
    const outName = safeAttachmentName(`${String(filename || 'output.lua').replace(/\.[^.]*$/, '')}.xfuscator.${version}.lua`, `xfuscator.${version}.lua`);
    attachOutputFile(c, files, Buffer.from(code, 'utf8'), outName, paste, {
      noPasteNote: '-# Pastefy unavailable — obfuscated build attached above.',
      overLimitPasteNote: '-# Exceeds Discord 8 MB limit — full build available via Pastefy.',
      overLimitTruncNote: '-# Pastefy unavailable & > 8 MB — attached first 7.9 MB.',
    });
  });
  return v2([card], { files });
}

// ---- code tools (paste / beautify / strings) ---------------------------------

export function codeToolReply({
  title, subtitle = 'done', accent = BRAND.color, factsRows = [],
  code = null, codeName = 'output.txt', paste = null, note = null, fileBuffer = null,
}) {
  const files = [];
  const card = container(accent, (c) => {
    brandHeader(c, title, subtitle, null);
    c.addSeparatorComponents(SEP());
    if (factsRows.length) facts(c, factsRows);
    if (note) {
      c.addSeparatorComponents(SEP());
      c.addTextDisplayComponents(T(clamp(note, 700)));
    }
    if (paste || code != null || fileBuffer) {
      c.addSeparatorComponents(SEP());
      addPasteButtons(c, paste, 'Open Paste');
      if (code != null) {
        const budget = Math.max(220, Math.min(1300, v2TextBudgetLeft(c) - 180));
        const { text: preview, truncated } = previewSnippet(code, budget, 14, paste);
        const lang = codeLangFromName(codeName);
        c.addTextDisplayComponents(T(`**Preview**${truncated ? ' *(excerpt)*' : ''}\n\`\`\`${lang}\n${clamp(preview, budget)}\n\`\`\``));
        attachOutputFile(c, files, Buffer.from(code, 'utf8'), codeName || 'output.txt', paste || true, { noPasteNote: null });
      } else if (fileBuffer) {
        const name = safeAttachmentName(codeName, 'output.bin');
        const buf = fileBuffer.length <= MAX_DISCORD_ATTACHMENT ? fileBuffer : fileBuffer.subarray(0, SAFE_TRUNC_SLICE);
        files.push(new AttachmentBuilder(buf, { name }));
        c.addFileComponents(new FileBuilder().setURL(`attachment://${name}`));
      }
      if (paste && paste.parts?.length > 1) {
        c.addTextDisplayComponents(T(`-# Split across ${paste.parts.length} Pastefy parts.`));
      }
    }
  });
  return v2([card], { files });
}

// ---- .get — script from behind the web (v2.32.0) ------------------------------

/** .get card — HttpGet-semantics fetch report (+ optional deobf chain handoff). */
export function getReply(meta) {
  const { url, finalUrl, bytes, sha256, fetchMode, contentType, redirects, sniff, buffer, deobfResult, deobfCodeName } = meta;
  if (deobfResult) {
    // deobf chain: hand the payload through the standard success card, with
    // the fetch facts carried in the sourceUrl note channel.
    return successReply(deobfResult, null, deobfCodeName || 'deobfuscated.lua', url,
      `fetched via .get (${fetchMode})${sniff ? ` · loader sniff: ${sniff}` : ''}`);
  }
  const files = [];
  const card = container(BRAND.info, (c) => {
    brandHeader(c, `${e('drop')} Script From Behind The Web`, clamp(finalUrl || url, 90), null);
    c.addSeparatorComponents(SEP());
    facts(c, [
      { label: 'Payload', value: `${fmtBytes(bytes)} · \`${sha256}…\`` },
      { label: 'Fetch', value: fetchMode || 'direct' },
      { label: 'Content-Type', value: contentType || 'not served' },
      ...(redirects ? [{ label: 'Redirects', value: String(redirects) }] : []),
      { label: 'Loader sniff', value: sniff || 'none — looks like plain Lua' },
    ]);
    c.addSeparatorComponents(SEP());
    c.addTextDisplayComponents(T(`-# Run \`.deobf <link>\` (or re-run \`.get <link> deobf\`) to peel this payload.`));
    if (buffer && files.length === 0) {
      attachOutputFile(c, files, buffer, 'payload.lua', null, {
        noPasteNote: '-# Pastefy unavailable — payload attached above.',
        overLimitPasteNote: '-# Payload exceeds Discord 8 MB limit — full dump in Pastefy.',
        overLimitTruncNote: '-# Pastefy unavailable & > 8 MB — attached first 7.9 MB.',
      });
    }
  });
  return v2([card], { files });
}

export { fmtBytes };
