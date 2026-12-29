/**
 * Lucid Deobf Bot — interactive picker dispatcher (button interactions).
 *
 * Wires the "Choose the obfuscator" / "Choose a Luraph version" cards
 * (src/pickers.js) to the pipeline (src/commands/deobf-core.js):
 *   • obf:<choice>  → Luraph opens the 8-block version picker; anything else
 *     forces that family and runs immediately;
 *   • ver:<block>   → runs with the pinned version (the 8 blocks);
 *   • back          → returns to the obfuscator chooser;
 *   • cancel        → cancels the pending job (with a retry hint).
 *
 * Safety properties (mirroring the owner-guard confirm gate):
 *   • only the session owner may click; strangers get an ephemeral refusal;
 *   • single-use tokens — a second click is an ephemeral "already handled";
 *   • every click is ACKed instantly (Discord 3s deadline) — the heavy run
 *     happens after the update;
 *   • TTL expiry (src/picker-sessions.js) auto-runs the job unforced, so an
 *     abandoned picker still delivers output — never-fail semantics.
 */
import { Events, MessageFlags, ContainerBuilder, TextDisplayBuilder } from 'discord.js';
import { logger } from './logger.js';
import { makeCtx } from './ctx.js';
import { getSession, takeSession, setView, onSessionExpired } from './picker-sessions.js';
import {
  parsePickerId, obfuscatorChooserReply, luraphVersionReply,
  versionBlockByKey, CHOOSER_ENGINES,
} from './pickers.js';
import { runDeobfJobWithInput } from './commands/deobf-core.js';
import { BRAND } from './replies.js';
import { e } from './cozy.js';

/** Tiny Components-V2 status card (used to ACK a click in place). */
function ackCard(md) {
  const c = new ContainerBuilder().setAccentColor(BRAND.info);
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(String(md).slice(0, 3900)));
  return { components: [c], flags: MessageFlags.IsComponentsV2 };
}

async function ephemeral(interaction, text) {
  try {
    if (interaction.deferred || interaction.replied) {
      return await interaction.followUp({ content: text, flags: MessageFlags.Ephemeral });
    }
    return await interaction.reply({ content: text, flags: MessageFlags.Ephemeral });
  } catch { /* best-effort */ }
}

export function registerInteractHandlers(client) {
  client.on(Events.InteractionCreate, async (interaction) => {
    if (!interaction.isButton()) return;
    const parsed = parsePickerId(interaction.customId);
    if (!parsed) return; // foreign button (owner confirm gate, etc.)

    const { token, action, choice } = parsed;
    const s = getSession(token);
    if (!s) {
      return ephemeral(interaction, 'That picker expired — the job already ran or was cancelled. Use `.deobf` again.');
    }
    if (s.userId && interaction.user?.id && s.userId !== interaction.user.id) {
      return ephemeral(interaction, `Only <@${s.userId}> can use this picker — run your own \`.deobf\`.`);
    }

    try {
      // ---- navigation ----------------------------------------------------
      if (action === 'back') {
        setView(token, 'obf');
        return await interaction.update(obfuscatorChooserReply({
          token, detected: s.detected, filename: s.filename, size: s.buffer.length,
          sourceUrl: s.sourceUrl, urlCount: s.urlCount,
        }));
      }
      if (action === 'cancel') {
        takeSession(token);
        return await interaction.update(ackCard(
          `❌ Cancelled — nothing ran. To retry without the picker: \`.deobf <file|link>\`, or force a family (\`.lph\`, \`.ms3\`, \`.prom\`, …).`,
        ));
      }

      // ---- engine choice ---------------------------------------------------
      let forced = null;
      let what = '';
      if (action === 'obf') {
        const eng = CHOOSER_ENGINES.find((e) => e.choice === choice);
        if (!eng) return ephemeral(interaction, 'Unknown engine choice.');
        if (eng.choice === 'luraph') {
          setView(token, 'ver');
          return await interaction.update(luraphVersionReply({
            token, detected: s.detected, filename: s.filename,
          }));
        }
        forced = { ...eng.forced };
        what = eng.label;
      } else if (action === 'ver') {
        const block = versionBlockByKey(choice);
        if (!block) return ephemeral(interaction, 'Unknown version block.');
        forced = block.pin
          ? { id: 'luraph', accept: ['luraph', 'tokrascript'], tag: 'lph', label: `Luraph ${block.label}`, version: block.pin }
          : { id: 'luraph', accept: ['luraph', 'tokrascript'], tag: 'lph', label: `Luraph ${block.label}` };
        what = `Luraph ${block.label}${block.pin ? ` — pinned ${block.pin}` : ' — auto chain'}`;
      } else {
        return ephemeral(interaction, 'Unknown picker action.');
      }

      // ---- consume + run ---------------------------------------------------
      const job = takeSession(token);
      if (!job || job.status !== 'pending') {
        return ephemeral(interaction, 'That picker was already used.');
      }
      job.status = 'running';

      // ACK the click in place (within the 3s deadline), then run heavy.
      await interaction.update(ackCard(`${e('mug')} Cozy mode: running **${what}** on \`${job.filename}\` — kick back, results land as a fresh message.`));

      const ctx = makeCtx({ interaction, client });
      ctx.userId = job.userId;
      const res = await runDeobfJobWithInput(ctx, {
        commandName: job.commandName,
        forced,
        preset: {
          buffer: job.buffer,
          filename: job.filename,
          sourceUrl: job.sourceUrl,
          note: job.note,
          skipCooldown: true, // cooldown already taken at .deobf time
          chosen: what,
        },
      });
      logger.info({ what, file: job.filename, ok: res?.ok ?? null }, 'picker: run complete');
      return res;
    } catch (e) {
      logger.error({ err: String(e?.stack || e).slice(0, 500), token }, 'picker interaction crashed');
      return ephemeral(interaction, `Picker error: ${String(e?.message || e).slice(0, 200)}`);
    }
  });

  // TTL expiry auto-run — never-fail semantics: an abandoned picker still
  // delivers output. No interaction is available at expiry time, so the job
  // runs against a minimal channel-based ctx.
  onSessionExpired(async (job) => {
    try {
      const chan = job.channelId ? await client.channels.fetch(job.channelId).catch(() => null) : null;
      if (!chan) return;
      await chan.send({
        content: `⌛ <@${job.userId}> the engine picker expired — running the **full auto pipeline** on \`${job.filename}\` instead. Results below.`,
        allowedMentions: { users: [job.userId] },
      }).catch(() => {});
      const ctx = makeCtx({ client });
      ctx.userId = job.userId;
      // Minimal channel context for the shared runner (no interaction behind it).
      ctx.message = { channel: chan, author: { id: job.userId, tag: 'picker-expiry' }, reply: (p) => chan.send(p) };
      await runDeobfJobWithInput(ctx, {
        commandName: job.commandName,
        forced: null,
        preset: {
          buffer: job.buffer,
          filename: job.filename,
          sourceUrl: job.sourceUrl,
          note: job.note,
          skipCooldown: true,
          chosen: 'auto (picker expiry)',
        },
      });
      logger.info({ file: job.filename }, 'picker: expiry auto-run complete');
    } catch (e) {
      logger.error({ err: String(e?.stack || e).slice(0, 500) }, 'picker expiry auto-run failed');
    }
  });
}
