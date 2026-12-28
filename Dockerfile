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

# Bot runtime and vendored family-specific adapters.
FROM node:22-slim
# The dedicated Luraph v15 recovery bridge invokes Python 3. Without it the
# probe silently disables the working offline devirtualizer in production and
# the request falls through to slow generic engines until the global timeout.
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production \
    PYTHON_BIN=python3

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund --ignore-scripts
COPY . .
RUN node scripts/patch-fengari-luau.mjs
COPY --from=engine-builder /build/engine/target/release/bypassx-deobf /app/bin/bypassx-deobf
COPY --from=luraph-vm-builder /build/luraph/src/native/target/release/luraph-deob /app/bin/luraph-deob
RUN chmod 0755 /app/bin/bypassx-deobf /app/bin/luraph-deob /app/vendor/external/2zvh-luraph/src/bin/linux-x86_64/luau /app/vendor/external/2zvh-luraph/src/bin/linux-x86_64/luau-ast \
    && /app/bin/bypassx-deobf --version \
    && /app/bin/luraph-deob --help >/dev/null \
    && test -f /app/vendor/external/2zvh-luraph/src/runtime/envlog.luau \
    && python3 --version \
    && node --input-type=module -e "import('./src/luraph15-ext.js').then(({probeExtEngine}) => { const p = probeExtEngine(); if (!p.available) { console.error(p.reason); process.exit(1); } })"
ENV ENGINE_PATH=/app/bin/bypassx-deobf

# Node/Python/Java family engines are vendored; optional .NET binaries are
# prepared best-effort by this script and do not block bot startup.
RUN node bin/prepare-external-engines.js
EXPOSE 3000
CMD ["npm", "start"]
