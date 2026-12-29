/**
 * Shared heavy-deobf runner — ONE code path behind .deobf AND every
 * per-service command (.lph, .ms3, .ms2, .prom, .mv, .iv, .77, .goofy, .ib2,
 * .hcs, .lo, .psu, .clyde, .luast).
 *
 * Flow (v2.7.1 semantics preserved exactly):
 *   cooldown → "@user deobfuscating Your Code (file) …" INSTANTLY →
 *   background pipeline → ✅ status flip → result card as a NEW message.
 * Every failure branch flips the status to ❌ and delivers a card — no
 * hanging paths, never-fail semantics.
 *
 * `forced` (per-service commands): { id, accept, tag, label } — pins the
 * pipeline onto the requested family (see src/service-catalog.js).
 *
 * v2.30.0 — interactive engine picker: when auto-detection comes back WEAK on
 * a Lua input and no family was forced, the job parks in a picker session
 * (src/picker-sessions.js) and the user picks the engine / Luraph version
 * block from the cards in src/pickers.js. The run resumes from
 * runDeobfJobWithInput via src/interact.js. Expiry auto-runs unforced, so the
 * job is never silently dropped.
 */
import { deobfuscate, getQueueInfo } from '../pipeline.js';
import { createPaste } from '../pastefy.js';
import { checkCooldown } from '../rate-limit.js';
import { successReply, failureReply, errorReply, cooldownReply } from '../replies.js';
import { getInputBuffer } from '../ctx.js';
import { detectService, guessLanguage } from '../detect.js';
import { obfuscatorChooserReply } from '../pickers.js';
import { createSession } from '../picker-sessions.js';
import { CONFIG } from '../config.js';
import { logger } from '../logger.js';
import { bumpJob } from '../keepalive.js';
import { describe as dbDescribe, logDeobf, stat } from '../db.js';

function recordDb(ctx, commandName, { success, family, confidence, filename, size, durationMs, pasteUrl, source }) {
  try {
    const d = dbDescribe();
    if (!d.enabled) return;
    logDeobf({
      userId: ctx.userId,
      guildId: ctx.interaction?.guildId || ctx.message?.guildId || null,
      command: commandName,
      family, confidence, success, filename, size, durationMs, pasteUrl, source,
    });
    stat('deobf_total', 1);
    if (success) stat('deobf_ok', 1);
  } catch { /* db optional */ }
}

/**
 * Weak-detection probe for the interactive picker: returns a chooser snapshot
 * or null when the job should run straight through. Exported for tests.
 */
export function weakLuaDetection(buffer) {
  if (CONFIG.interactivePicker === false) return null;
  // Tiny files (< 256 B) are smoke-test/plain-script territory — no picker.
  if (!buffer || buffer.length < 256 || buffer.length > 24 * 1024 * 1024) return null;
  let probe = null;
  try { probe = detectService(buffer); } catch { return null; }
  const lang = probe ? guessLanguage(buffer) : null;
  const isLuaish = lang === 'lua' || (lang !== 'js' && lang !== 'binary' && lang !== 'python' && lang !== 'unknown');
  if (!isLuaish) return null;
  const best = probe?.best || null;
  const weak = !best || best.confidence < 60 || (best.score ?? 0) < 45;
  if (!weak) return null;
  // Detect-only families (DTC suites, AzureVM presets) have their own flow.
  if (best && best.service?.tier === 'detect') return null;
  const head = buffer.subarray(0, 1024 * 1024).toString('latin1');
  return {
    detected: best
      ? { id: best.service?.id, name: best.service?.name, version: best.version, confidence: best.confidence, evidence: best.evidence || [] }
      : { id: 'unknown', name: 'Unknown', version: null, confidence: null, evidence: [] },
    urlCount: (head.match(/https?:\/\//g) || []).length,
  };
}

/**
 * @param ctx     command context (makeCtx shape)
 * @param opts    commandName — db/logs label ('deobf', 'ms3', …)
 *                forced      — { id, accept, tag, label, version? } | null
 */
export async function runDeobfJob(ctx, { commandName = 'deobf', forced = null } = {}) {
  const cd = checkCooldown(ctx.userId);
  if (!cd.ok) return ctx.reply(cooldownReply(cd.remainingMs));

  // v2.7.1 — instant acknowledgement, then background work. The user sees
  // "@user deobfuscating Your Code …" IMMEDIATELY; the pipeline keeps
  // running and the deobfuscated code is delivered as a follow-up message
  // the moment it is ready.
  const known = ctx.attachments.find(Boolean)?.name
    || (ctx.url ? 'link' : (ctx.attachments.referencedId ? 'replied message' : null));
  const t0 = Date.now();
  const secs = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
  const targeting = forced ? ` — targeting ${forced.label}` : '';
  const q = getQueueInfo();
  const queueHint = q.active >= q.maxConcurrent ? ` (queued #${q.queued + 1})` : '';
  const status = await ctx.statusReply(
    `<@${ctx.userId}> deobfuscating Your Code${known ? ` (\`${known}\`)` : ''}${targeting}${queueHint} …`,
  );

  let att;
  try {
    att = await getInputBuffer(ctx, { maxBytes: CONFIG.maxUploadBytes });
  } catch (e) {
    await status.update(`❌ <@${ctx.userId}> download failed (${secs()}) — details below.`);
    return ctx.send(errorReply('Download failed', String(e.message || e).slice(0, 300)));
  }
  if (att.error) {
    await status.update(`❌ <@${ctx.userId}> invalid input — details below.`);
    return ctx.send(errorReply('No input', att.error));
  }
  if (att.filename && att.filename !== known) {
    await status.update(`<@${ctx.userId}> deobfuscating Your Code (\`${att.filename}\`)${targeting}${queueHint} …`);
  }

  // v2.30.0 — weak detection + no family pin → interactive engine picker.
  // The job parks here (buffer retained, 15-min TTL); a click or the TTL
  // expiry resumes it through runDeobfJobWithInput below.
  if (!forced) {
    const weak = weakLuaDetection(att.buffer);
    if (weak) {
      const session = createSession({
        userId: ctx.userId,
        channelId: ctx.interaction?.channelId || ctx.message?.channel?.id || null,
        buffer: att.buffer,
        filename: att.filename,
        sourceUrl: att.sourceUrl || null,
        note: att.note || null,
        detected: weak.detected,
        commandName,
      });
      session.urlCount = weak.urlCount;
      logger.info({
        file: att.filename, size: att.buffer.length,
        detected: weak.detected.id, conf: weak.detected.confidence,
      }, 'deobf: weak detection — engine picker shown');
      await status.update(
        `<@${ctx.userId}> detection is feeling a little shy — no confident match yet. Pick an engine below and it'll get right on it. ☕`,
      ).catch(() => {});
      return ctx.send(obfuscatorChooserReply({
        token: session.token,
        detected: weak.detected,
        filename: att.filename,
        size: att.buffer.length,
        sourceUrl: att.sourceUrl,
        urlCount: weak.urlCount,
      }));
    }
  }

  return runDeobfJobWithInput(ctx, {
    commandName,
    forced,
    preset: {
      buffer: att.buffer,
      filename: att.filename,
      sourceUrl: att.sourceUrl || null,
      note: att.note || null,
      skipCooldown: true, // already checked at the top of runDeobfJob
      status, // reuse the v2.7.1 status placeholder — never a second one
    },
  });
}

/**
 * Pipeline body shared by the direct path, the picker buttons and the TTL
 * expiry auto-run. `preset` supplies the already-fetched input.
 */
export async function runDeobfJobWithInput(ctx, { commandName = 'deobf', forced = null, preset } = {}) {
  const { buffer: inBuffer, filename, sourceUrl, note, skipCooldown = false, chosen = null, status: existingStatus = null } = preset || {};
  if (!skipCooldown) {
    const cd = checkCooldown(ctx.userId);
    if (!cd.ok) return ctx.reply(cooldownReply(cd.remainingMs));
  }
  const att = { buffer: inBuffer, filename, sourceUrl, note };
  const t0 = Date.now();
  const secs = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
  const targeting = forced ? ` — targeting ${forced.label}` : (chosen ? ` — ${chosen}` : '');
  const q = getQueueInfo();
  const queueHint = q.active >= q.maxConcurrent ? ` (queued #${q.queued + 1})` : '';
  // v2.7.1 contract: exactly ONE status placeholder per run. The direct path
  // reuses the one runDeobfJob already posted; picker clicks / TTL expiry
  // create their own here (with the chosen engine named).
  const status = existingStatus ?? await ctx.statusReply(
    `<@${ctx.userId}> deobfuscating \`${att.filename || 'script'}\`${targeting}${queueHint} …`,
  );

  try {
    let finished = false;
    let lastStageEdit = t0;
    let pendingStage = Promise.resolve();
    const onStage = (ev) => {
      if (finished || !ev || !ev.stage) return;
      const now = Date.now();
      if (now - lastStageEdit < 1600) return;
      lastStageEdit = now;
      const stageTag = String(ev.stage).replace(/:hit$|:miss$/, '');
      pendingStage = pendingStage.then(() => {
        if (finished) return null;
        return status.update(
          `⏳ <@${ctx.userId}> deobfuscating \`${att.filename || 'script'}\` (${secs()}) — \`${stageTag}\` …`,
        ).catch(() => null);
      });
    };
    const result = await deobfuscate({
      buffer: att.buffer,
      filename: att.filename,
      forced,
      onStage,
      sourceUrl: att.sourceUrl || null,
    });
    finished = true;
    await pendingStage;
    if (!result.ok) {
      bumpJob(false);
      recordDb(ctx, commandName, {
        success: false,
        family: result.detected?.name,
        confidence: result.detected?.confidence,
        filename: att.filename,
        size: att.buffer.length,
        durationMs: result.durationMs,
        source: att.sourceUrl ? 'link' : 'upload',
      });
      logger.info({ name: att.filename, detected: result.detected?.id, cmd: commandName }, 'deobf: no recovery');
      await status.update(`❌ <@${ctx.userId}> recovery incomplete (\`${att.filename}\`, ${secs()}) — report below.`);
      return ctx.send(failureReply(result, ctx.prefix));
    }
    let paste = null;
    if (!result.binaryOutput) {
      try {
        paste = await Promise.race([
          createPaste({
            title: `Lucid Deobf — ${result.detected.name}${result.detected.version ? ` ${result.detected.version}` : ''} — ${att.filename}`,
            text: result.code,
          }),
          new Promise((_, rej) => setTimeout(() => rej(new Error('pastefy upload timed out (15s)')), 15_000)),
        ]);
      } catch (e) {
        logger.warn({ err: String(e.message || e) }, 'pastefy upload failed — delivering file attachment instead');
      }
    }
    bumpJob(true);
    recordDb(ctx, commandName, {
      success: true,
      family: result.detected?.name,
      confidence: result.detected?.confidence,
      filename: att.filename,
      size: att.buffer.length,
      durationMs: result.durationMs,
      pasteUrl: paste?.url,
      source: att.sourceUrl ? 'link' : 'upload',
    });
    logger.info({ name: att.filename, size: result.recoveredSize, paste: paste?.id || null, cmd: commandName }, 'deobf: success');
    await status.update(`✅ <@${ctx.userId}> complete (${secs()})`);
    return ctx.send(successReply(result, paste, att.filename, att.sourceUrl, att.note));
  } catch (e) {
    bumpJob(false);
    logger.error({ err: String(e?.stack || e).slice(0, 500), cmd: commandName }, 'deobf: crashed');
    await status.update(`❌ <@${ctx.userId}> unexpected error after ${secs()} — details below.`);
    return ctx.send(errorReply('Unexpected error', String(e.message || e).slice(0, 500)));
  }
}
