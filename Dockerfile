# Compile the repository-owned Rust CLI from the same source revision as the bot.
FROM rust:1.85-slim AS engine-builder
WORKDIR /build/engine
COPY engine/Cargo.toml engine/Cargo.lock ./
COPY engine/src ./src
RUN cargo build --locked --release

# Bot runtime and vendored family-specific adapters.
FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund --ignore-scripts
COPY . .
RUN node scripts/patch-fengari-luau.mjs
COPY --from=engine-builder /build/engine/target/release/bypassx-deobf /app/bin/bypassx-deobf
RUN chmod 0755 /app/bin/bypassx-deobf && /app/bin/bypassx-deobf --version
ENV ENGINE_PATH=/app/bin/bypassx-deobf

# Node/Python/Java family engines are vendored; optional .NET binaries are
# prepared best-effort by this script and do not block bot startup.
RUN node bin/prepare-external-engines.js
EXPOSE 3000
CMD ["npm", "start"]
