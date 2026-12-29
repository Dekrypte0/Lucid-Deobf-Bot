# Lucid Deobf Bot

**The best Discord bot for deobfuscating code.** Send an obfuscated file or a link — get back clean, readable source via [Pastefy](https://pastefy.app), with the obfuscator auto-detected and a **confidence percentage** shown for every guess.

Powered by the repo-owned BypassX Rust engine (`engine/`, v0.1.0 static Lua/Luau rewrites) through a CLI adapter, plus webcrack for JavaScript and the vendored upstream engines listed below. The 0.12.0/64-crate engine source is not vendored; pyArmor/py decompile are unavailable until a 0.12.0 build is restored.

---

## Highlights

- **Components V2 UI** — every reply is a modern Discord Components V2 card (accent-colored container, sections, separators, link buttons, inline file cards).
- **Auto-detect with confidence %** — weighted byte-signature detection across 48 services; the bot tells you *what* obfuscated the file and *how sure* it is (e.g. `Luraph v15.2 — 96%`).
- **Pure code output with one brand line** — every delivery opens with exactly one header line — `-- This File Was Deobfuscated By Lucid Deobf. discord - https://dsc.gg/luciddeobf` — followed by the deobfuscated code and nothing else. The code itself is forced through a final readable-only gate (re-indent, verify-gated) before it ships.
- **Multi-stage recovery** — targeted family peel → generic auto pipeline (packer chains included) → full 14-family Lua sweep. Fallbacks are automatic and reported in the reply embed.
- **Prefix + slash commands** — `.deobf` and `/deobf` both work everywhere.
- **Dynamic constant harvest (last tier)** — for escrow/anti-tamper VM builds the bot runs ONLY the VM's decryption init inside a jailed fengari Lua VM (no host access, no network, instruction budget + hard SIGKILL) and captures the decrypted string pool — so even "impossible" builds deliver their constants instead of nothing.
- **Honest walls** — when a build is genuinely static-proof the bot says so instead of pasting garbage back. Passthrough echo is detected and rejected.
- **Faster + smarter pipeline (v2.29.0)** — clean, already-readable Lua/JS is recognised up front and returned verbatim as "No Obfuscation Detected"; repeat uploads are served instantly from a content-addressed LRU cache (in-flight duplicates share one execution); the family sweep runs in parallel with first-real-hit cancellation; and the jailed VM lifter throttles its scan on unsupported dispatchers, stalls out spinner samples early (IronBrew 1/2, Luraph flat spinners) and harvests partial sinks on every exit path — cutting worst-case lift runs from ~30s to seconds.
- **Full requested family coverage (v2.29.0)** — dedicated commands/aliases for Luraph `v15.2` / `v15.1` / `v14.3` / `v14`, Hercules, Clyde, Ironveil, LuaObfuscator, Prometheus, Aqua, GoofyScator V11 and V10, LeakD, LuaST, Fulcrum (experimental), MoonSec V3 (.NET), 77fuscator (.NET 8) and **Unluau** — plus live **LeakD V.1.x** detection (header + discord invite outranks the Prometheus wrapper it inherits), truthful GoofyScator V11 best-effort routing (the vendored engine only accepts V10), and a **Unluau.CLI** Luau-bytecode decompiler adapter (`.unluau`, drop `Unluau.CLI(.exe)` into `deobfuscators/unluau/dist/` or set `UNLUAU_BIN`; `/health` reports whether it is present).
- **24/7 keep-alive on Render free** — web service + /health checks + 9-minute self-ping through the public URL + an independent GitHub Actions ping every 10 minutes.
- **Luraph flat-container lift + jte decompiler (v2.27.0)** — replica flat VM containers are translated straight to standard Luau v14 bytecode and decompiled to readable source by the bundled jte Rust decompiler (the Docker image builds it into `bin/jte`); MoonSec V3 detection now also scans the full buffer for watermarks outside the head/tail windows.
- **Eight upstream deobfuscator engines vendored (v2.26.0)** — MoonSec V3 (rex-deob static devirtualizer + luadec), MoonSec V2 (Python), Prometheus, Ironveil V1, 6-Pack (GoofyScator / Hercules / IronBrew2 / LuaObfuscator.com / obfuscator.io / Xhider), 77fuscator, PSU, and MoonVeil 1.4.5 — all wired into the hardened pipeline and built/published by GitHub Actions.
- **Hardened** — samples are never executed by default (pure static analysis), every engine runs in a scrubbed-env 0700 tmpdir with hard timeouts and SIGKILL, and Discord tokens never reach child processes. No vm2/isolated-vm.

## Supported services

### ⬤ Full recovery (devirtualized / unpacked)

| Service | Versions | Notes |
| --- | --- | --- |
| **Luraph** | v11 → **v15.2** (latest) | wire-toolkit: quoted-carrier, BE ascii85, per-build constant-pool decryption; v15 odSQ path; **v1.6: v15.x payload-structure parse + per-build key-carrier capture + jailed-VM pool replay**; v15.2 gets the vendored `pes-151` CFG+SSA devirtualizer first (native Rust lifter → pes → ext → jailed VM), with trace-only results delivered as honestly-labelled partials; the v15 CFG+SSA lifter resolves its `luau-ast` offline from the vendored 2zvh build, and when a layout has no closure makers its behaviour-trace fallback is labelled partial if the emulator run aborts; v14.6–v14.9 run through the vendored hybrid CFG+trace CLI (empty traces/placeholders are rejected so lanes fall through); v14 runtime-state capture is layout-agnostic (deserialized state graph + decoded payload + loadstring chunk + constant pool, plus state-materialized strings when the payload pool grammar differs); the Tokra-family instruction lift is emitted only when the build matches the recovered proto layout and opcode ISA, otherwise it is omitted with the exact reason (randomized builds are never shipped a fabricated lift) |
| **MoonSec** | V1 / V2 / V3 | V3 runs the vendored `Ryanabcraft/rex-deob` static devirtualizer + luadec decompiler (`.ms3`) and returns ordinary Lua source; V2 runs the vendored `neosnappp/moonsec-v2-deobfuscator` Python engine (`.ms2`); static-key builds recover fully, and the escrow dispatcher runs inside the jailed VM as fallback (Luau shim: compound assigns + if-expressions, `math.ldexp`/`frexp`, full Luau bit32, exploit-probe globals read nil) — the newest anti-dump builds still poison their pool |
| **IronBrew** | 1 (Aztup Brew) & 2 | IronBrew2 = full devirt; IronBrew3 (v0.235 / v0.248) is detected and gets engine sweep + jailed harvest + static peel (no working vendored IR parser — rex `ib3` misses real corpus builds, so it is not wired) |
| **Prometheus** | latest, incl. **VMify** | AST + VM pipeline + vendored `nestedexpression/Prometheus-Deobfuscator` (`.prom`) |
| **Hercules** | V2.x (latest) | full devirt + vendored .NET 8 Hercules engine (`.hcs`); falls back to the pure-Python `deobfhercules` static decompiler when the .NET artifact is not prepared |
| **PSU** | 4.x / 5.x | vendored `nestedexpression/PSU-Deobfuscator` static devirtualizer + unluac 5.1 (`.psu`; needs Java); 4.x/5.x banners both detected |
| **obfuscator.io** | v4.x latest | webcrack + vendored static JS deobfuscator (`.obfio`) |
| **pyArmor** | v6 / v7 / v8 / **v9-pro** | not supported by the bundled 0.1.0 engine (no pyarmor/py decompile); point `ENGINE_URL` at a 0.12.0 engine build to restore this row |
| **UPX** | 3.x–5.x | packer chains via engine auto; unpacked binary returns as a Discord attachment |
| luau bytecode, SLua, WeAreDevs | latest | engine families |

### ◐ Partial recovery / best-effort (detected + attempted)

| Service | Versions | Status |
| --- | --- | --- |
| **MoonVeil** | v1.4.4 / 1.4.5 → 2.0.26 (latest) | vendored `prostone4/Moonveil-1.4.5-Deobfuscator` (.NET 10; opt-in with `EXTERNAL_DYNAMIC=1`; bundled `luau` auto-resolved onto the engine's PATH), static envelope peel (v2.24.0 port), jailed harvest |
| **77fuscator** | v0.4.7 → 0.6.1 (latest) | vendored `Bytecoded1337/77fuscatorDeobfuscator` (.NET 8 + luadec/unluac, `.77`); recovers a Lua 5.1 chunk and decompiles it even where `unluac.jar` crashes on renamed globals; auto pipeline + dynamic harvest |
| **Xhider** | latest | vendored .NET 8 Xhider devirtualizer (`.xh`); MoonSec-style VM |
| **GoofyScator** | V10 (vendored devirtualizer) / **V11+** (best-effort) | V10 runs the vendored 6-Pack devirtualizer (opt-in `EXTERNAL_DYNAMIC=1` + Lua runtime) + jailed harvest with executor-mock env; V11+ builds are reclassified to `goofyscator_v11` and routed to the honest best-effort lane (jailed harvest + static peel) because the vendored engine only accepts V10 layouts |
| **LeakD** | V.1.x (calibrated on V.1.0.7) | branded header + discord invite outrank the Prometheus-lineage wrapper it inherits; the Prostone AST+VM pipeline folds/lifts the wrapper first (constant folding + hidden-constant resolution, syntax-verified partial lift), falling back to jailed VM harvest (decrypted chunks/strings) + static peel, `.leakd` forces the family, output is always labelled partial |
| **Aqua** | unverified builds | no verified public signature or dedicated devirtualizer confirmed yet → forced-routing-only (`.aqua`, zero auto-detect indicators) through engine peel + jailed VM harvest + static peel, honestly labelled partial |
| **Unluau** | Luau bytecode (RSB1 containers / raw chunks) | bytecode decompiler adapter (`.unluau`): drop `Unluau.CLI(.exe)` or the `Unluau.CLI.dll` build into `deobfuscators/unluau/dist/` (gitignored — see `deobfuscators/unluau/README.md`) or set `UNLUAU_BIN` / `UNLUAU_CLI`; immediate calls on function literals are parenthesized so output parses. Without the binary the raw bytecode is delivered honestly as a binary artifact. `/health` exposes `unluau.available` |
| **Fulcrum (experimental)** | polsec.net builds | `.fulcrum` force command + static CFF/SSA deobfuscator (`vendor/fulcrum`, Python 3); falls back to harvest/static peel |
| **LuaST** / **Hercules** / **Clyde** / **Ironveil** / **LuaObfuscator** / **Prometheus** / **MoonSec V3 (.NET)** / **77fuscator (.NET 8)** | full-name commands + short aliases | `.luast` / `.hercules` (`.hcs`) / `.clyde` / `.ironveil` (`.iv`) / `.luaobfuscator` (`.lo`) / `.prometheus` (`.prom`) / `.moonsec_v3` (`.ms3`) / `.77fuscator` (`.77`) pin the same families through the vendored/ported engines |
| **Ironveil** | V1 (vendored static engine, v2.24.0) / latest | V1 builds fully recovered by the vendored `nestedexpression/IronveilV1` engine (`.iv`); newer builds detected + harvested |
| **25ms** | branded builds | detected; routes into VM peelers |
| **Clyde** (v2.24.0 static VM inverter), **Prostone** (v2.24.0 vendored AST+VM pipeline), **LuaObfuscator.com** (v2.24.0 reconstruction + 6-Pack static engine, `.lo`; VM-mode prelude without banner also detected), **LPS** (Prometheus-lineage, payload marker detection) | latest | dedicated commands / ported lifters — auto route + fallback |

*The bot never pretends: if a build keeps its keys at runtime, you get a clear explanation, not fake output.*

## Commands

| Prefix | Slash | What it does |
| --- | --- | --- |
| `.deobf` | `/deobf file:` `/deobf link:` | Detect + deobfuscate an attached file or linked file → Pastefy link (+ inline preview for small outputs) |
| `.obf [v1\|v2\|v2.1]` | `/obf file:` `/obf link:` `/obf version:` | **Xfuscator** — our own obfuscator: XOR-stream packer with per-byte keys, junk-byte interleave (v2.1) and integrity MAC |
| `.detect` | `/detect file:` `/detect link:` | Detection report only: confidence bar, evidence, runner-up candidates |
| `.beautify` | `/beautify file:` `/beautify link:` | Reformat messy/minified code — no deobfuscation |
| `.strings` | `/strings file:` `/strings link:` | Extract the string table — quick recon of what the file hides |
| `.paste` | `/paste file:` `/paste text:` | Upload any text/file to Pastefy (large content auto-split into parts) |
| `.stats` | `/stats` | Jobs served, success rate, uptime, engine build, database status |
| `.history` | `/history` | Your last deobfuscation jobs (requires the database) |
| `.families` | `/families` | Full support table with version ranges and recovery tiers |
| `.help` | `/help` | Overview |
| `.ping` | `/ping` | Latency |
| `.invite` | `/invite` | Add the bot to your server |

**Per-service force commands** (prefix + slash, generated from `src/service-catalog.js`, 38 entries):
`.l` · `.prom` · `.ms3` · `.ms2` · `.lph` · `.tokra` · `.clyde` · `.psu` · `.ib2` · `.hcs` · `.lo` · `.mv` · `.iv` · `.77` · `.goofy` · `.xh` · `.obfio` · `.luast` · `.prostone` — plus the v2.29.0 full-name aliases and new families: `.luraph_v15_2` · `.luraph_v15_1` · `.luraph_v14_3` · `.luraph_v14` · `.hercules` · `.ironveil` · `.luaobfuscator` · `.prometheus` · `.aqua` · `.goofyscator_v11` · `.goofyscator_v10` · `.leakd` · `.fulcrum` · `.moonsec_v3` · `.77fuscator` · `.unluau`. Each forces the pipeline onto that family even when auto-detection is unsure; Luraph version commands also pin the version (so bannerless builds hit their dedicated lane). Run `.families` for the full table.

**Owner-only** (locked to `OWNER_ID`, default `1134757298733064203` — hidden from `.help` on purpose; run `.owner` for the live control panel):

| Prefix | Slash | What it does |
| --- | --- | --- |
| `.eval` | `/eval code:` | Evaluate JavaScript in a jailed sandbox running in a **secret-free child process** (no require/process/network, 5 s vm cap, 12 s hard kill) |
| `.exec` | `/exec command:` | Host shell (bash, 90 s default, long output auto-pasted) |
| `.restart` / `.shutdown` | same | Restart / stop the service (Render reboots it) |
| `.db` | `/db sql:` | Raw SQL on the Neon database, or `.db status` |
| `.blacklist` | `/blacklist action:` | Block abusive users/servers everywhere (stored in the DB) |
| `.setprefix` | `/setprefix prefix:` | Set the per-server command prefix (1-8 chars, default `.`; `reset` restores it) — owner-only |
| `.broadcast` | `/broadcast message:` | Message every server (skips blacklisted ones) |
| `.dm` | `/dm user_id: text:` | Direct-message any user |
| `.activity` | `/activity type: text:` | Change presence (playing/listening/watching/competing/clear) |
| `.env` | `/env` | Which environment variables are set — values always masked |
| `.owner` | `/owner` | Control panel: all owner commands + protection-layer status; `/owner audit` for the audit trail |
| `.servers` / `.leave` | same | List servers / leave one |
| `.setstatus` | `/setstatus text:` | Change the bot presence |
| `.logs` | `/logs count:` | Tail the in-process log ring buffer |

### Owner protection — 5 layers on every dangerous command

Dangerous commands (`eval`, `exec`, `restart`, `shutdown`, `db`, `broadcast`,
`dm`, `leave`) pass through `src/owner-guard.js` before anything runs:

1. **L1 identity** — exact user-id match against `OWNER_ID`. No roles, no
   permissions, no server-admin shortcuts, no prefix/suffix spoofing.
2. **L2 PIN** — set `OWNER_PIN` and dangerous commands additionally need it
   (prefix: first argument · slash: the `pin` option). Three wrong tries lock
   the sender out for 15 minutes.
3. **L3 confirm** — the command posts a single-use **⚠ Confirm** danger
   button (30 s expiry). Only the owner's click counts; anyone else who taps
   it is told off and the gate stays armed. Confirming executes; the buttons
   are then swapped for a ✅ Confirmed / 🚫 Cancelled verdict line.
4. **L4 rate limit** — one dangerous op at a time, 10 s cooldown, max 12 per
   hour (`DANGER_COOLDOWN_S`, `DANGER_MAX_PER_HOUR`, `CONFIRM_TIMEOUT_S`).
5. **L5 audit** — every attempt, allowed **or** denied (and which layer fired),
   lands in the `owner_audit` table + the log ring; denial attempts DM the
   owner instantly.

Layer 0: owner commands are never listed in public help.

### RCE hardening — why the bot cannot be exploited into running code

- The deobf engine is **static analysis only** — samples are never executed.
- Engine/child spawns go through `spawnHardened`: env **allowlist** (all
  tokens/secrets stripped — `DISCORD_TOKEN`, `PASTEFY_TOKEN`, `GITHUB_TOKEN`,
  `DATABASE_URL` never reach a child), isolated 0700 tmpdir, no-network env,
  hard SIGKILL timeout, output caps, parent-death kill.
- `.eval` adds two more walls: an **empty-host-object vm sandbox** (no
  constructor chains to climb) inside a **disposable child process** — even a
  hypothetical vm escape finds an empty environment with zero secrets.
- Link fetching is SSRF-hardened (per-hop DNS checks, metadata IPs blocked,
  https upgrade, scheme allowlist, size caps).
- The web server serves only static `/health` + `/ping` + a status page — no
  dynamic input, hardened timeouts, 400 on malformed requests.
- Blacklisted users/servers are refused every public command before dispatch.

### Owner dashboard — one secret URL (v1.5.0, redesigned v2.3.0)

The bot serves a full control panel at **`/dash/<DASHBOARD_TOKEN>`** — the URL
itself is the credential:

- `DASHBOARD_TOKEN` is a long random string. Set it in the Render dashboard
  (recommended, stable across deploys) or leave it unset and the bot generates
  a 192-bit token at boot, prints it **once** in the private Render log
  (`dashboard: ready — private URL path`) and stores it in `var/dash-token`.
  Since v2.3.0 the token is **mirrored into the database** (`dashboard_state`
  table), so the saved URL keeps working across Render redeploys even though
  the container filesystem is ephemeral.
- **It is never leaked:** no link, ping, or mention anywhere in Discord
  messages, the status page, `/health`, robots.txt (which blocks everything),
  the README, or the repo. Wrong guesses return an identical 404, are
  timing-safe-compared, brute-force-blocked per IP (8 tries → 15 min), sent
  `noindex`/`no-store`/`DENY`-framing headers, and never cached. Since v2.3.0
  a **correct token is lockout-immune** — presenting the right URL always
  gets in and clears that IP's lockout (the owner can never lock themselves
  out), and the **Reset rate limits** tool clears cooldowns, API buckets and
  lockouts on demand.

What's on it (v2.3.0 mission-control UI — sidebar layout, 7 tabs, 25+ tools,
no external assets, mobile responsive):

- **Overview** — bot/engine/database/gateway/host status cards, jobs this
  boot, all-time DB counters, memory + load, guild totals, protection status.
- **Power tools** — a shared code input (paste or URL, optional family hint)
  feeding the analyzers, plus 14 tool cards: **deobfuscate** (full pipeline
  from the browser), **detect**, **beautify**, **extract strings**, jailed
  **eval**, **host shell**, **broadcast**, **DM user**, **set presence**,
  **ID lookup** (guild/user/channel + blacklist state), **invite generator**,
  **engine rebuild**, **reset rate limits**, **restart/shutdown** (two-step
  confirm). Every output has copy + download.
- **Guilds** — every server with **name, member count, id, join date, icon**
  and full per-guild control: disable the bot there entirely, turn `deobf`
  or `detect` on/off, set a **custom prefix** per server, send a message to
  any channel, leave the server (all enforced at dispatch, owner bypasses).
- **Database** — raw Neon **SQL runner** with `status` shortcut, **JSON
  backup** download (all tables), **recent jobs** history viewer, and the
  **blacklist** manager.
- **Logs** — live tail of the in-process log ring with optional 5s auto-refresh.
- **Audit** — every owner action from Discord **and** the dashboard.
- **Bot commands** — the full command registry with owner/danger chips.

Every dashboard mutation lands in the `owner_audit` table as
`user_id = dashboard`. The served client script is parse-checked by
`test/dashboard.js` (the v2.0 dashboard shipped a dead script — that class of
breakage can't pass CI again).

### Database — Neon Postgres (free tier)

The bot works fully without a database; set **`DATABASE_URL`** (Neon
connection string, e.g. `postgresql://…@ep-…-pooler…neon.tech/neondb?sslmode=require`)
to unlock persistence. The schema bootstraps itself on first boot:

- `deobf_history` — every deobf/detect job → `.history`, `.stats` all-time counters
- `owner_audit` — the 5-layer audit trail → `.owner audit`
- `blacklist` — global user/server blocks, enforced at dispatch (30 s cache)
- `guild_settings` — **per-guild controls from the dashboard** (60 s cache)
- `bot_stats` — all-time success counters

**Free-tier overload protection** (the DB must never be the bottleneck):
max 2 concurrent queries with a bounded 16-deep queue (overflow fails soft),
a **circuit breaker** (5 consecutive failures → 5-minute cool-down where all
calls return instantly without touching Neon), **coalesced stat writes**
(buffered in memory, one batched UPSERT every 30 s), and short-TTL caches on
every read path (blacklist 30 s, guild settings 60 s, dashboard state 15 s).
If Neon is unreachable the bot logs a warning and keeps working — every DB
failure is isolated. `npm i` pulls `pg` automatically.

`.deobf` accepts the file attached to your message **or** as a reply to a message containing one. It also accepts **links** — paste any of these after the command:

- `pastefy.app/<id>` — Pastefy pastes (fetched via the API)
- `github.com/u/r/blob/…` / `/raw/…` — GitHub files (private repos work when the server has `GITHUB_TOKEN`)
- `gist.github.com/u/<id>` — gists (first file)
- `pastebin.com/<id>` — Pastebin (rewritten to `/raw/`)
- `discord.com/channels/…/<message>` — Discord message links: I read the message's first attachment (or its text)
- any direct URL to the raw obfuscated file

Every redirect hop is DNS-checked and private/reserved/metadata addresses (127/8, 10/8, 169.254/16 including cloud metadata, …) are blocked — the link fetcher is SSRF-hardened like the rest of the pipeline. Size limit 10 MB (configurable). Results arrive as a Components V2 card with **paste + raw buttons**, an inline preview, and the recovered file attached.

### Accuracy: verified output, not promises

Every recovered file is **parsed before delivery** — Lua through a real Lua
grammar check (jailed fengari compile, Luau retried via a syntax shim) and
JavaScript through a V8 parse. When the engine returns several candidates the
pipeline **promotes the first one that actually parses**, and the success card
shows the honest result:

- `Verified: ✓ Lua syntax OK` — the delivered code parses cleanly
- `Verified: ⚠ syntax check failed — …` — rare; the best available output is still delivered, honestly labeled
- `Verified: ○ binary output — no source parser` — unpacked binaries

Large recovered files no longer fail to paste: the Pastefy client now splits
content into **multi-part pastes** (the old single-request path hit Pastefy's
~1.1 MB request limit and returned 413 — that was the "failed to paste" bug).
Chunking budgets the JSON-escaped size, splits on line boundaries, and every
part is verified fetchable.

## Quick start (self-host)

```bash
git clone https://github.com/Dekrypte0/Lucid-Deobf-Bot.git
cd Lucid-Deobf-Bot
npm install
cp .env.example .env   # fill in DISCORD_TOKEN + CLIENT_ID
npm start
```

1. Create an application at the [Discord Developer Portal](https://discord.com/developers/applications) → **Bot** → Reset Token → copy into `.env`.
2. **Enable `MESSAGE CONTENT INTENT`** on the same page (required for prefix commands).
3. Copy the **Application ID** into `CLIENT_ID` (slash commands self-register on boot; set `GUILD_ID` for instant guild-only registration while developing).
4. `npm start` downloads the small static engine once from the GitHub release, then connects.

Local testing without Discord:

```bash
npm run prepare-engine                 # fetch the Rust engine
npm run prepare-external               # fetch CI-built .NET upstream engines (best-effort)
node test/run.js path/to/obfuscated.lua        # detect + deobf + paste
node test/run.js --detect-only file.lua        # detection report only
node test/links.js                             # link support: unit + live fetch tests
node test/e2e-links.js                         # link → deobf end-to-end (needs engine)
node test/engine-legacy.js                      # 0.1.0 bot adapter + echo rejection (needs engine build)
```

## Deploy on a VPS (pm2, 24/7)

Reference deployment (Ubuntu 22.04+/Debian 12+, node ≥ 22 from apt):

```bash
apt-get install -y nodejs npm git ca-certificates cron python3 default-jre-headless
# .NET 8 runtime is required by the vendored MoonSec V3 devirtualizer and the
# prebuilt .NET family engines. Use your distro's dotnet-runtime-8.0 package or
# Microsoft's installer: curl -fsSL https://dot.net/v1/dotnet-install.sh | bash -s -- --channel 8.0 --runtime dotnet
apt-get install -y dotnet-runtime-8.0
git clone https://github.com/Dekrypte0/Lucid-Deobf-Bot.git /opt/lucid-deobf
cd /opt/lucid-deobf && npm ci --omit=dev && node bin/prepare-engine.js
cp .env.example .env && nano .env      # DISCORD_TOKEN + CLIENT_ID (+ DATABASE_URL optional)
npm i -g pm2
pm2 start src/index.js --name lucid-deobf --time --max-memory-restart 900M
pm2 save && (crontab -l; echo '@reboot pm2 resurrect') | crontab -
```

Without the .NET 8 runtime (or Java, which `unluac.jar` uses when `luadec` is
not available) the MoonSec V3 lane reports unavailable and the bot would deliver
the generic static-peel fallback instead of decompiled source.

The keep-alive HTTP server listens on `PORT` (default 3000) and answers `/health`; the self-ping layer is Render-specific and disables itself when `PUBLIC_URL` is unset.

## Deploy on Render (free tier, 24/7)

This repo ships a [Blueprint](render.yaml): **Render → New → Blueprint** → pick the repo → fill `DISCORD_TOKEN` / `CLIENT_ID` / `PUBLIC_URL` → deploy. It runs as a **free web service** (`node bin/prepare-engine.js && node bin/prepare-external-engines.js && node src/index.js`) whose keep-alive HTTP server answers Render health checks.

Render free services sleep after 15 idle minutes — three layers prevent that:

1. **Self-ping** — every 9 min the service hits its own `PUBLIC_URL/health` through the public load balancer (localhost pings don't count for Render's idle timer).
2. **GitHub Actions** — [.github/workflows/keepalive.yml](.github/workflows/keepalive.yml) pings `/health` every 10 min (set the repo secret `KEEPALIVE_URL` to your service URL).
3. **/health** — live status JSON (discord state, engine version, job counters) also rendered as a human status page at `/`.

## Configuration

| Env | Default | Meaning |
| --- | --- | --- |
| `DISCORD_TOKEN` | — | **required** bot token |
| `CLIENT_ID` | — | **required for slash/invite** application id |
| `GUILD_ID` | — | instant slash registration to one guild (dev) |
| `PREFIX` | `.` | prefix-command prefix (per-server override via `.setprefix`, bot owner only) |
| `PASTEFY_TOKEN` | anonymous | Pastefy API key (free at pastefy.app/apikeys) |
| `PASTEFY_EXPIRE_DAYS` | `30` | paste expiry (0 = never) |
| `ENGINE_URL` | release asset | engine `.gz` download URL |
| `ENGINE_PATH` | — | use a local engine binary instead |
| `EXTERNAL_ENGINES_URL` | `external-engines-v1` release | CI-built .NET upstream engine archive |
| `EXTERNAL_BIN_DIR` | `var/external-bin` | where prebuilt upstream binaries are unpacked |
| `EXTERNAL_DYNAMIC` | unset (off) | enable upstream engines that probe a VM in a Lua/Luau interpreter (MoonVeil 1.4.5 with the bundled Luau auto-detected, GoofyScator) |
| `UNLUAU_BIN` / `UNLUAU_CLI` | — | explicit Unluau.CLI binary (`.exe` or `.dll`); otherwise looked up in `deobfuscators/unluau/dist/`, `vendor/external/unluau/`, `bin/` |
| `MAX_UPLOAD_MB` | `10` | attachment cap |
| `ENGINE_TIMEOUT_S` | `180` | per-run wall clock |

## How detection works

Every service carries weighted byte-level indicators (version headers, VM macros, runtime markers, identifier floods, binary magics) scanned over the first 256 KB + last 64 KB. Scores blend absolute evidence strength with the gap to the runner-up, so a version-header hit reads 90–99% while a lone heuristic stays 35–60%. Version strings are extracted straight from headers (`Luraph Obfuscator v15.1`, `MoonVeil 2.0.26`, `77fuscator 0.6.1`, …). Calibrated against the public [terrorlua/obfuscator-samples](https://github.com/terrorlua/obfuscator-samples) corpus (Luraph v1→v15.2, MoonVeil, 77fuscator, MoonSec, IronBrew 1/2/3, PSU 4.x/5.x, Boronide, Hercules, Prometheus, LPS, SynapseXen, wYnFuscate, LuaObfuscator.com including VM prelude).

## Architecture

```
Discord (discord.js v14, Components V2 UI)
  ├── prefix + slash command layer          src/commands, src/index.js
  ├── V2 reply builders                     src/replies.js     (containers, sections, buttons, file cards)
  ├── detection  (weighted signatures)      src/detect.js
  ├── pipeline   (routing + retries)        src/pipeline.js
  │     ├── Rust engine bridge              src/engine.js      (lua peel / auto / pyarmor / py decompile)
  │     ├── upstream external engines       src/external-engines.js (vendor/external/, hardened child)
  │     ├── vendored static lifters         src/ported.js + src/ported-worker.cjs (OmniDBF)
  │     ├── webcrack worker (isolated)      src/webcrack-worker.js (obfuscator.io, JS)
  │     ├── dynamic constant harvest        src/harvest.js + src/harvester-worker.js (jailed fengari VM)
  │     ├── Unluau bytecode decompiler      src/unluau.js      (drop-in Unluau.CLI for RSB1 / raw Luau chunks)
  │     ├── clean-input + result cache      src/clean-input.js + src/result-cache.js (v2.29.0 fast paths)
  │     ├── Luau → Lua shim                 src/luau-shim.js   (compound-assign rewrite)
  │     └── post-process (pure output)      src/postprocess.js
  ├── Pastefy delivery                      src/pastefy.js
  ├── keep-alive HTTP server                src/keepalive.js   (/health, status page, self-ping)
  └── hardening                             src/security.js    (env scrub, tmpdir, timeouts, SIGKILL)
```

The engine binary is fetched at boot from the repo's GitHub Release — no Rust toolchain needed to run the bot.

## External deobfuscator engines (v2.26.0)

All eight upstream engine repositories live in [`vendor/external/`](vendor/external/README.md)
and are wired into `src/pipeline.js` through the hardened `src/external-engines.js`
bridge (scrubbed env, isolated 0700 workdir, hard timeout, SIGKILL, no tokens):

| Upstream repository | Family / commands | Runtime |
| --- | --- | --- |
| [`Ryanabcraft/rex-deob`](https://github.com/Ryanabcraft/rex-deob) | MoonSec V3 — `.ms3` | .NET 8 + luadec / unluac / decom.lua |
| [`neosnappp/moonsec-v2-deobfuscator`](https://github.com/neosnappp/moonsec-v2-deobfuscator) | MoonSec V2 — `.ms2` | Python 3 |
| [`nestedexpression/Prometheus-Deobfuscator`](https://github.com/nestedexpression/Prometheus-Deobfuscator) | Prometheus — `.prom` | Node.js (ported bridge) |
| [`nestedexpression/IronveilV1`](https://github.com/nestedexpression/IronveilV1) | Ironveil V1 — `.iv` | Node.js (ported bridge) |
| [`nestedexpression/lua-deobfuscators`](https://github.com/nestedexpression/lua-deobfuscators) | GoofyScator `.goofy`, Hercules `.hcs`, IronBrew2 `.ib2`, LuaObfuscator.com `.lo`, obfuscator.io `.obfio`, Xhider `.xh` | Node.js + .NET 8 |
| [`Bytecoded1337/77fuscatorDeobfuscator`](https://github.com/Bytecoded1337/77fuscatorDeobfuscator) | 77fuscator - `.77` | .NET 8 + bundled luadec (fallback: Java `unluac.jar` / Lua 5.1 `decom.lua`) |
| [`nestedexpression/PSU-Deobfuscator`](https://github.com/nestedexpression/PSU-Deobfuscator) | PSU — `.psu` | Node.js + Java (`unluac.jar`) |
| [`prostone4/Moonveil-1.4.5-Deobfuscator`](https://github.com/prostone4/Moonveil-1.4.5-Deobfuscator) | MoonVeil 1.4.5 / 2.x — `.mv` | .NET 10 + bundled `luau` (opt-in, `EXTERNAL_DYNAMIC=1`) |

[`.github/workflows/build-external-engines.yml`](.github/workflows/build-external-engines.yml)
builds the .NET engines on GitHub-hosted runners (Linux + Windows) and publishes
self-contained binaries on the `external-engines-v1` release;
`bin/prepare-external-engines.js` unpacks them into `var/external-bin/` at deploy
time (run `npm run prepare-external` manually to prefetch). Pure Node/Python
engines need only their runtime on PATH. Unavailable engines fail cleanly and
fall through to the Rust engine, vendored static lifters, jailed harvest and
static peel — no crashes, no walls.

## Credits & prior art

Built standing on excellent open-source work:

- [webcrack](https://github.com/j4k0xb/webcrack) — the obfuscator.io killer
- [Svenskithesource/PyArmor-Unpacker](https://github.com/Svenskithesource/PyArmor-Unpacker) & [Lil-House/Pyarmor-Static-Unpack-1shot](https://github.com/Lil-House/Pyarmor-Static-Unpack-1shot) — pyArmor research
- [PhoenixZeng/LuraphDeobfuscator](https://github.com/PhoenixZeng/LuraphDeobfuscator), [Lethal-Luka/IronbrewDeobfuscator](https://github.com/Lethal-Luka/IronbrewDeobfuscator), [ben-sb/obfuscator-io-deobfuscator](https://github.com/ben-sb/obfuscator-io-deobfuscator), [BlackCatOfficialytb/xhider-deobfuscator](https://github.com/BlackCatOfficialytb/xhider-deobfuscator) — technique references
- [terrorlua/obfuscator-samples](https://github.com/terrorlua/obfuscator-samples) — labeled sample corpus used for calibration
- [Ryanabcraft/rex-deob](https://github.com/Ryanabcraft/rex-deob), [neosnappp/moonsec-v2-deobfuscator](https://github.com/neosnappp/moonsec-v2-deobfuscator), [nestedexpression/Prometheus-Deobfuscator](https://github.com/nestedexpression/Prometheus-Deobfuscator), [nestedexpression/IronveilV1](https://github.com/nestedexpression/IronveilV1), [nestedexpression/lua-deobfuscators](https://github.com/nestedexpression/lua-deobfuscators), [nestedexpression/PSU-Deobfuscator](https://github.com/nestedexpression/PSU-Deobfuscator), [Bytecoded1337/77fuscatorDeobfuscator](https://github.com/Bytecoded1337/77fuscatorDeobfuscator), [prostone4/Moonveil-1.4.5-Deobfuscator](https://github.com/prostone4/Moonveil-1.4.5-Deobfuscator) — vendored upstream engines (v2.26.0)
- [upx/upx](https://github.com/upx/upx), [Pastefy](https://pastefy.app)

**What this bot adds over the OSS bots:** 48-service detection with confidence %, Luraph v11–v15.2 recovery (wire decryption + native Rust lifter + pes-151 devirtualizer), a jailed-VM dynamic constant harvester for escrow builds, pure-output policy, honest walls/partial labelling, Components V2 UX, dual prefix/slash commands, 24/7 free-tier keep-alive, and hardened sandboxing. The bundled Rust engine is the repo-owned 0.1.0 static Lua/Luau rewriter via a CLI adapter; most VM/Python/packer recovery comes from the vendored upstream engines and ported lifters.

## License

MIT — see [LICENSE](LICENSE).
