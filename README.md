# prisma-web

**TL;DR:** a web interface to manage **several Prisma routers** at once. It talks to each one
through the official gRPC contract (`prisma.v1`, followed up to Prisma 0.156.16) and changes the
configuration through the VTY's own model: candidate, diff, `commit check` and `commit confirmed`.
It shows dashboards and charts from the telemetry, logs who changed what, runs entirely in Docker
with IPv4 and IPv6, and updates itself from its own web interface with signed release images. The
connection to a real Prisma uses mTLS, with the certificates read from a host directory mounted
read-only.

The key words MUST, MUST NOT, SHOULD and MAY follow [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119).

| 5W2H | |
|---|---|
| **What** | For each Prisma: a dashboard (memory, per-worker dataplane load and the headroom measured on demand, link utilization, CPU history); interfaces and bundles with forms (dual stack, a WAN by DHCP or PPPoE and its lease or session, TCP MSS) and why each one dropped packets; tunnels (GRE, IPIP, WireGuard, IPsec with its certificate store) with each path's measured quality and steering by destination and DSCP; the configuration editor and every area as forms, a change applied now or at a moment the router carries out by itself; CGNAT (settings, pools, log collectors, its screens, the blocks each worker has left, the subscribers using the most ports); the BNG (PPPoE sessions, their trail, its status and configuration); routing (BGP with listen ranges and everything about each session on click, OSPF, OSPF6, IS-IS, BFD, VRRP, MPLS (LDP, the label table, RSVP-TE tunnels), layer-2 segments over VXLAN (ports, far ends and the MAC addresses heard), BGP FlowSpec (each rule, whether the dataplane enforces it and what it matched), static routes, a filterable route table, RIB/FIB summary); routing policies with counters and a policy test; the box's events and log; the System page (reboot now or at a moment, dataplane restart, upgrade); a console. The interface is in English, Portuguese and Spanish. Across them: a packet viewer that reads a .pcap or .pcapng like Wireshark, in the browser; whose content an address is and how much traffic each content took, as a donut (Google, Netflix, Meta and others, learned by itself from the ranges they publish and the prefixes they announce, tagged beside BGP peers and routes), an SD-WAN map of the fleet (every tunnel joined end to end, coloured by its measured quality, with the steering rules each path carries), a per-user widget homepage, local accounts with per-router access, a change log, and the self-update. |
| **Why** | Touching a production router through the web is only acceptable if every change is reviewed first, can undo itself, and is recorded with its author and diff. |
| **Who** | Administrators (users and router registration), operators (changes and console) and read-only users. |
| **Where** | A host with Docker that can reach the gRPC port of each Prisma. |
| **When** | Version in [`VERSION`](VERSION); history in [`CHANGELOG.md`](CHANGELOG.md). |
| **How** | Five containers, plus the simulated Prismas for development (below). Details in [`docs/architecture.md`](docs/architecture.md); installing and updating in [`docs/deploy.md`](docs/deploy.md). |
| **How much** | Measured on 2026-12-04 on the running stack (0.56.0): about 1 GB of images (updater 358 MB, postgres 297, front 239, caddy 63, back 37, mock 30) and about 120 MiB of RAM across the five containers (front 56 MiB, db 29, proxy 18, back 16, updater 2). Each Prisma costs the back one gRPC connection and one telemetry stream. |

```mermaid
flowchart LR
    U["Browser<br/>IPv4 / IPv6"] -->|":80"| P[proxy<br/>Caddy]
    P -->|"/api/*"| B[back<br/>Rust · Axum]
    P -->|"everything else"| F[front<br/>Next.js · shadcn/ui]
    B --> D[(db<br/>PostgreSQL)]
    B -->|"gRPC prisma.v1"| R1[Prisma A]
    B -->|"gRPC prisma.v1"| R2[Prisma B]
    B -.->|"mock profile"| M[prisma-mock<br/>prisma-mock-2<br/>prisma-mock-lines<br/>prisma-mock-sdwan]
    B -->|"spool: a version"| UP[updater<br/>Docker socket, no port]
    UP -->|"pull, cosign verify"| G[(ghcr.io / GitHub)]
```

| Container | What it does for you |
|---|---|
| `proxy` | The only exposed port (80, IPv4 and IPv6). Sends `/api` to the back and everything else to the front. |
| `front` | The screens. Talks only to the back, never directly to a Prisma. |
| `back` | Login, roles, change log, router registration and the gRPC bridge: queries, telemetry and configuration. |
| `updater` | prisma-web's own update (#103): the only container with the Docker socket, no port; acts only on a version a global administrator asks for in Settings > Update. |
| `db` | Users (Argon2id hash), sessions, routers, homepages and the change log. Lives on an internal network, with no published port. |
| `prisma-mock`, `prisma-mock-2`, `prisma-mock-lines`, `prisma-mock-sdwan` | Simulated Prismas that implement the whole proto, for development without hardware; `prisma-mock-lines` answers like a box before the typed configuration (Prisma 0.149.20), so the forms' line fallback is tested too; `prisma-mock-sdwan` is a branch of `prisma-mock`, the far end of its tunnels, for the SD-WAN map. |

## Starting up

The Prisma contract (its proto and API guide) lives in the repository
`andrediashexa/prismarouting` and is not committed here: fetch it first. A credential that can
read that repository is used when one is set (`PRISMAROUTING_SSH_KEY`, a read-only deploy key;
`PRISMAROUTING_TOKEN`; or the GitHub CLI's login); with none, the files are read anonymously,
which works while the repository is public. CI uses the deploy key, kept as a repository secret. Each file is checked
against the sha256 in `prisma-contract.lock`.

```bash
scripts/fetch-contract.sh       # the contract, into git-ignored paths
cp .env.example .env            # set POSTGRES_PASSWORD
docker compose up -d --build
docker compose logs back | grep -i "initial admin"   # generated admin password
```

Open `http://<ipv4>/` or `http://[<ipv6>]/`. A password change is required at the first login.

That builds the images on the host, for development. A production host runs the signed release
images by version and updates itself from Settings > Update from 0.56.0 on: see
`docs/deploy.md` (#103).

With `COMPOSE_PROFILES=mock` (the default in `.env.example`), the first mock is registered
automatically. The second one is registered under **Routers** with the address
`https://prisma-mock-2:50051`, the TLS profile `dev/mock` and the server name `prisma-api`.

Users can also sign in with their Microsoft (Entra ID) or Google account (#161): an
administrator registers the application at the provider and turns it on in Administration > Single
sign-on, as `docs/sso.md` explains. With the `mock` profile, `.env.example` points both providers
at a simulated one (`sso-mock`) for the tests; an installation MUST NOT set `SSO_GOOGLE_ISSUER` or
`SSO_MICROSOFT_AUTHORITY`.

The catalog of contents (#130) refreshes daily over HTTPS from Google's, Cloudflare's and AWS's published
ranges and from RIPEstat (the prefixes each content's autonomous systems announce). On an
installation without the Internet set `CONTENT_REFRESH=off`: the catalog then holds only the
prefixes an administrator adds.

The traffic and CGNAT charts go back up to a year, or any range typed by hand (#176): beyond the last
24 hours they read the history prisma-web stores in PostgreSQL, a row a minute per interface for
`HISTORY_MINUTE_DAYS` (7) and a row an hour for `HISTORY_HOUR_DAYS` (400): about 1.5 MB per
interface for the week of minutes and 1.3 MB per interface for a year of hours. The stored history starts on the day prisma-web is upgraded to 0.92.0, with the day
the box still holds.

Plain `http://` (gRPC without TLS) is accepted only with `PRISMA_ALLOW_PLAINTEXT=true`, which
`.env.example` sets for the simulated Prismas. A real Prisma only speaks mTLS: on an install with
real routers only, leave it unset (`false`). With it off, an `http://` router already registered
is shown offline with the reason and is never dialled (#35).

## Registering a real Prisma

The Prisma only accepts **mTLS** (`docs/prisma-api.md`, the official guide, fetched with the contract).
The API exists from **0.148.4** onwards and MUST be enabled on the device (`api enabled yes`).

1. **Put the certificates on the host**, never in the repository or the image. Each subdirectory of
   `PRISMA_TLS_DIR` (default `/etc/prisma-web`) is a **profile**, with `ca.crt` (the CA that signed
   the Prisma's certificate) and **one** client `<name>.crt` and `<name>.key` pair. The CN of the
   client certificate is the account under which prisma-web appears on the Prisma.

   ```text
   /etc/prisma-web/prisma-api/ca.crt
   /etc/prisma-web/prisma-api/prisma-web.crt
   /etc/prisma-web/prisma-api/prisma-web.key   # mode 0640, group PRISMA_TLS_GID
   ```

2. **Make sure the back can read them:** the directory is mounted read-only, and the back runs with
   the group `PRISMA_TLS_GID` (default `1000`), which MUST be the group that owns the files.
3. **Register it under Routers → Add router:** address `https://<ip>:50051` (IPv6 in square
   brackets), the profile (shown as `host/<subdirectory>`) and the name in the server certificate
   (`prisma-api` on the Prisma). **Test** shows the version and the account used. `http://` without
   TLS is only for the simulated ones.

The simulated ones: `prisma-mock` serves without TLS and `prisma-mock-2` requires mTLS like the real
one, with development certificates generated by the `dev-certs` service (`dev/…` profiles).
`prisma-mock-lines` (`http://prisma-mock-lines:50051`) has no GetConfig, SetConfig or DeleteConfig
(`MOCK_NO_TYPED=1`), like a box before Prisma 0.149.20.

## Changing the configuration

Every change, whether from the Interfaces screen or from the editor under **Configuration**, opens a
candidate on the Prisma:

1. the lines are applied as at the prompt, and a VTY refusal is shown with the line and the path;
   on a box with the typed configuration (Prisma 0.149.20 and 0.149.22) the Interfaces, CGNAT and
   Routing forms send fields instead, and the review shows the lines the box wrote for them;
2. the review shows the diff and the `commit check`;
3. the `remap`, `cutoff` and `diverge` gates require an explicit confirmation;
4. the commit SHOULD be `commit confirmed`, which is the default of 5 min: if nobody confirms in
   time, the Prisma itself undoes the change;
5. the comment carries `[prisma-web:<user>]`, so the device's audit trail knows who it was.

A candidate belongs to whoever opened it. Only the author or an admin can confirm a
`commit confirmed`. **Save for boot** (`save`) is a separate step: without it, the change lasts
until the next reboot.

## Updating prisma-web

From 0.56.0, **Settings > Update** lists the newer releases with their notes. A global
administrator starts an update with the version typed and the password again. The `updater`
checks the release and each image's cosign signature, backs up the database, swaps `back` and
`front`, and puts the previous version back if the new one does not answer within 3 minutes. The
routers are not touched; the interface is down for about a minute. The manual steps, for a host
without the web interface, are in [`docs/deploy.md`](docs/deploy.md).

## Access and auditing

| Role | Can |
|---|---|
| `admin` | Everything, including users, router registration and confirming other people's commits; a global administrator also updates prisma-web. |
| `operator` | Change the configuration, use the console and see the log. |
| `viewer` | Only view. |

These are the web roles, and they apply to every router. An administrator can change a user's
role on one router, up or down, or hide that router from them (**Users → Router access**). A
hidden router disappears for that user, change log included; administrators always see every
router, and only they register routers.

Each Prisma also gives prisma-web's account its own role (shown next to
the router); when that role is read-only, nobody can change that router through prisma-web.

- **Sessions:** an `HttpOnly` cookie with `SameSite=Strict`, and the database stores only the
  SHA-256 of the token.
- **Brute force:** 10 failures in 15 min block the IP, or the whole /64 in the case of IPv6.
- **Change log:** records logins, users, routers, each commit with its diff, confirmations, console
  commands, each update of prisma-web and its outcome (`system.update`) and the device's own
  events (`box.*`). An automatic rollback of a `commit confirmed`
  always goes into the log.

## Tests

| Suite | Command |
|---|---|
| Back (unit and mock integration) | `docker run --rm -v "$PWD/back":/src -w /src rust:1-bookworm cargo test --workspace` |
| Front (unit, lint and build) | `docker run --rm -v "$PWD/front":/w -w /w node:22-alpine sh -c "npm ci && npm test && npm run lint && npm run build"` |
| Front in a browser (Playwright), against the running stack | `E2E_USER=admin E2E_PASSWORD=… scripts/ui-tests.sh` |
| End to end, against the running stack | `E2E_USER=admin E2E_PASSWORD=… scripts/e2e.py --base http://[::1]` |
| Real Prisma, **read-only** | `E2E_USER=admin E2E_PASSWORD=… scripts/e2e.py --lab https://<ip>:50051 --lab-profile host/prisma-api` |
| Documentation and versions | `scripts/check-docs.py` |

## Licence

prisma-web is free software: you can redistribute it and/or modify it under the terms of the GNU
General Public License as published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version (#174). It is distributed in the hope that it will be
useful, but WITHOUT ANY WARRANTY; see [`LICENSE`](LICENSE) for the full text. The Prisma contract it
builds against is under the same licence, since Prisma 0.161.14.

## Supporting the project

prisma-web needs no licence key. If it is useful to you and you want to give something
back, you can buy the maintainer a coffee at <https://buymeacoffee.com/andrediashexa>. Nothing in the
product asks for it.

## Contributing

The rules for issues, branches, documentation and releases are in [`CONTRIBUTING.md`](CONTRIBUTING.md).
