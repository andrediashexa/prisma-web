#!/bin/sh
# Builds a release's images, pushes them to GHCR and signs each digest with cosign, keyless,
# by the CI workflow's identity (#103). Run by CI's `images` job for a tag X.Y.Z, never by hand;
# writes images.json ({"back": "sha256:...", ...}), which goes into the GitHub release and which
# the updater checks each pulled image against. The mock is not published.
#
#   TAG=0.56.0 GH_TOKEN=... COSIGN=/path/to/cosign scripts/release-images.sh
set -eu
cd "$(dirname "$0")/.."
REPO=ghcr.io/andrediashexa/prisma-web
: "${TAG:?the tag}" "${GH_TOKEN:?a token that can write packages}" "${COSIGN:=cosign}"
echo "$TAG" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || { echo "not a release tag: $TAG" >&2; exit 1; }
[ "$TAG" = "$(cat VERSION)" ] || { echo "the tag $TAG is not VERSION ($(cat VERSION))" >&2; exit 1; }

echo "$GH_TOKEN" | docker login ghcr.io -u "${GITHUB_ACTOR:-ci}" --password-stdin
trap 'docker logout ghcr.io >/dev/null 2>&1 || true' EXIT

build() { # component context [dockerfile] [build args...]
  c=$1; ctx=$2; shift 2
  docker build --pull -t "$REPO-$c:$TAG" \
    --label org.opencontainers.image.source=https://github.com/andrediashexa/prisma-web \
    --label org.opencontainers.image.version="$TAG" \
    --label org.opencontainers.image.revision="${GITHUB_SHA:-}" \
    "$@" "$ctx"
  docker push --quiet "$REPO-$c:$TAG"
  ref=$(docker inspect --format '{{index .RepoDigests 0}}' "$REPO-$c:$TAG")
  "$COSIGN" sign --yes "$ref"
  # Not printed back through a pipe: a failure above must stop the script.
  printf '%s' "${ref#*@}" > "$DIGESTS/$c"
}

DIGESTS=$(mktemp -d)
build back back --build-arg BIN=prisma-web-server
build front front
build updater back -f back/updater.Dockerfile
printf '{"back": "%s", "front": "%s", "updater": "%s"}\n' "$(cat "$DIGESTS/back")" "$(cat "$DIGESTS/front")" "$(cat "$DIGESTS/updater")" > images.json
cat images.json
