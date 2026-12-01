#!/bin/sh
# Fetches the Prisma contract pinned in prisma-contract.lock from the repository
# andrediashexa/prismarouting, checks each file's sha256 and
# generates the structured editor's grammar from the coverage map (#91).
#
# Credentials, the first one set:
#   PRISMAROUTING_SSH_KEY  a read-only deploy key of prismarouting, the key itself (CI);
#   PRISMAROUTING_TOKEN    a token that can read prismarouting's contents;
#   GH_TOKEN, or the GitHub CLI's login;
#   none: anonymously, while prismarouting is public (it is since 2026-12).
# The files are git-ignored.
#
#   scripts/fetch-contract.sh
set -eu
cd "$(dirname "$0")/.."
REPO=andrediashexa/prismarouting
REF=$(awk '$1 == "release" { print $2 }' prisma-contract.lock)
ENTRIES=$(grep -v '^#' prisma-contract.lock | awk 'NF == 3')
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# The deploy key's sparse clone; false when GitHub refuses the key.
ssh_clone() {
  # GitHub's host key, from https://api.github.com/meta: no trust on first use.
  echo "github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl" > "$TMP/known_hosts"
  printf '%s\n' "$PRISMAROUTING_SSH_KEY" > "$TMP/key"
  chmod 600 "$TMP/key"
  export GIT_SSH_COMMAND="ssh -i $TMP/key -o IdentitiesOnly=yes -o UserKnownHostsFile=$TMP/known_hosts -o StrictHostKeyChecking=yes"
  # Called in a condition, where set -e does not hold: each failure returns.
  git clone -q --depth 1 --branch "$REF" --filter=blob:none --no-checkout "git@github.com:$REPO.git" "$TMP/repo" || {
    echo "fetch-contract: the deploy key was refused; trying without it" >&2
    return 1
  }
  for src in $(echo "$ENTRIES" | awk '{ print $1 }'); do
    git -C "$TMP/repo" show "HEAD:$src" > "$TMP/$(echo "$src" | tr / _)" || return 1
  done
}

if [ -n "${PRISMAROUTING_SSH_KEY:-}" ] && ssh_clone; then
  get() { cp "$TMP/$(echo "$1" | tr / _)" "$2"; }
else
  TOKEN=${PRISMAROUTING_TOKEN:-${GH_TOKEN:-$(gh auth token 2>/dev/null || true)}}
  if [ -n "$TOKEN" ] && curl -fs -o /dev/null -H "Authorization: Bearer $TOKEN" "https://api.github.com/repos/$REPO"; then
    get() {
      curl -fsSL -H "Authorization: Bearer $TOKEN" -H "Accept: application/vnd.github.raw" \
        "https://api.github.com/repos/$REPO/contents/$1?ref=$REF" -o "$2"
    }
  else
    # No credential, or one GitHub refuses: the public tag, if the repository is public.
    get() {
      curl -fsSL "https://raw.githubusercontent.com/$REPO/$REF/$1" -o "$2" ||
        { echo "fetch-contract: $REPO is not readable anonymously; set PRISMAROUTING_SSH_KEY or PRISMAROUTING_TOKEN" >&2; exit 2; }
    }
  fi
fi

echo "$ENTRIES" | while read -r src dst sum; do
  mkdir -p "$(dirname "$dst")"
  get "$src" "$dst.part"
  got=$(sha256sum "$dst.part" | cut -d' ' -f1)
  if [ "$got" != "$sum" ]; then
    rm -f "$dst.part"
    echo "fetch-contract: $src at $REF has sha256 $got, the lock says $sum" >&2
    exit 1
  fi
  mv "$dst.part" "$dst"
  echo "$dst ($REF) ok"
done
python3 scripts/config-grammar.py
