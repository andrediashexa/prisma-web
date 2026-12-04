# Deploying and updating prisma-web

**TL;DR:** prisma-web runs from signed release images on GHCR, by version. From 0.56.0 an
administrator updates it from Settings > Update: the `updater` service checks the release and the
image signatures, backs up the database, swaps `back` and `front`, and rolls back if the new
version does not answer. Reaching 0.56.0 is the last update by hand. When the web interface is
down, the same steps are done by hand, as below. The keywords MUST, SHOULD and MAY are used as in
RFC 2119.

| 5W2H | |
|---|---|
| **What** | Installing from images, the one manual update to 0.56.0, the update from the web interface, and a manual update and rollback. |
| **Why** | An update used to be a shell session and a 10-minute build on the host, easy to do half-way or with no backup (#103). |
| **Who** | The host's operator (by hand); a global administrator (from the web interface). |
| **Where** | The host that runs the compose project, normally `/opt/prisma-web`. |
| **When** | At install, at each new release. |
| **How** | `docker compose` with `PRISMA_WEB_VERSION` from `/var/lib/prisma-web-updater/version.env`; the updater does the same from the web interface. |
| **How much** | About a minute of downtime for the interface and its API; the routers are not touched. A few hundred MB per version of images, and three database backups. |

## Install by images

1. Check out the repository at the release tag, so `docker-compose.yml` and `proxy/` match it:
   `git clone https://github.com/andrediashexa/prisma-web /opt/prisma-web && cd /opt/prisma-web &&
   git checkout X.Y.Z`. Another path MUST be given as `PRISMA_WEB_DIR` in `.env`: the updater mounts
   the checkout at the same path.
2. Write `.env` from `.env.example` (`POSTGRES_PASSWORD`, `ADMIN_PASSWORD`, the TLS directory).
3. Name the version and start:

   ```sh
   sudo install -d -m 0755 /var/lib/prisma-web-updater
   echo "PRISMA_WEB_VERSION=X.Y.Z" | sudo tee /var/lib/prisma-web-updater/version.env
   docker compose --env-file .env --env-file /var/lib/prisma-web-updater/version.env up -d --no-build
   ```

Each image MAY be checked by hand before it runs, as the updater checks it:

```sh
cosign verify ghcr.io/andrediashexa/prisma-web-back:X.Y.Z \
  --certificate-identity https://github.com/andrediashexa/prisma-web/.github/workflows/ci.yml@refs/tags/X.Y.Z \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

Without `version.env`, compose builds the images on the host and tags them `local-<project>`:
that is development, and the test stack.

## The last manual update: to 0.56.0

A host on 0.55.0 or older builds its images on the host. Its update to 0.56.0 is done by hand, once:

```sh
cd /opt/prisma-web
docker compose exec -T db pg_dump -U prisma --clean --if-exists prisma_web > ~/prisma-web-before-0.56.0.sql
git fetch --tags && git checkout 0.56.0
sudo install -d -m 0755 /var/lib/prisma-web-updater
echo "PRISMA_WEB_VERSION=0.56.0" | sudo tee /var/lib/prisma-web-updater/version.env
docker compose --env-file .env --env-file /var/lib/prisma-web-updater/version.env up -d --no-build
curl -s http://127.0.0.1/api/health    # {"status":"ok","version":"0.56.0"}
```

From then on the updater runs, and Settings > Update offers each newer release.

## From the web interface

```mermaid
sequenceDiagram
  autonumber
  actor A as Administrator
  participant B as back
  participant U as updater
  participant G as GitHub / GHCR
  A->>B: Settings > Update: version typed, password
  B->>U: request in the spool (a version, nothing else)
  U->>G: release exists, not a draft; images.json; cosign verify each digest
  U->>U: pg_dump to /var/lib/prisma-web-updater/backups (three kept)
  U->>G: pull back, front, updater by digest
  U->>U: version.env, compose up back front
  U->>B: /api/health until it answers the new version (180 s)
  alt not healthy
    U->>U: stop, restore the backup, previous version up
  end
  U->>U: replace itself, last
```

- Only a global administrator MAY start an update, with the version typed and the password again.
  Every request and its outcome are in the change log (`system.update`).
- Only a version newer than the one installed is offered: migrations go forward only.
- The page follows each phase through the restart, and reloads into the new version.
- The previous images stay on the host for a rollback: `docker image prune` SHOULD NOT be run
  with `-a` while an older version may be needed.

## By hand, when the web interface is down

**Update** (the updater's steps):

```sh
cd /opt/prisma-web
V=X.Y.Z
sudo install -d -m 0755 /var/lib/prisma-web-updater/backups
docker compose exec -T db pg_dump -U prisma --clean --if-exists prisma_web > /var/lib/prisma-web-updater/backups/manual-$V.sql
git fetch --tags && git checkout "$V"
for c in back front updater; do docker pull ghcr.io/andrediashexa/prisma-web-$c:$V; done
echo "PRISMA_WEB_VERSION=$V" > /var/lib/prisma-web-updater/version.env
docker compose --env-file .env --env-file /var/lib/prisma-web-updater/version.env up -d --no-build
curl -s http://127.0.0.1/api/health
```

**Rollback** to the version before, `P`, with the backup taken before the update:

```sh
cd /opt/prisma-web
P=X.Y.Z
docker compose stop back front
docker compose exec -T db psql -U prisma -d prisma_web -v ON_ERROR_STOP=1 < /var/lib/prisma-web-updater/backups/<backup>.sql
git checkout "$P"
echo "PRISMA_WEB_VERSION=$P" > /var/lib/prisma-web-updater/version.env
docker compose --env-file .env --env-file /var/lib/prisma-web-updater/version.env up -d --no-build
```

The backup MUST be the one taken before the update: the newer version's migrations are not undone
any other way.

## Not covered

- A host without internet access, or a private registry: it keeps the manual steps, with the
  images loaded by `docker load`.
- Automatic updates: not done; MAY come later, behind a setting that is off by default.
