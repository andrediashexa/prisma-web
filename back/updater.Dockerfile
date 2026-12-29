# syntax=docker/dockerfile:1
# The updater (#103): the only image with the Docker CLI, compose, cosign and the Postgres
# client, because it is the only service given the Docker socket. No port, no shell use: its
# binary runs fixed programs with a checked version and digest.
FROM rust:1-alpine AS build
ARG CACHE_ID=prisma-web
RUN apk add --no-cache musl-dev
WORKDIR /src
COPY . .
RUN --mount=type=cache,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,id=updater-target-${CACHE_ID},target=/src/target,sharing=locked \
    cargo build --release --locked -p prisma-web-updater \
 && cp target/release/prisma-web-updater /updater

FROM docker:28-cli
LABEL org.opencontainers.image.licenses="GPL-3.0-or-later"
# cosign's release binary, checked against the sha256 its release lists (and checked again here
# when it was pinned). The CI job signs with the same version.
ARG COSIGN_VERSION=v2.6.6
ARG COSIGN_SHA256=5fa3aa8eb78b8bdb29f129ee080a7581b411fa2240e270174f8b0ce18ef78905
RUN apk add --no-cache postgresql17-client \
 && wget -qO /usr/local/bin/cosign "https://github.com/sigstore/cosign/releases/download/${COSIGN_VERSION}/cosign-linux-amd64" \
 && echo "${COSIGN_SHA256}  /usr/local/bin/cosign" | sha256sum -c - \
 && chmod 0755 /usr/local/bin/cosign
COPY --from=build /updater /usr/local/bin/prisma-web-updater
# Alive while it looks at the spool: its heartbeat is less than 30 s old.
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD test $(( $(date +%s) - $(stat -c %Y /run/prisma-web-updater/heartbeat) )) -lt 30
ENTRYPOINT ["/usr/local/bin/prisma-web-updater"]
