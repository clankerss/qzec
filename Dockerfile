# qzec mint server: Node app + zcash-devtool (Zcash light wallet from the Zcash core team).

# 1) Build zcash-devtool, pinned to a known commit.
FROM rust:1-bookworm AS zdt
ARG ZDT_REPO=https://github.com/zcash/zcash-devtool
ARG ZDT_REV=9311181c2f5f1822775872f483e40bb0161e56bb
RUN apt-get update && apt-get install -y --no-install-recommends libsqlite3-dev clang pkg-config && rm -rf /var/lib/apt/lists/*
RUN git clone "$ZDT_REPO" /zdt && cd /zdt && git checkout "$ZDT_REV"
WORKDIR /zdt
RUN cargo build --release --locked && strip target/release/zcash-devtool

# 2) Build the web app and install Node dependencies.
FROM node:22-bookworm-slim AS web
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm test && npm run build && cp icon-192.png icon-512.png og.png dist/

# 3) Runtime image.
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libsqlite3-0 && rm -rf /var/lib/apt/lists/*
COPY --from=zdt /zdt/target/release/zcash-devtool /usr/local/bin/zcash-devtool
WORKDIR /app
COPY --from=web /app/node_modules ./node_modules
COPY --from=web /app/dist ./dist
COPY package.json ./
COPY src ./src
COPY server ./server
ENV NODE_ENV=production DATA_DIR=/data ZDT_BIN=/usr/local/bin/zcash-devtool NETWORK=test PORT=8080
EXPOSE 8080
CMD ["node", "server/index.js"]
