# Compile the repository-owned Rust CLI from the same source revision as the bot.
FROM rust:1.85-slim AS engine-builder
WORKDIR /build/engine
COPY engine/Cargo.toml engine/Cargo.lock ./
COPY engine/src ./src
RUN cargo build --locked --release

# Build the full Luraph VM capture + symbolic CFG/SSA lifter (separate from the
# generic static Rust rewriter above). Its sources and patched Luau runtime are
# vendored under vendor/external/2zvh-luraph.
FROM rust:stable-bookworm AS luraph-vm-builder
WORKDIR /build/luraph
COPY vendor/external/2zvh-luraph/src/native/Cargo.toml src/native/Cargo.toml
COPY vendor/external/2zvh-luraph/src/native/Cargo.lock src/native/Cargo.lock
COPY vendor/external/2zvh-luraph/src/native/src src/native/src
COPY vendor/external/2zvh-luraph/src/resources src/resources
WORKDIR /build/luraph/src/native
RUN cargo build --locked --release

# Build the jte Lua/Luau bytecode decompiler CLI (research/jte-lua-decompiler).
# src/jte-lift.js runs it on captured/lifted bytecode; src/luraph-flat.js feeds
# it the Luau v14 chunk lifted from flat Luraph containers.
FROM rust:stable-bookworm AS jte-builder
WORKDIR /build/jte
COPY research/jte-lua-decompiler/lua-decompiler-ast ./lua-decompiler-ast
WORKDIR /build/jte/lua-decompiler-ast
RUN cargo build --locked --release -p cli

# Supply the framework-dependent .NET 8 runtime required by the vendored
# MoonSec V3 devirtualizer (MoonsecDeobfuscator.dll) and the prebuilt .NET
# family engines. Without it the MoonSec V3 lane is skipped at runtime and
# every sample falls through to the generic static peel.
FROM mcr.microsoft.com/dotnet/runtime:8.0-bookworm-slim AS dotnet-runtime

# Bot runtime and vendored family-specific adapters.
FROM node:22-bookworm-slim
# Python drives the Luraph v15 recovery bridge + MoonSec/V2 engines; Java runs
# unluac.jar (PSU/77fuscator decompilation and the Linux MoonSec V3 decompiler
# fallback). libicu72/libssl3 are the native dependencies of the copied .NET 8
# runtime on Debian bookworm.
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 default-jre-headless ca-certificates tar libicu72 libssl3 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=dotnet-runtime /usr/share/dotnet /usr/share/dotnet
RUN ln -sf /usr/share/dotnet/dotnet /usr/bin/dotnet
WORKDIR /app
ENV NODE_ENV=production \
    PYTHON_BIN=python3 \
    DOTNET_ROOT=/usr/share/dotnet \
    DOTNET_ROLL_FORWARD=LatestMajor

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund --ignore-scripts
COPY . .
RUN node scripts/patch-fengari-luau.mjs
COPY --from=engine-builder /build/engine/target/release/bypassx-deobf /app/bin/bypassx-deobf
COPY --from=luraph-vm-builder /build/luraph/src/native/target/release/luraph-deob /app/bin/luraph-deob
COPY --from=jte-builder /build/jte/lua-decompiler-ast/target/release/cli /app/bin/jte
RUN chmod 0755 /app/bin/bypassx-deobf /app/bin/luraph-deob /app/bin/jte /app/vendor/external/2zvh-luraph/src/bin/linux-x86_64/luau /app/vendor/external/2zvh-luraph/src/bin/linux-x86_64/luau-ast \
    /app/vendor/external/rex-deob/engines/moonsec/lua/lua5.1 \
    && /app/bin/bypassx-deobf --version \
    && /app/bin/jte --help >/dev/null \
    && /app/bin/luraph-deob --help >/dev/null \
    && test -f /app/vendor/external/2zvh-luraph/src/runtime/envlog.luau \
    && python3 --version \
    && java -version \
    && dotnet --list-runtimes \
    && dotnet /app/vendor/external/rex-deob/engines/moonsec/bin/MoonsecDeobfuscator.dll --help >/dev/null \
    && dotnet /app/vendor/external/rex-deob/engines/moonsec/bin/MoonsecDeobfuscator.dll -dev -i /app/test/fixtures/moonsec-v3-sample.lua -o /tmp/moonsec-smoke.luac >/dev/null \
    && java -jar /app/vendor/external/rex-deob/engines/moonsec/unluac.jar --nodebug /tmp/moonsec-smoke.luac > /tmp/moonsec-smoke.lua \
    && grep -q 'loadstring' /tmp/moonsec-smoke.lua \
    && rm -f /tmp/moonsec-smoke.luac /tmp/moonsec-smoke.lua \
    && node --input-type=module -e "import fs from 'node:fs'; import { liftFlatContainer } from './src/luraph-flat.js'; import { jteDecompile } from './src/jte-lift.js'; const lifted = liftFlatContainer(fs.readFileSync('/app/test/fixtures/luraph-v15.1-replica-trace-sample.lua')); const d = await jteDecompile(lifted.luac, { deobfuscate: true, flatten: true }); if (!d.ok || !/Hello, world/.test(d.code || '')) { console.error(d.note || 'flat lift smoke failed'); process.exit(1); }" \
    && node --input-type=module -e "import fs from 'node:fs'; import { probeExtEngine, runExtDeobf } from './src/luraph15-ext.js'; const p = probeExtEngine(); if (!p.available) { console.error('luraph ext probe failed:', p.reason); process.exit(1); } const r = await runExtDeobf(fs.readFileSync('test/fixtures/luraph-v15-closure-maker-sample.lua', 'utf8'), { timeoutMs: 120000, version: 'v15' }); if (!r || !/print\(\"hello\"\)/.test(r.code || '')) { console.error('luraph ext recovery smoke failed:', r && r.how); process.exit(1); }" \
    && node --input-type=module -e "import('./src/external-engines.js').then(({EXTERNAL_ENGINES, externalBlockReason}) => { const b = externalBlockReason(EXTERNAL_ENGINES.moonsec_v3); if (b) { console.error('moonsec_v3 unavailable:', b); process.exit(1); } })"
ENV ENGINE_PATH=/app/bin/bypassx-deobf

# Node/Python/Java family engines are vendored; optional .NET binaries are
# prepared best-effort by this script and do not block bot startup.
RUN node bin/prepare-external-engines.js
EXPOSE 3000
CMD ["npm", "start"]
