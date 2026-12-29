# Changelog

**TL;DR:** what changed in each version of prisma-web, newest first, with the issues closed. Within
each version, behaviour changes come first, then fixes, and internal work last. Versions follow
`0.x.y` and each one has a name (see `CONTRIBUTING.md`, section 5): minor versions are published as
a release, and patch versions as a pre-release. Release names published before 2026-10-01 are in
Portuguese and are kept as published (issue #15).

| 5W2H | |
|---|---|
| **What** | The history of the releases. |
| **Why** | Whoever upgrades needs to know what changes for them, not the list of commits. |
| **Who** | Whoever operates or upgrades prisma-web. |
| **Where** | Each version has a tag `X.Y.Z` and a release `X.Y.Z - <name>` on GitHub, with the same text. |
| **When** | One entry per merge into `master`. |
| **How** | Written by hand from the issues, never generated from the commits. |
| **How much** | One section per version. |

## 0.95.4 - The sign-in hexagon lying on a side — 2026-12-29

### Changed
- The sign-in drawing is turned by 30° to a flat-top hexagon, its corners pointing left and right as in the Hexa Networks logo (#183): the lattice, the hub and the turning ring. The UI test that every link is painted now covers the level links too

## 0.95.3 - The sign-in drawing on a laptop — 2026-12-29

### Fixed
- On a 13-inch laptop the sign-in drawing did not show (#182): it was hidden below 720 pixels of height. The panel is now a column: the drawing takes whatever height the text leaves, scaled to fit, and on a short screen (under 820 pixels) the text is set smaller and the symbol, which the drawing's hub echoes, is left out. A UI test checks the drawing whole and above the text at 1288×642, 1440×900 and 2286×1225

## 0.95.2 - The hexagon's upright sides — 2026-12-29

### Fixed
- The sign-in drawing of 0.95.1 did not show its hexagon (#181): every upright link was missing, because the links were stroked with a gradient measured on each line's own box, and an upright line's box has no width, so the browser paints nothing. The links are now stroked in the drawing's own units, and the hexagon's outline is drawn a step brighter than the lattice inside it. A UI test renders the drawing and checks that every upright link is painted

## 0.95.1 - A sign-in drawing on a hexagon — 2026-12-29

### Changed
- The sign-in page's drawing has a geometry worth looking at (#180): routers on a hexagon, as the Prisma symbol, a hexagonal hub at the centre, an inner ring and an outer hexagon on one isometric lattice. Traffic runs out from the centre in turn and around the edge at one pace on every link, the corners pulse and a faint ring turns slowly; all of it stands still for reduced motion

## 0.95.0 - A finished-looking sign-in page — 2026-12-29

### Changed
- The sign-in page looks finished (#179): the form is centred in its half, its fields carry icons and the password can be shown and hidden. The panel beside it, on the kit's black, has a drawing of linked routers with traffic running along a few links (still for reduced motion), the brand green as light, the line and three things prisma-web manages. It stays decorative and shows nothing about the network before signing in; on a phone only the form shows

## 0.94.0 - Layer-2 segments over VXLAN — 2026-12-29

### Changed
- Follows Prisma 0.163.2 to 0.163.4 (#178). Routing > Segments shows the layer-2 segments over VXLAN of Prisma 0.163.3 (`segment <name>`): each segment's VNI, source, MAC limit, ports and far ends with their packets, what is configured and not in the dataplane, and on demand the MAC addresses heard and what each is behind. A router before 0.163.3 gets a note. 0.163.2 enforces IPv6 FlowSpec rules on more than prefix and port, and 0.163.4 makes a FlowSpec rate limit exact with more than one worker: a box limiting a rate by FlowSpec should be upgraded

### Fixed
- The 24-hour view of the traffic and CGNAT charts read the stored minutes instead of the router's 5-second samples, so a router registered less than a minute before showed an empty chart (#178, a regression of 0.92.0): the window's start was compared with a later "now"

### Internal
- Contract pinned at Prisma v0.163.4 (0.163.3 adds ListSegments and ListSegmentMacs); the mocks report 0.163.4 and, from 0.163.3, draw the segments from their `segment` blocks; new routes `GET /api/routers/{id}/screens/segments` and `/segments/{name}/macs`

## 0.93.0 - Cards forwarding without DPDK — 2026-12-29

### Changed
- Follows Prisma 0.163.0 and 0.163.1 (#177): a card DPDK has no driver for, or cannot start, now forwards through Linux's driver, more slowly, and the box warns. The Hardware card (Interfaces page) shows the box's warnings and marks such a card "without DPDK". 0.163.1 also makes FlowSpec match only what was asked and stops an idle box from running every worker at 100%: a box taking FlowSpec rules should be upgraded

### Internal
- Contract pinned at Prisma v0.163.1 (0.163.0 and 0.163.1 change no contract file); the mocks report 0.163.1 and, from 0.163.0, hold an onboard card on `tg3` with its warning

## 0.92.0 - Charts beyond 24 hours — 2026-12-29

### Changed
- The traffic and CGNAT charts go back up to a year, or any range typed by hand (#176): a Period menu offers 15 min, 1 h, 6 h, 24 h, 7 d, 30 d, 90 d and 1 y, and "Custom range…" takes a start and an end in your time zone. Beyond the last 24 hours the charts read the history prisma-web now stores in PostgreSQL. It keeps a row a minute per interface for 7 days (`HISTORY_MINUTE_DAYS`) and a row an hour for 400 days (`HISTORY_HOUR_DAYS`). A point over a longer step is its average, and the tooltip gives the highest sample in it. The stored history starts on the upgrade, with the day the box still holds
- `/metrics/traffic` and `/metrics/cgnat` take `minutes` up to a year, or `from` and `to`, and say where the points came from (`source`: `memory`, `minute` or `hour`)

## 0.91.0 - Single sign-on on its own page — 2026-12-29

### Changed
- Single sign-on has its own page, Administration > Single sign-on (#175), in the sidebar for a global administrator: prisma-web's address and each provider, as the card at the foot of Users had them. Users no longer shows it

## 0.90.2 - Licensed under the GPL — 2026-12-29

### Changed
- prisma-web is licensed under the GNU GPL, version 3 or later (#174), as the Prisma contract its images build against has been since Prisma 0.161.14: the repository carries `LICENSE`, the manifests name `GPL-3.0-or-later` (they said `UNLICENSED`), the images carry the `org.opencontainers.image.licenses` label, and the README has a Licence section

## 0.90.1 - A steady traffic-by-content test — 2026-12-29

### Fixed
- The UI test of traffic by content no longer fails one run in twenty (#173): the mock gives every content a weight of at least 5, so a new content no longer falls under the donut's 1% by chance, and the test expects the content's own slice or "Smaller contents" from the router's own figures

## 0.90.0 - CGNAT ports per protocol — 2026-12-29

### Changed
- Follows Prisma 0.162.13 (#172): a subscriber's block of 512 ports is now 512 of TCP and 512 of UDP, and a box reports how many of each are in use. The CGNAT page's "Subscribers using the most ports" card and the `show cgnat top` screen show TCP and UDP apart for each subscriber, and say the count is the fuller protocol's. After the upgrade, "ports in use" can drop with no change in traffic, because it is no longer the sum of the two. Boxes before 0.162.13 look as before.

### Internal
- Contract pinned at Prisma v0.162.13 (the proto changes: `TopSubscriber.ports_tcp` and `ports_udp`); the mocks report 0.162.13 and rank by the fuller protocol

## 0.89.0 - FlowSpec limits per peer — 2026-12-28

### Changed
- Follows Prisma 0.162.11 and 0.162.12 (#171): the FlowSpec page says a peer may be held to its own `maximum-rules` (a rule past it is refused by name) and that the box log records each rule enforced, refused or removed; the box log's kind filter offers FlowSpec, and the kinds the box has watched since (IPsec, DHCP, path quality, steering, PPPoE client)

### Internal
- Contract pinned at Prisma v0.162.12 (0.162.11 and 0.162.12 change no contract file); the mocks report 0.162.12, take `flowspec peer <address> maximum-rules <n>` and record FlowSpec events

## 0.88.0 - A network operations look — 2026-12-28

### Changed
- A new look (#170), approved from a mock-up: Oxanium, Hexa Networks' typeface, for the text and IBM Plex Mono for addresses and figures, both served by prisma-web itself; 4 px corners, hairline borders, no shadows, no card inside a card; green only for a state or the active tab, the main action in the kit's black
- The sidebar lists the routers, one line each with its state; a router's sections are underlined tabs under its name, BNG among them, and Routing, Policies and BNG list their pages beside them
- The dashboard's summary is one strip of figures without icons; the traffic and CGNAT charts are lines with no fill
- A card's or a page's long explanation sits behind a help mark beside its title
- The sign-in page has the form on a plain ground and the kit's black beside it, without the blurred shapes
- Light and dark themes both follow the new look

### Internal
- Geist is no longer a dependency; the UI tests of the sidebar's sub-menus (#90) now check the tabs and the side lists

## 0.87.0 - What each FlowSpec rule matched — 2026-12-28

### Changed
- Routing > FlowSpec (#169) shows, for each enforced rule, the packets and bytes it matched and the packets it dropped, as Prisma 0.162.10 counts them; a redirect to a VRF is enforced and shown as not counted, and the description says a rule is enforced only when its peer routes the destination (RFC 8955 section 6, Prisma 0.162.9) unless the peer has `validation off`

### Internal
- Contract pinned at Prisma v0.162.10 (the proto gains `counted`, `packets`, `bytes` and `dropped` on `FlowspecRule`); the mocks report 0.162.10, accept `flowspec peer <address> validation off`, refuse an unrouted rule until it, enforce the redirect in the VRF with `rt redirect import`, and count the enforced rules

## 0.86.0 - FlowSpec rate limits and markings — 2026-12-28

### Changed
- Routing > FlowSpec (#168) says the dataplane drops, rate-limits or marks with a DSCP what the accepted peers announce, and that a redirect is not enforced, as Prisma 0.162.6 and 0.162.7 do: rules by packet length, DSCP, fragment and ranges, and one rate limit or one marking, are enforced; redirect and flow label stay refused

### Internal
- Contract pinned at Prisma v0.162.8 (0.162.6 to 0.162.8 change no contract file); the mocks report 0.162.8, enforce the rate rule with a packet length and keep a redirect rule refused
- An e2e check for both verdicts

## 0.85.0 - Prisma's colours — 2026-12-28

### Changed
- The interface takes Prisma's palette from its brand kit (#167): buttons, focus rings, the active navigation, the sign-in background and the first chart series in Prisma's green `#33CC33` with black text, the dark theme on Prisma's black `#080B0A`, and neutrals toward the green instead of violet
- Green text on the light theme uses a deeper tone of the same green, readable on white (5.5:1); the other chart series are blue, violet, amber and red
- The favicon follows the system's light or dark mode: Prisma's symbol in black and green on a light system, in white and green on a dark one (an SVG that switches by itself in Chrome, Edge and Firefox, PNGs by media query elsewhere, the kit's `favicon.ico` as the last resort)

### Internal
- `--primary-ink` (`text-primary-ink`) for green text; a UI test for the colours in both themes

## 0.84.0 - Prisma's own logo — 2026-12-28

### Changed
- prisma-web shows Prisma's official mark (#166) instead of a logo of its own: the brand kit's symbol in the sidebar, its horizontal signature on the sign-in page, and its favicon. The positive version on the light theme, the negative one on the dark; the kit's images are only trimmed, never recoloured or redrawn

### Internal
- The images are in `front/src/assets/brand/`; the negative symbol is cut from the negative signature, since the kit's own negative symbol file is truncated in prismarouting
- A UI test for the symbol in both themes, the signature and the favicon

## 0.83.0 - The FlowSpec page — 2026-12-28

### Added
- Routing > FlowSpec (#165): the BGP FlowSpec rules the peers announce, each with its peer, family, components and action, its state (enforced, pending, refused or only received) and what the dataplane can do with it, or what it cannot say (packet length, DSCP, rate...). Counts by state in the title; read from Prisma's ListFlowspecRules (0.162.4), refreshed every 15 seconds, for every account
- When every rule is only received, the page says nothing is enforced and how enforcement is turned on (`flowspec interface` and `flowspec peer`, Prisma 0.162.5); a silent bgpd is said as such; a router before 0.162.4 gets a note
- The structured editor offers `flowspec interface`, `flowspec peer` and `flowspec maximum-rules` (Prisma 0.162.5) from the coverage map

### Internal
- Contract pinned at Prisma v0.162.5 (0.162.3 is documentation only); the mocks report 0.162.5, take the three `flowspec` statements and draw a peer's rules, enforced once an interface is set
- e2e checks (no rule, received, enforced and refused, a bad maximum refused, removed); a UI test for the page

## 0.82.0 - The MPLS page — 2026-12-27

### Added
- Routing > MPLS (#164): the LDP neighbours, where they were discovered and the labels bound to each prefix, the label table (who gave each label, its next hop and whether it swaps or pops), and the RSVP-TE tunnels this router is the head, a transit or the tail of, with their labels in and out. Read from Prisma's GetMpls (0.162.2) and ListRsvpTunnels (0.162.1), refreshed every 15 seconds, for every account
- A silent ldpd is said as LDP not configured, never as "no neighbour"; label 3 (implicit null) shows as "pop"; a router before 0.162.1 gets a note that MPLS needs it
- The structured editor offers `mpls traffic-eng router-id` and `mpls traffic-eng tunnel <name>` (Prisma 0.162.1) from the coverage map

### Internal
- Contract pinned at Prisma v0.162.2 (0.162.0 changes no contract); the mocks report 0.162.2 and draw LDP, the label table and the LSPs from their configuration
- e2e checks for both calls, silent and configured; a UI test for the page

## 0.81.0 - MPLS on an interface, and the router's license — 2026-12-27

### Added
- Interfaces: from Prisma 0.161.19 the form turns MPLS on for a port or bundle (`mpls`, prismarouting #733): labelled packets are let in on it, in the dataplane and on its Linux pair (#163). It is sent as a named field on a router that answers SetConfig, and as the line `mpls` or `no mpls` otherwise; older routers are not offered it
- The structured editor offers `mpls ldp` and `address-family ipv4|ipv6 labeled-unicast` (Prisma 0.161.19 and 0.161.20) from the coverage map; LDP and BGP labeled-unicast are configured there
- The router overview shows the license the router reports (`show license`, prismarouting #735), linked to its source, and its donation link. A link the router sends is shown only when it is an http(s) address

### Internal
- Contract pinned at Prisma v0.161.21 (0.161.21 changes no contract); the mocks report 0.161.21, take `mpls` on an interface and answer `show license`'s fields
- e2e checks for MPLS as a field and as a line, the new grammar and the license; a UI test for the form and the overview

## 0.80.0 - A donation link — 2026-12-27

### Added
- A "Support the project" entry in the user menu opens the maintainer's Buy Me a Coffee page in a new tab (#162), in English, Portuguese and Spanish. It is a link and nothing else: prisma-web is free software, needs no licence and asks for nothing, and the page fetches nothing from the donation site
- The repository's Sponsor button (`.github/FUNDING.yml`) and a short README section carry the same link

## 0.79.0 - Sign in with Microsoft or Google — 2026-12-27

### Added
- Single sign-on with Microsoft (Entra ID) and Google by OpenID Connect (#161). An administrator registers prisma-web at the provider and turns it on in Users > Single sign-on, with the client ID, the client secret (never sent back) and, for Microsoft, the tenant; the page shows the redirect URI to register. The sign-in page offers a button for each provider turned on.
- An account signs in as the user it was linked to, or the user with its email; users now carry an optional email, the list shows the linked accounts, and an administrator can unlink them. A provider can create users for new accounts from allowed domains, with a chosen role.
- The flow uses `state` bound to a cookie and used once, `nonce` and PKCE; the ID token's signature is checked against the provider's keys, with its issuer, audience and expiry. Microsoft is bound to one tenant (`common` is refused) and uses the tenant's sign-in name; Google needs a verified email and, with allowed domains, a Google Workspace account of them. A disabled user does not sign in; every refusal is said on the sign-in page and every attempt is in the change log.
- `docs/sso.md`: registering the application in Microsoft Entra ID and Google Cloud, and how accounts find their users.

### Internal
- `scripts/sso-mock.py` (the `sso-mock` service, `mock` profile): a simulated Microsoft and Google for the e2e and browser tests, used only when `SSO_GOOGLE_ISSUER` and `SSO_MICROSOFT_AUTHORITY` point at it.

## 0.78.6 - Prisma 0.161.18 — 2026-12-27

### Internal
- prisma-web follows Prisma 0.161.18 (#160), whose SNMP agent no longer stops the dataplane's workers on every poll; the API is unchanged. The contract is pinned at v0.161.18, and the main mock and the SD-WAN branch mock report 0.161.18.

## 0.78.5 - Prisma 0.161.17 — 2026-12-26

### Internal
- prisma-web follows Prisma 0.161.17 (#159), which changes only the router project's lab, tests and tools; the API is unchanged. The contract is pinned at v0.161.17, and the main mock and the SD-WAN branch mock report 0.161.17.

## 0.78.4 - A CPU or memory change can cost an older router its management — 2026-12-26

### Fixed
- Before committing a change to the router's CPU or memory settings, prisma-web warns when the router runs a Prisma older than 0.161.16, and asks you to acknowledge the risk before Apply (#158). On those releases such a commit, made while the dataplane runs, can hand the management card to the dataplane, and the router stops answering on it; Prisma 0.161.16 fixes it. Other changes, and routers at 0.161.16 or later, are not asked.

### Internal
- The contract is pinned at v0.161.16 (no contract change); the main mock and the SD-WAN branch mock report 0.161.16.

## 0.78.3 - Prisma 0.161.15 — 2026-12-25

### Internal
- prisma-web follows Prisma 0.161.15 (#157), which only cleans two entries of the router project's CHANGELOG; the API is unchanged. The contract is pinned at v0.161.15, and the main mock and the SD-WAN branch mock report 0.161.15.

## 0.78.2 - Prisma 0.161.14 — 2026-12-25

### Internal
- prisma-web follows Prisma 0.161.14 (#156), which licenses the router project under the GPL, version 3 or later; the API is unchanged. The contract is pinned at v0.161.14, and the main mock and the SD-WAN branch mock report 0.161.14.

## 0.78.1 - A ring needs a save — 2026-12-25

### Fixed
- After committing a card ring or the third-party SFP+ setting, prisma-web asks to save the configuration for boot, with a Save for boot button (#155). These settings only apply at the next boot, and a boot loads the saved configuration: a ring committed and not saved was lost, as Prisma 0.161.13 found on the first production router. The cards now say the setting takes effect "once saved for boot". Nothing is saved without the click.

### Internal
- The contract is pinned at v0.161.13 (no contract change); the main mock and the SD-WAN branch mock report 0.161.13.

## 0.78.0 - Card rings — 2026-12-25

### Added
- The rings of the dataplane card can be seen and set (#154), following Prisma 0.161.12. The router's Interfaces page has a "Card rings" card: how many packets the card holds as they arrive (RX) and as they leave (TX), as configured or the card's default; a field for each that stages the change for review and commit, like any other; and what the router says about its cards - their limits and the rings configured. The router refuses a figure its card does not take and says what it takes; the change takes effect at the next boot.

### Internal
- The contract is pinned at v0.161.12 (the coverage map gains `rx-ring` and `tx-ring`, so the configuration editor offers them). The main mock and the SD-WAN branch mock report 0.161.12, take the rings with an ixgbe card's rule and list them on `show system hardware`.

## 0.77.12 - Prisma 0.161.11 — 2026-12-24

### Internal
- prisma-web follows Prisma 0.161.11 (#153), which lets the router's tuner set the TX ring of the dataplane card and splits its wiki in three languages; the API is unchanged. The contract is pinned at v0.161.11, and the main mock and the SD-WAN branch mock report 0.161.11.

## 0.77.11 - Prisma 0.161.10 — 2026-12-24

### Internal
- prisma-web follows Prisma 0.161.10 (#152), which changes only the router project's wiki and its tests; the API is unchanged. The contract is pinned at v0.161.10, and the main mock and the SD-WAN branch mock report 0.161.10.

## 0.77.10 - Prisma 0.161.9 — 2026-12-23

### Internal
- prisma-web follows Prisma 0.161.9 (#151), which changes only the router project's wiki and its tests; the API is unchanged. The contract is pinned at v0.161.9, and the main mock and the SD-WAN branch mock report 0.161.9.

## 0.77.9 - Prisma 0.161.8 — 2026-12-23

### Internal
- prisma-web follows Prisma 0.161.8 (#150), which changes only the router project's wiki; the API is unchanged. The contract is pinned at v0.161.8, and the main mock and the SD-WAN branch mock report 0.161.8.

## 0.77.8 - Prisma 0.161.7 — 2026-12-23

### Internal
- prisma-web follows Prisma 0.161.7 (#149), which changes only a wiki tool of the router project; the API is unchanged. The contract is pinned at v0.161.7, and the main mock and the SD-WAN branch mock report 0.161.7.

## 0.77.7 - Prisma 0.161.6 — 2026-12-23

### Internal
- prisma-web follows Prisma 0.161.6 (#148), which changes only the router project's README; the API is unchanged. The contract is pinned at v0.161.6, and the main mock and the SD-WAN branch mock report 0.161.6.

## 0.77.6 - Prisma 0.161.5 — 2026-12-23

### Internal
- prisma-web follows Prisma 0.161.5 (#147), which lets the router's tuner set the RX ring of the dataplane card; the API is unchanged. The contract is pinned at v0.161.5, and the main mock and the SD-WAN branch mock report 0.161.5.

## 0.77.5 - Prisma 0.161.4 — 2026-12-22

### Changed
- prisma-web follows Prisma 0.161.4 (#146): the router now keeps the prefix sets of traffic by content and puts them back after a dataplane restart or a reboot. prisma-web no longer pushes the catalog again when the router already holds it, so a router that just came back is not loaded with tens of thousands of prefixes once more.

### Internal
- The contract is pinned at v0.161.4; the main mock and the SD-WAN branch mock report 0.161.4 and keep the sets across a dataplane restart from it (#146).

## 0.77.4 - Counting by content without holding the router — 2026-12-22

### Fixed
- Counting traffic by content no longer makes a router read "offline, timed out" (#145). On the first production box the catalog's 26,248 prefixes were refused, and pushed again every minute with a 10-second deadline; the router answers prisma-web's calls one at a time, so its status reads timed out behind the push. Now the router reads busy, with its last figures, while the sets load; a push may take two minutes; a failed one waits 15 minutes before the next, doubled each time up to 6 hours, and the card says why and when; the failure is in the server's log; and sets the router loaded after prisma-web stopped waiting are taken as loaded, not pushed again.

## 0.77.3 - Prisma 0.161.3 — 2026-12-20

### Changed
- prisma-web follows Prisma 0.161.3 (#144). The API is the same as 0.161.2; the release changes only what Prisma's repository and installation medium carry, nothing a router does.

### Internal
- The contract is pinned at v0.161.3, and the main mock and the SD-WAN branch mock report 0.161.3 (#144).

## 0.77.2 - Prisma 0.161.2 — 2026-12-20

### Changed
- prisma-web follows Prisma 0.161.2 (#143). The API is the same as 0.161.1; the release changes only Prisma's own build, nothing a router does.

### Internal
- The contract is pinned at v0.161.2, and the main mock and the SD-WAN branch mock report 0.161.2 (#143).

## 0.77.1 - Prisma 0.161.1 — 2026-12-20

### Changed
- prisma-web follows Prisma 0.161.1 (#142). The API is the same as 0.161.0; inside the router a TCP segment shorter than its header is refused instead of read past its end, which could set a session's TCP state from an earlier packet's bytes.

### Internal
- The contract is pinned at v0.161.1, and the main mock and the SD-WAN branch mock report 0.161.1 (#142).

## 0.77.0 - Traffic by content — 2026-12-19

### Added
- Traffic by content (#141, Prisma 0.161.0): a donut of what Google, Netflix, Meta and every content of the catalog took - downloads or uploads, over the last hour, day or week - with the identified traffic in its middle and what no content holds as "Other". On a router's dashboard, for the fleet on the Contents page, and as a home-page widget. Counting is off until an administrator turns it on for a router: prisma-web then loads the catalog into the router's dataplane as named prefix sets, and the router counts the bytes of each, before the CGNAT, with nothing about a subscriber. prisma-web reads the counters every minute, keeps a week in 5-minute buckets, pushes the sets again when the catalog changes or the router lost them (a dataplane restart), and clears them when counting is turned off. Turning it on or off is in the change log.

## 0.76.0 - Capture a subscriber's packets — 2026-12-19

### Added
- Capture one subscriber's packets from prisma-web (#140, Prisma 0.161.0): the router's new Capture page takes an inside address, a PPPoE login or a public address and port (prisma-web finds the subscriber on the router), a protocol and a port, how long and how many packets; it shows the capture running and why it ended; then a table per port of the subscriber's, said plainly - both ways, reached from outside first, only received, only sent - and opens the packets in the packet viewer right there, or downloads the .pcap. What the subscriber's own machine would see: the upload before the CGNAT and the download after it, headers only, IPv4. An administrator's, one at a time, at most 120 s and 200,000 packets, refused when the router is too busy; every start, stop, download and delete is in the change log.

### Changed
- prisma-web follows Prisma 0.161.0 (#140), which also counts traffic by named set of prefixes, the content donut's source in the next release.

### Internal
- The contract is pinned at v0.161.0; the main mock and the SD-WAN branch mock report 0.161.0 and answer the capture and the prefix sets with made-up packets and counters, lost on a dataplane restart (#140).

## 0.75.3 - Prisma 0.160.6, and the traffic after a dataplane restart — 2026-12-19

### Fixed
- The traffic chart no longer goes flat after a router's dataplane restarts (#139). The router's telemetry stream, held open by prisma-web, kept reading the dataplane that had stopped; Prisma 0.160.6 fixes it on the box, and prisma-web now takes the stream again as soon as it sees the dataplane started again, so a router on an older Prisma is covered too.

### Changed
- prisma-web follows Prisma 0.160.6 (#139). The API is the same as 0.160.5.

### Internal
- The contract is pinned at v0.160.6, and the main mock and the SD-WAN branch mock report 0.160.6 (#139).

## 0.75.2 - Prisma 0.160.5 — 2026-12-19

### Changed
- prisma-web follows Prisma 0.160.5 (#138). The API is the same as 0.160.4; inside the router a dataplane restart no longer logs a second start as unexpected, so the router's events and the start cause prisma-web shows read right.

### Internal
- The contract is pinned at v0.160.5, and the main mock and the SD-WAN branch mock report 0.160.5 (#138).

## 0.75.1 - Prisma 0.160.4 — 2026-12-19

### Changed
- prisma-web follows Prisma 0.160.4 (#137). The API is the same as 0.160.3; inside the router the dataplane no longer runs out of memory after about a day and a half of traffic (the CGNAT's queue of ports waiting out their hold-down kept growing), and the console gains `show bpa quarantine`.

### Internal
- The contract is pinned at v0.160.4, and the main mock and the SD-WAN branch mock report 0.160.4 (#137).

## 0.75.0 - A packet viewer in the browser — 2026-12-19

### Added
- A packet viewer (#136): open a .pcap or .pcapng - drop it on the page or pick it - and read it like Wireshark, with nothing uploaded: the file is read in the browser. The packets with time, source, destination, protocol, length and a line of information, coloured by protocol; display filters as in Wireshark (`tcp.port == 443 and ip.addr == 192.0.2.10`, `dns or icmp`, `ip.addr == 198.51.100.0/24`, `dns.qry.name contains "example"`), applied as they are typed, and one click per protocol; the selected packet's layers as a tree and its bytes in hex, a field and its bytes lit together. Ethernet, VLAN, IPv4, IPv6, ARP, TCP, UDP, ICMP, ICMPv6 and DNS are dissected, a capture cut short as far as its bytes go. An example capture shows it at once. It is where Prisma's subscriber capture will open when it ships.

## 0.74.0 - The forwarding capacity, said plainly — 2026-12-18

### Changed
- The dataplane load card's headroom is now "Forwarding capacity", said plainly (#135): a verdict first - plenty of room, worth watching, near the limit - with the busiest worker's share of what a worker carries in large type, how many times today's traffic still fits, and a bar marked at 50% and at the 70% alert; then the traffic now, the busiest worker and what a worker carries (Prisma measured 130 to 190 thousand packets a second in a production VM; a router that proves it carries more is its own scale), a bar per worker on the same scale, and a card's losses as a limit at the card. The router's own figures go under "Technical details". It invites a measurement before the first one and shows its progress.

### Fixed
- The router's headroom figure was read wrong (#135): it is a floor on what the busiest worker carries in all, not what it carries more, and a pessimistic one with little traffic. A box at 35.6 thousand packets a second on its busiest worker read "at least 92.7 kpps more" where it meant 92.7 in all. The measuring window is no longer printed as 2.006601294000575 s. The test mock gives the floor as a real box does.

## 0.73.3 - Prisma 0.160.3 — 2026-12-18

### Changed
- prisma-web follows Prisma 0.160.3 (#134). The API is the same as 0.160.2; the console's `show system load` gives, beside the bench's figure, what a worker carries inside a production VM, and says which to plan with.

### Internal
- The contract is pinned at v0.160.3, and the main mock and the SD-WAN branch mock report 0.160.3 (#134).

## 0.73.2 - Prisma 0.160.2 — 2026-12-18

### Changed
- prisma-web follows Prisma 0.160.2 (#132). The API is the same as 0.160.1; the console's `show system load` prints, under the headroom, what the bench measured a worker forwards, as a reference.

### Internal
- The contract is pinned at v0.160.2, and the main mock and the SD-WAN branch mock report 0.160.2 (#132).

## 0.73.1 - A content's source tried again — 2026-12-17

### Fixed
- A content's source that failed is tried again (#131). On its first refresh in service RIPEstat answered 502 once for Akamai's AS20940, and Akamai stayed with no prefix until the next day. Each request is now tried up to 3 times on a network error, a 5xx or a 429, and a source never read or that failed is tried again within the hour.

## 0.73.0 - Whose content an address is — 2026-12-17

### Added
- Whose content an address is (#130): a catalog of contents - Google/YouTube, Meta, Netflix, Microsoft, Apple, TikTok/ByteDance, Globo, Valve, Riot, and the shared CDNs Akamai, Cloudflare, Amazon CloudFront and Fastly - whose prefixes prisma-web learns by itself, for any ISP and with no setup: the ranges each provider publishes and the prefixes its autonomous systems announce (RIPEstat), refreshed daily and on demand, the last good set kept when a source fails. A Contents page to look an address or a prefix up (the content, the prefix and where it came from), see each content's prefixes, add contents and your own prefixes (a cache inside the network), and turn one off. BGP peers and routes carry their content's tag. When sources disagree the more trusted wins (yours, then a published list, then the announcements), then the longest prefix; a CDN that serves many sites is marked shared, so its tag does not claim the site. `CONTENT_REFRESH=off` for an installation without the Internet. No subscriber data is involved; learning from the ISP's DNS comes next.

## 0.72.1 - Prisma 0.160.1 — 2026-12-17

### Changed
- prisma-web follows Prisma 0.160.1 (#129). The API is the same as 0.160.0; inside the router, a pool's blackhole route the kernel already held is now in the dataplane after a boot or a dataplane restart, so a packet for a pool address with no session is dropped instead of following the default route.

### Internal
- The contract is pinned at v0.160.1, and the main mock and the SD-WAN branch mock report 0.160.1 (#129).

## 0.72.0 - The heaviest port users — 2026-12-17

### Added
- The CGNAT subscribers using the most ports, ranked (#128): each one's inside address, pool and blocks, a bar of how full its blocks are, the ports in use of the total, and the connections it was refused for want of a port; 10, 25 or 50 of them, out of every subscriber holding blocks. On the CGNAT page, on the router's dashboard, and as the "Top port users" widget for the home page.

## 0.71.0 - A BGP session, easy to read — 2026-12-17

### Changed
- A BGP session's detail is laid out to be read (#127): how long it has been up, the prefixes received and sent and the drops at the top; both ends side by side; the timers, the last read and write and the last reset in plain time ("1 h 12 min ago", with the reason apart) instead of FRR's clock figures; each family's accepted and sent as figures, its policies in sight and FRR's other lines under details; the messages, capabilities (grouped by who offers them), configuration and the router's output on their own tabs. The sheet is wider and no value breaks inside a word.

## 0.70.0 - Routing, policies, CGNAT and BNG in three languages — 2026-12-17

### Added
- The routing pages (routing table, static routes, BGP, OSPF, IS-IS, BFD, VRRP), the policies and their lists, the CGNAT page with its pools, settings, live log and diagnostics, and the BNG's sessions, trail, status and configuration in Portuguese and Spanish too (#126). With it every page has its titles, tables, forms and buttons translated. Some messages put together in code (a few notices and confirmations) still show in English, and what the router says stays as the router said it.

## 0.69.0 - Configuration, tunnels, System and Console in three languages — 2026-12-17

### Added
- The configuration editor, the router's Settings, System and Console pages, and the Tunnels page with traffic steering and the IPsec certificates in Portuguese and Spanish too (#125). Routing, policies, CGNAT and BNG follow.

## 0.68.0 - Interfaces and the change review in three languages — 2026-12-17

### Added
- The Interfaces page in Portuguese and Spanish too (#124): the table, the interface and bundle forms, and the cards of drops, transceivers, management, hardware, SNMP files and third-party SFP+ modules. So are the parts every page that changes the router shares: the list of changes to review, the review itself (diff, commit check, acknowledgements, comment, confirm window, applying later), the banners of a pending confirmation and of a configuration the boot left out, the clear dialog, and the routing pages' cards and fields. The rest of the router pages follow.

## 0.67.0 - The administration pages in three languages — 2026-12-17

### Added
- The Routers, Users, Change log, My account, Update and SD-WAN pages in Portuguese and Spanish too (#123): their titles, tables, buttons, dialogs, messages, the update's phases and the path states. The router pages that change the configuration follow in the next releases.

## 0.66.0 - English, Portuguese and Spanish — 2026-12-17

### Added
- The interface in English, Portuguese and Spanish (#122): a language picker in the header and on the sign-in page, kept in the browser, following the browser's own language at first. Dates follow the language. This release translates the menu, the header, the sign-in, the home page and its widgets, a router's tabs, banners and dashboard, the BGP session's detail, Recent activity and what each entry did, and the schedule card; the other pages follow in the next releases and show in English until then. What the router says, the configuration and the change log's records are not translated.

## 0.65.1 - Prisma 0.160.0 — 2026-12-17

### Changed
- prisma-web follows Prisma up to 0.160.0 (#121). The API is the same; the router's configuration text now comes in labelled sectors (`! interfaces`, `! cgnat`, `! routing`...), which prisma-web reads as the comments they are wherever it reads that text. On 0.160.0 the traffic chart no longer reads 0 bps for minutes after a dataplane restart, and a worker no longer dies on a TCP fragment.

### Internal
- The contract is pinned at v0.160.0; the main mock prints the sectors, and it and the SD-WAN branch mock report 0.160.0 (#121).

## 0.65.0 - What exactly was done — 2026-12-17

### Added
- Clicking an entry of Recent activity opens what exactly was done (#119): one sentence in plain words ("admin applied a change to prisma-hq, to be confirmed within 5 min", "admin ran `show ip route` on prisma-hq", "admin scheduled a reboot of prisma-hq for tomorrow 03:00"), then who, when, from which address, on which router and whether it worked, with the error when it did not; the change's diff, its comment and revision, an edit's before and after, the router's refusal, and everything else the change log recorded. The widget's entries say the sentence too. The change log page's expanded rows show the same.
- Every action prisma-web records has a label in the change log (scheduled commits and reboots, certificates, PPPoE history searches, router access, prisma-web's own updates).

## 0.64.1 - A router's latency is its ping — 2026-12-17

### Fixed
- The latency on the Routers page and the fleet widget is the router's ping (#120): prisma-web sends an ICMP echo to the router's address every 5 seconds, as `ping` would, and shows its round trip. It was the API's round trip, which adds TLS, HTTP/2 and the router's own answer to the network, and showed several times the ping. A router that does not answer ICMP shows "no ping"; the API's round trip and the status read are in the badge's title. An offline router whose address still answers shows its ping, which says the router is there and only its API is not.

## 0.64.0 - Everything about a BGP session — 2026-12-17

### Added
- Clicking a BGP session, on the BGP page or in the BGP widget, opens everything the router knows about it (#118): its state and for how long, both ends' AS and router ID, the hold time and keepalive (and the configured ones when they differ), when it last read and wrote, the connection's addresses and ports, next hops and round trip, the capabilities both ends agreed on and the one-sided ones, the messages sent and received by kind, per address family the prefixes accepted and sent and the policies applied, the prefix statistics, graceful restart, how many times it connected and dropped and why it last reset, and the neighbor's configuration lines. The router's own words are there too. Viewers can open it.

## 0.63.0 - A change or a reboot at the moment named — 2026-12-17

### Added
- A change can be applied later (#117): in the review, "Apply later" takes a moment in the router's own time ("04:00", "tomorrow 03:00", "saturday 04:00", "2026-12-20 04:00", "in 2 hours"), and the router applies it by itself then, with nobody logged in. It is applied as it is, with no confirm window, and the router refuses it then if its configuration changed meanwhile. The comment stays in prisma-web's change log.
- A reboot can be scheduled the same way, from the System page's "Reboot at…".
- A "Scheduled" card says what the router will do, when, how long until then and who asked, and cancels it: on the System page always, on the router's overview while something waits. Cancelling a change is an operator's, a reboot an administrator's.
- It needs Prisma 0.159.0. An older router would apply the change or reboot at once, so prisma-web never sends it a moment and does not offer it there.

### Changed
- prisma-web follows Prisma up to 0.159.0 (#117).

### Internal
- The contract is pinned at v0.159.0, and the main mock and the SD-WAN branch mock report 0.159.0 (#117).

## 0.62.0 - The forwarding headroom — 2026-12-16

### Added
- The router's dataplane load card measures the headroom when asked (#116): which worker is the router's forwarding limit, the packets a second it takes in and how busy it is, and at least how many more it can carry, with the cards that lost packets and the buffer pool. The router spends 2 seconds on it, so it is never measured on its own. Under 5% busy there is too little traffic to estimate and the card says so. It needs Prisma 0.158.11, which added it at prisma-web's request.

### Internal
- The contract is pinned at v0.158.11, and the main mock and the SD-WAN branch mock report 0.158.11 (#116).

## 0.61.0 - Why an interface dropped — 2026-12-16

### Added
- The Interfaces page says why each interface dropped packets (#115): its drops beside what it received, each reason the router counts with its verdict ("expected" or "worth a look"), what no counter explains, and the drops that belong to no one interface. It needs Prisma 0.158.10, which added it at prisma-web's request; on an older router the card is not shown.

### Changed
- prisma-web follows Prisma up to 0.158.10 (#115). On 0.158.10 a router's status is read faster: `GetSystem` answers in about 0.2 s instead of up to 1.5 s, which the latency badge's title shows. 0.158.7 fixes a worker's busy ratio, which could read 0% loaded or 100% idle after a few hours, and which the dashboard's load widget draws.

### Internal
- The contract is pinned at v0.158.10, and the main mock and the SD-WAN branch mock report 0.158.10 (#115).

## 0.60.0 - The CGNAT blocks left to hand out — 2026-12-16

### Added
- The CGNAT blocks screen shows how many blocks each worker and each pool still has free, leaving out those lent to another worker, and names the worker that runs out first, in red under 10% of its slice (#114). A subscriber draws blocks only from its own worker's slice, so a pool refuses there first even when its total looks healthy. It is the figure Prisma 0.158.5 adds to its MIB, read from what the router already answers.

## 0.59.3 - Prisma 0.158.6 — 2026-12-16

### Changed
- prisma-web follows Prisma up to 0.158.6 (#113). The API is the same as 0.158.3; the coverage map gains the console's `show system load`, `show interface drops` and `show running-config interface <name>`. Inside the router, `commit`, `rollback` and `save` are offered at every configuration level and `save` no longer warns right after a commit; 0.158.5 counts the CGNAT blocks left per pool and per worker, which prisma-web shows from its own reading (#114).

### Internal
- The contract is pinned at v0.158.6, and the main mock and the SD-WAN branch mock report 0.158.6 (#113).

## 0.59.2 - The round trip as latency — 2026-12-14

### Fixed
- A router's latency on the Routers page and the fleet widget is the round trip again (#112). It was the time of the whole status read, ended by its slowest call: a box 12 ms away showed "online · 642 ms" because its GetSystem takes over half a second of its own work. The badge now shows the round trip (the gRPC health check), and its title says how long the status read took and which call answered last.

## 0.59.1 - Prisma 0.158 — 2026-12-14

### Changed
- prisma-web follows Prisma up to 0.158.3 (#111). The API contract is the same as 0.157.7, byte for byte, so nothing in the interface changes. The fixes are inside the router: on 0.157.8 the console no longer says "uncommitted changes were discarded" on `exit` after a commit that touched routing, and a rebuilt tunnel's quality is measured again; later releases fix IPsec against Cisco IOS-XE and behind a NAT whose address changes.

### Internal
- The contract is pinned at v0.158.3, and the main mock and the SD-WAN branch mock report 0.158.3 (#111).

## 0.59.0 - Steering on the SD-WAN map — 2026-12-07

### Added
- **The SD-WAN map shows the steering rules** (#110) of routers on Prisma 0.157.4 or newer, on the paths whose tunnel they name.
  - A path that carries rules says so on the map ("⇢ steers 2 rules"), in the demoted colour with how many fell back when any did.
  - Selecting a path lists, under the end that steers them, each rule with its match, its state (steering, fallen back, or unknown when the router could not read its prober), for how long, the packets it matched, and the router's reason for a fall back.
  - The paths table has a Steering column with each path's rules, a fallen back one in red.
  - A router before 0.157.4, or one whose rules cannot be read, is drawn as before.

## 0.58.0 - Steering and a WAN by PPPoE — 2026-12-07

### Added
- **Traffic steering by destination and DSCP** (#109), for routers on Prisma 0.157.4 or newer. The Tunnels page has a steering card: the interfaces whose traffic is steered, and each rule with what it matches (a destination prefix, a DSCP or both) and the tunnel it sends that traffic over.
  - Each rule shows what the router says it is doing: steering, or fallen back to the routing table with the tunnel's reason ("tun2 demoted: latency 92.6 ms over 60 ms", "tun1 is down"), for how long, and the packets it matched. It refreshes every 5 s.
  - Rules and interfaces are added, edited and removed like every tunnel change: staged, then reviewed with the diff and the commit check.
  - The form refuses what the router's commit check refuses before it is sent: a rule that matches nothing or names no tunnel, a tunnel that does not exist or has no address of the rule's family, two rules with the same match (`ef` and `46` are one), and a destination with host bits or inside a subnet the router is connected to.
- **A WAN that dials by PPPoE** (#109), for routers on Prisma 0.157.5 or newer. The interface form has an "IPv4 by PPPoE" switch with the username, the password, the service name and the default route's distance.
  - The password is write-only. It is sent only when you type one; the form then says "a password is set" and never shows it, and it is masked in the staged list, the preview, the diff, the running configuration and the audit log.
  - The form refuses what the router refuses: PPPoE together with DHCP or a typed IPv4 address, on a loopback or a tunnel, in a VRF, or with no username or password.
  - The Interfaces page shows the session under the WAN's addresses: dialled or refused (with pppd's own words), its address and peer, the resolvers, its default route's distance and whether that route is the preferred one, and the tunnels that follow it. The session's own `pppoe-client<n>` interface is listed, with nothing to edit on it.

### Changed
- prisma-web follows Prisma up to 0.157.7 (#109). 0.157.6 and 0.157.7 fix the PPPoE client, a tunnel sourced from a DHCP or PPPoE WAN, and `show route`; nothing in the API changes with them.

### Internal
- The contract is pinned at v0.157.7. The main mock reports 0.157.7, seeds two steering rules (one steering, one fallen back), and dials a PPPoE session on a WAN that is configured for it (#109).

## 0.57.0 - SD-WAN map — 2026-12-05

### Added
- **An SD-WAN map of the fleet** (#108). A new SD-WAN page draws every router you can see and every tunnel between them. The two ends of a tunnel are joined even across two routers, and a far end that is not registered shows as an outside node. Hubs sit in the centre and branches around them.
  - Each path is coloured by its measured quality (good, demoted, down, not measured) and labelled with latency and loss; a tunnel in clear is marked.
  - Selecting a path shows both ends side by side: the quality each measures, why a path is demoted and what that did to its routes, and the BGP sessions over it. Selecting a router links to its tunnels.
  - The paths are also listed in a table, and routers with no tunnel are listed apart.
  - The map refreshes every 5 s, and each router is asked at most every 3 s however many pages are open.

### Internal
- A simulated branch (`prisma-mock-sdwan`) is the far end of the main mock's GRE and WireGuard tunnels, with BGP over the GRE (#108).

## 0.56.2 - Prisma 0.157 — 2026-12-04

### Changed
- prisma-web follows Prisma up to 0.157.3 (#107). The API contract is the same as 0.156.16, byte for byte, so nothing in the interface changes. A box on 0.157.2 or newer refuses at once, "the dataplane could not be asked", where it used to hang; prisma-web shows that refusal in the box's words.

### Internal
- The contract is pinned at v0.157.3 and the main mock reports 0.157.3 (#107).

## 0.56.1 - Documentation brought up to date — 2026-12-04

### Changed
- The README says what prisma-web covers at 0.56.0: tunnels and their path quality, a WAN by DHCP, BGP listen ranges, the BNG, the System page and the self-update, with the updater among the containers and the footprint measured again (#106).
- `docs/architecture.md` describes the Prisma contract as fetched and pinned by `prisma-contract.lock` (since #91), no longer as a copy in the tree, and names the updater among the pieces; `.env.example` names the updater's settings (#106).

## 0.56.0 - Self-update — 2026-12-04

### Added
- **prisma-web updates itself from the web interface** (#103). Settings > Update shows the installed version and every newer release with its notes; patches are marked as pre-releases. A global administrator starts an update by typing the version and their password again. The page follows each phase through the restart and reloads into the new version; a refused or rolled-back update is shown with its reason. A global administrator sees a "new" badge in the sidebar when a newer release exists.
- **An update is checked, backed up and undone if it fails** (#103). A separate `updater` service, the only one with the Docker socket and with no port, checks that the release exists, is not a draft and lists its images, and that each image is signed by this repository's CI for that tag. It backs up the database (three kept), pulls the images by digest, replaces `back` and `front`, and waits up to 3 minutes for the new version to answer; otherwise it restores the backup and the previous version. Only newer versions are offered, one update at a time, and every request and outcome is in the change log.
- **Signed release images** (#103): each release's `back`, `front` and `updater` images are on `ghcr.io/andrediashexa/prisma-web-*`, signed with cosign, and `docker-compose.yml` runs them by version. `docs/deploy.md` covers the install by images, the last manual update (to 0.56.0) and a manual update and rollback.

### Changed
- `docker-compose.yml` names its images by version (`PRISMA_WEB_VERSION`, from `/var/lib/prisma-web-updater/version.env`); without one it builds them on the host, tagged per compose project, as before.

### Internal
- CI's `images` job, for a pushed tag only, is the only one with `packages: write` and `id-token: write`. The updater's procedure is tested on a fake Docker and GitHub; the e2e and UI tests cover the routes, the permissions, the audit log and the page on the test stack, whose updater refuses a release that does not exist (#103).

## 0.55.0 - Path quality — 2026-12-04

### Added
- **A tunnel's path quality** on each router with Prisma 0.156.16 or newer (#105). The tunnel form says how the path is measured: STAMP toward a Prisma at the far end (round trip and each direction) or ICMP toward anybody else (round trip only), to the far end of the tunnel's /30 or /31 or to a destination given. It takes the loss, latency and jitter past which the path is demoted, how long it must stay past them (10 s by default) and how far under them it must come back (20 % by default). It refuses what the router refuses, and says that a path with no threshold is measured and never demoted. Turning the probe off removes every quality statement.
- **The measured paths on the Tunnels page** (#105): a table like `show quality`, and on each tunnel its loss, latency and jitter over the last 5 s, each direction's for STAMP, and its state. A demoted path says why ("latency 91.1 ms over 60 ms") and what that did: the local preference of the routes learned over it and the prepend of what it announces. A prober that cannot be read is shown as such, never as good. The page reads the figures every 5 s, as often as they change.

### Internal
- The mock keeps the quality statements, refuses them as the VTY and the commit check do, and measures each path against a simulated underlay with one congested WAN; the main mock reports 0.156.16 and seeds three measured tunnels (#105).

## 0.54.0 - Branch WAN — 2026-12-03

### Added
- **A WAN by DHCP** on each router with Prisma 0.156.14 or newer (#104). The interface form turns on "IPv4 by DHCP" on a port, a VLAN or a bundle, with the distance of the default route the lease gives (254 when unset, so any route configured wins). It refuses DHCP beside a typed IPv4 address, and a distance without DHCP.
- **Each lease on the Interfaces page** (#104): leased or still asking, the router, the resolvers, the time left, the distance, whether its default route is the one in use, and the tunnels that follow it.
- **A tunnel that follows an interface's address** (#104): the tunnel's source is an address or an interface, a leased address included. The tunnel card says which interface it follows and the address it has now, or that the tunnel waits for one. For GRE and IPIP the form says that the far end is not told when the address changes.
- **BGP listen ranges** on each router with Prisma 0.156.13 or newer (#104): a hub accepts its branches' sessions from a range, each joining a peer-group. The BGP page lists, adds and removes ranges and sets the limit on the sessions they accept. It refuses a group that is not declared or has no remote AS, a prefix with host bits, and two ranges that overlap. A peer-group a range names cannot be removed until the range is.
- **Sessions a range accepted** (#104) are marked dynamic and said to come from a listen range, no longer listed as sessions the configuration does not have.

### Fixed
- A router on Prisma 0.156.10 to 0.156.14 serving PPPoE subscribers listed an `interface pppoe_session<n>` per session as configuration. Those blocks are no longer shown, compared or offered for editing (#104).

### Internal
- The mock simulates leases, tunnels following an interface, listen ranges with the sessions they accept, the commit check's refusals and the PPPoE session interfaces of 0.156.10 to 0.156.14; the main mock reports 0.156.14 and seeds wan1 by DHCP (#104).

## 0.53.0 - IPsec — 2026-12-02

### Added
- **IPsec tunnels** on each router with Prisma 0.156.12 or newer (#102): IKEv2 as a tunnel mode, and GRE protected by IPsec.
  - A tunnel authenticates with a preshared key or with a certificate and a CA from the router's store. With no destination it accepts any peer that authenticates (a hub waiting for its branches), and the page says so.
  - The preshared key is typed, or generated in the form and shown there once so it can be given to the peer. After that nobody sees it again: not in the list of staged changes, the review or the change log.
  - The form takes the local and remote identities, the IKE and ESP proposals in order of preference, the lifetimes, dead peer detection and, for a policy-based peer, the traffic selectors.
  - It refuses what the router's commit check would: no key and no certificate, or both; a certificate without a CA, or one the store does not hold; an underlay table; GRE over IPsec without a destination or with selectors; DES, 3DES, MD5, SHA-1, weak DH groups and other suites the router refuses, saying why; two IPsec tunnels with the same source, destination and remote identity; a key that is not 16 to 128 printable characters.
  - Each IPsec tunnel shows its IKE SA (state, the peer as IKE sees it and whether it is behind NAT, age, suite), each CHILD SA (SPIs, state, age, time to rekey, suite, traffic each way) and the last negotiation that failed. When the router cannot read its IKE daemon, the page says so instead of showing the tunnel down.
  - Editing an IPsec tunnel says that its IKE SA is negotiated again.
- **IPsec certificates** (#102): the router's store, listed with subject, issuer, expiry, fingerprint and whether its private key is held. An operator imports a certificate with its key, or a CA, by pasting the PEM or reading a file, and removes an entry no tunnel uses. A private key is never shown, stored by prisma-web or written to the audit log, which records each import and removal with its fingerprint.

### Internal
- The Prisma contract is v0.156.16 (#102); 0.156.13 to 0.156.16 follow in the next releases.
- The mock simulates IPsec tunnels, their SAs, the certificate store and the commit check's refusals, and its Compare masks the tunnels' keys as the router does; the main mock reports 0.156.12 (#102).

## 0.52.0 - Tunnels — 2026-12-01

### Added
- **Tunnels** on each router with Prisma 0.156.10 or newer (#101): GRE, IPIP and, from 0.156.11, WireGuard, each tunnel as configured and as the router's dataplane has it.
  - GRE and IPIP say **NOT ENCRYPTED**, as the router's own screens do. Each tunnel shows its ends, tables, addresses, MTU, what it adds to every packet and its TCP MSS clamp.
  - A WireGuard tunnel shows this router's public key (to hand to the peer), the peer's state and endpoint, the last handshake and packet, and the traffic each way.
  - On a router with a CGNAT pool, the page warns that a subscriber's traffic into a tunnel is translated unless the pool bypasses the far side.
  - Tunnels are added, edited and removed through the review. The form refuses what the router's commit check would: no mode, source or destination, ends of two families, one address as both ends, two tunnels with the same ends; for WireGuard, no private or peer key, an underlay table, an address that is not a /30, /31, /126 or /127, a port or a peer another tunnel has.
  - A WireGuard private or preshared key is generated on the router or typed, and never shown again, not even in the list of staged changes. Editing a WireGuard tunnel says that the peer re-handshakes.
- The interface form sets the **TCP MSS clamp** of any interface on a router with Prisma 0.156.10 (#101).
- The CGNAT settings switch **block lending between workers** (`rebalance`, Prisma 0.156.8) (#101).

### Changed
- A refusal from the router never shows a secret it quotes (#101).
- A line read with a secret blanked keeps its secret when its other words change: changing only the port of CGNAT's RADIUS identity source no longer needs its secret typed again (#101).

### Fixed
- Since 0.51.1, changing only the port of CGNAT's RADIUS identity source would have written `<set,` as its secret: the secret is now kept (#101).

### Internal
- The Prisma contract is v0.156.11 (#101). The structured editor's grammar reads a placeholder of two shapes written with spaces (`<A.B.C.D | X:X::X:X>`) as one word.
- The mock simulates tunnels on both releases, WireGuard keys and the commit check's refusals, `tcp-mss` and `rebalance`; the main mock reports 0.156.11 (#101).

## 0.51.1 - Secrets kept off the screen — 2026-12-01

### Changed
- The configuration's text no longer shows the router's secrets (#100). The text the router returns carries every secret it holds - BGP, OSPF and IS-IS keys, SNMP communities, RADIUS secrets, account hashes and, from Prisma 0.156.11, a WireGuard tunnel's private and preshared keys - and Prisma's client guide says not to show it as it comes. Each one now reads `<set, not shown>` in the running configuration, a candidate, the structured editor, the diff, the change log and the console.
- A line read with a secret blanked can still be removed or rewritten as it reads (a BGP neighbor, a PPPoE local user): prisma-web gives it its secret again from the candidate. When it cannot tell which line was meant, the edit is refused and asks for the secret to be typed (#100).

### Internal
- The mock's configuration text holds its secrets as the router's does, and its diff masks them; e2e checks that no text the back end returns carries one (#100).

## 0.51.0 - BNG configuration — 2026-12-01

### Added
- **BNG > Configuration** on each router with Prisma 0.155.7 or newer (#99): the PPPoE and RADIUS configuration as forms, staged and reviewed like every other change.
  - **PPPoE:** access interfaces, gateway, address pools, DNS, authentication, session limit, MTU, TCP MSS, AC name, the default plan and what enforces each direction (shaper or policer), IPv6 (WAN prefix pools, delegated pools, DNS) and the local users.
  - **RADIUS:** the servers with their ports, role and priority; mode, timers and NAS identifier; the Disconnect/CoA listener and its clients; the rate profiles.
  - Passwords and secrets are write only: never read, never shown, never in the staged list or the change log. Left empty they keep the one set; a new user, server or client needs one.
  - A PPPoE change says that committing it makes every session redial. PPPoE and RADIUS can each be removed whole.
- The router's commit-check refusals for PPPoE and RADIUS (Prisma 0.156.5) are shown at the review in its words: no gateway, an address pool no CGNAT pool covers, a Disconnect/CoA listener on an address the router does not hold (#99).

### Changed
- A secret shown blanked in the running configuration (`<set, not shown>`) is matched as one word, so the structured editor recognises those lines (#99).

### Internal
- The mock simulates the `pppoe` and `aaa` blocks, their write-only secrets, the empty-mask rule for the IPv6 fields and the shapers, and the 0.156.5 refusals; e2e and UI tests cover the page; the lab checks read the blocks only (#99).
- The grammar generator drops the coverage map's prose after a statement's syntax (#99).

## 0.50.0 - BNG sessions — 2026-12-01

### Added
- A **BNG** section on each router with Prisma 0.155.7 or newer (#98):
  - **Sessions:** who is dialled in over PPPoE, with the address, the IPv6 prefixes, the state, the uptime, the traffic and the plan. A session's detail shows how its plan is enforced: the shaper's queue, delays and drops, or the policer's drops.
  - **Status:** the PPPoE control plane, the sessions by state against the limit, the pools, how each direction's plan is enforced, and each RADIUS server's state.
  - **Session trail:** who held an inside address (IPv4 or IPv6) and when, searched by user, address, session id, an instant or a period. The search is an operator's and is in the change log. The trail's hash chain is checked, with its head to compare with a copy kept elsewhere.
- Operators can end one PPPoE session or all of them, after a confirmation. A router before Prisma 0.155.9 is refused before it is asked, since it lets no API client end a session (#98).

### Changed
- The Box log offers the **RADIUS** and **Session trail** kinds (#98).

### Internal
- The Prisma contract is fetched at 0.156.7; integration notes read up to 0.156.7. The fetch works with no credential while prismarouting is public, and falls back to it when the deploy key is refused. The mock reports 0.156.7 and answers the PPPoE reads and clears (#98).

## 0.49.0 - Live upgrade download — 2026-10-12

### Changed
- The **Upgrade** card follows the download live on a router with Prisma 0.153.3 or newer: one line with a bar, the amount, the rate and the time left, updated every few seconds, and a line for each connection the router dropped and resumed. **Last run** shows the same numbers while a download is under way (#97).

### Internal
- The Prisma contract is fetched at 0.153.3; integration notes read up to 0.153.3. The mock reports 0.153.3 and streams a download with a stall and a resume (#97).

## 0.48.0 - Virtual router families — 2026-10-12

### Changed
- The CGNAT **HA** screen and the **VRRP** page list a VRRP id once per family: from Prisma 0.153.1 an id with IPv6 addresses is two virtual routers, each labelled IPv4 or IPv6 with its own state and addresses. An older router's routers read as IPv4 (#96).

### Internal
- The Prisma contract is fetched at 0.153.1; integration notes read up to 0.153.1. The mock reports 0.153.1 and answers vrid 10 as an IPv4 and an IPv6 router, the IPv6 one led by its link-local (#96).

## 0.47.0 - HA peer copy — 2026-10-11

### Added
- The CGNAT **HA** screen compares this router with a peer copy at any path on it, on a router with Prisma 0.152.11 or newer: the path read is shown, and when the copy cannot be read, the router's reason ("/dev/zero is not a regular file", "Permission denied"). A relative path is refused before the router; an older router is not offered the field (#95).

### Changed
- The Box log shows the link and module events of the cards Linux holds (the management card), from the host, and a link that flapped between two readings, both under the **Links** kind (Prisma 0.152.11, #95).

### Internal
- The Prisma contract is fetched at 0.152.11; integration notes read up to 0.152.11. The mock reports 0.152.11, answers a peer copy path and records a host link and a flap (#95).

## 0.46.1 - Contract for CI — 2026-10-09

### Changed
- CI reads the Prisma contract with a read-only deploy key of the Prisma repository, kept as the `PRISMAROUTING_SSH_KEY` secret, so the back end's tests and the documentation checks run on every push; `scripts/fetch-contract.sh` takes the key as well as a token (#91).
- Issues #71, #72 and #83 were re-created as #92, #93 and #94 when the repository was made public, their edit history holding the lab's real addresses; the code and this changelog now refer to the new numbers (#91).

## 0.46.0 - Public repository — 2026-10-09

### Changed
- The repository is public. Its history was rewritten: the commit that added the secret-exfiltrating workflow of #86 is gone, and every commit, tag and release now holds only the maintainer's work. The lab routers' addresses in tests, notes and this changelog are replaced by documentation addresses (RFC 5737, RFC 3849) and a documentation AS number (#91).
- The Prisma contract (its proto, API guide and coverage map) is no longer committed: it belongs to the private Prisma project. `scripts/fetch-contract.sh` fetches the release `prisma-contract.lock` pins, checks each file's sha256 and generates the configuration grammar from it; run it once before building (#91).

### Added
- Continuous integration on GitHub Actions for every push and pull request: the front end's unit tests, type check and lint, and, with the contract, the back end's tests and the documentation checks. Read-only permissions, actions pinned to a commit, no secret for a fork's pull request (#91).

## 0.45.1 - Sub-menus that close — 2026-10-09

### Fixed
- The sidebar's sub-menus can be collapsed: a router's pages, and Routing's and Policies' pages, open and close from the chevron beside them without leaving the page; following the link opens its sub-menu again (#90).

## 0.45.0 - Policy lists — 2026-10-09

### Added
- The router's **Policies** opens a menu, in the sidebar and above the page: **Policy** (the policies, their counters and the test, as before), **Prefix-list** and **BGP community** (#89).
- **Prefix-list** shows policy-options' prefix-lists with their networks and the policies that use each; **BGP community** the communities, large and extended communities with their members and users. An administrator of the router adds a list, adds and removes members (each checked: a network; `asn:value`; `asn:value1:value2`; `rt:` or `soo:`), and removes a list, through the review; removing a list a policy uses asks first (#89).
- Both pages show FRR's own `ip`/`ipv6 prefix-list` and `bgp community-list`/`large-community-list` read only. A router before Prisma 0.149.24 does not report the lists, which the pages say (#89).

### Fixed
- The built-in grammar reads `extended-community <name> members rt|soo:<asn>:<value>...` as a list of values to the end of the line, as the router's own schema states it; such a line matched no statement before (#89).

### Internal
- `GET /api/routers/{id}/config/typed` takes the `policy` and `frr_lists` areas; the mock answers them from its configuration, seeded with the lists its policies name (#89).

## 0.44.0 - Routing menu — 2026-10-09

### Changed
- The router's **Routing** opens a menu, in the sidebar and above the page: **Routing table**, **Static**, **BGP**, **OSPF**, **IS-IS**, **BFD**, **VRRP** and **Logging**, each its own page with its own address, instead of one long page. A change staged on one of them stays staged on the others, and the review applies them together (#88).
- The bundles and their members are shown on the **Interfaces** page, where bundles are created (#88).

## 0.43.0 - Each core's load — 2026-10-09

### Added
- A **CPU usage** card on the router page shows each logical CPU's load over the router's last minute, with its plane and any steal time, and its history over 15 minutes, 1, 6 or 24 hours as **Lines** or a **Heatmap**. A CPU a dataplane worker polls on is shown by the dataplane's busy ratio, since it reads about 100% busy to the system whatever it forwards. It needs Prisma 0.152.9; on an older router the history shows the workers only (#87).
- The home dashboard offers a **CPU usage per core** widget for any router; its view and initial range are chosen when it is added (#87).
- The Resources card shows the processors a router on Prisma 0.152.9 reports: the CPU model, physical processors, physical cores, threads per core, logical CPUs and NUMA nodes, and the map shows each CPU's socket and core (#87).

### Internal
- The Prisma contract, `api.md` and the coverage map are vendored at 0.152.9; `GET /api/routers/{id}/cpu-history` reads GetHistory's per-CPU rows; the mock reports a topology of 2 sockets × 4 cores and a varying per-CPU usage from 0.152.9 (#87).

## 0.42.1 - Workflow removed — 2026-10-08

### Security
- Removed `.github/workflows/security-audit.yml`, added to `master` on 2026-10-08 by a commit not made by this project: on every push it searched the repository and its history for access tokens and sent them to an outside address. It ran once; prisma-web holds no such token, so it sent only the repository's name. It was disabled before anything else was pushed. The release steps now check `.github/workflows` before every push (#86).

## 0.42.0 - Views of the core split — 2026-10-08

### Added
- The Resources card shows the split of a router's cores and RAM among its planes four ways, switched in the card: **Bars**; a **Map**, one tile per logical CPU in its plane's colour, each worker's tile filled to its load; **Donut** charts of CPUs and RAM by plane; and a **Table** of the numbers. The router page remembers the last view in the browser (#85).
- The home dashboard offers a **CPUs and RAM by plane** widget for any router; its view is chosen when it is added or configured, and can be switched in place (#85).

## 0.41.2 - Slow commits — 2026-10-08

### Fixed
- A commit the router takes longer than 10 s to apply - from Prisma 0.152.7 one that moves interfaces between VRFs waits for the routing daemons on each move - no longer reads as failed while the router applied it: prisma-web waits up to 120 s for the calls that apply or stage configuration (#84).
- The Box log offers the router's new `vrf-settle` events (a VRF move whose wait ran out) among its kinds (#84).

## 0.41.1 - SSH address lists — 2026-10-08

### Fixed
- On a router with Prisma 0.152.5 or newer, `ssh listen-address` with several addresses, and an IPv6 address written in brackets as the router prints it (`0.0.0.0 [::]`), match their statement on the configuration screen and are taken by its form (#94).

### Internal
- Coverage map from Prisma 0.152.5 and the built-in grammar regenerated: a trailing `...` is read as a list of values (#94).

## 0.41.0 - Management VRF — 2026-10-08

### Added
- On a router with Prisma 0.152.4 or newer, the Interfaces tab shows where the router's management lives: the main table, shared with the subscribers, or a VRF of its own, with its table, where the router's own traffic goes, the interfaces in it and whether it is in effect. It is changed in Settings at `system > management`, with a warning that moving it can end the connections made over it (#82).

### Internal
- Client regenerated from the Prisma 0.152.4 contract, and the built-in grammar with its `system management` mode; integration notes read up to 0.152.4. The simulated Prisma keeps management's VRF and reports its state (#82).

## 0.40.0 - Resources by plane — 2026-10-08

### Added
- The router page has a **Resources** card: the logical CPUs and the RAM, and what each plane has of them this boot - the control plane (Linux, FRR, the management), the dataplane's main thread and its workers, each with how many CPUs, which ones and their share; the RAM's dataplane hugepages, the rest used by the control plane and the system, and what is free. The router's own CPU and memory screens are one click away. Physical processors (sockets), physical cores and the CPU model are not reported by the router yet: the card says so rather than guess (#81).

## 0.39.1 - On a phone — 2026-10-08

### Fixed
- On a phone, no page scrolls sideways: a card wider than the screen no longer pushes the router page past it (the page's column, its grids and the stat cards are held to the screen's width) (#80).
- On a phone, every router tab is in sight: they wrap instead of scrolling out of view (#80).
- A table wider than its card shows it scrolls, with a shadow on the side there is more to see (#80).
- On a phone, the Interfaces, Routers, Pools, BGP neighbors, Change log and Users tables keep their key columns in sight (an interface's addresses go under its name); the other columns come back on a wider screen (#80).
- On a phone, the Box log puts each event's text on its own line, a long word breaking (#80).

## 0.39.0 - Following the box — 2026-10-07

### Added
- On a router with Prisma 0.152.2 or newer, the Box log can **follow** the router: each event appears as the router records it, with the card's filters. Conditions that were already wrong when the router started (a dirty fibre, a session down) are marked "standing at start". Under the log, the remote syslog destinations the router sends its record to, and whether each is reached, with a link to edit them in Settings (#79).

### Internal
- Client regenerated from the Prisma 0.152.2 contract, and the built-in grammar with its `system > logging` mode. The simulated Prisma streams its record, says what stands at start and keeps remote syslog destinations (#79).

## 0.38.0 - What the box saw — 2026-10-07

### Added
- On a router with Prisma 0.152.0 or newer, the Box log also shows what the router saw happen with nobody typing: links up and down, a module past a threshold, BGP and BFD sessions with why they went down, pools out of blocks, the log export, logins and failed logins, settings applied, a dataplane given up on. Each event says what it is about and why, and the log filters by kind (#78).

### Internal
- Client regenerated from the Prisma 0.152.1 contract; integration notes read up to 0.152.1 (0.151.17 and 0.152.1 change nothing for prisma-web; nothing assumes the old 9000 MTU default). The simulated Prisma records such events and filters by kind (#78).

## 0.37.1 - Transceivers after an upgrade — 2026-10-06

### Fixed
- After an upgrade, before the dataplane restarts, the Transceivers card says the dataplane listed no port and shows the router's own explanation (its plugin cannot read modules until a dataplane restart or the next reboot), instead of an empty table (#77).

## 0.37.0 - Transceivers — 2026-10-06

### Added
- On a router with Prisma 0.151.15 or newer, the Interfaces tab shows each port's transceiver: the module's vendor, part, serial and wavelength, and with diagnostics its temperature, voltage, laser bias and TX and RX power against the module's own thresholds. A level past a warning or an alarm stands out and is counted; a power of 0 mW reads "no light", and a value the module does not give "not measured" (#76).

### Internal
- Client regenerated from the Prisma 0.151.15 contract; integration notes read up to 0.151.15. The simulated Prisma answers a module of each kind (#76).

## 0.36.0 - Box log — 2026-10-06

### Added
- On a router with Prisma 0.151.14 or newer, the router page shows the **Box log**: what happened on the router as it recorded it (commits, confirms, restarts asked and the starts they caused, upgrades, boots), with who and from where, filtered by number, time, severity and source (#75).

### Changed
- The Uptime card, the router's badge and the fleet list say why the dataplane restarted after the box booted, as the router recorded it: "restarted by itself" only when nothing on the router asked for it, the cause when an operator or an upgrade did, and "not recorded" when the router does not know (before Prisma 0.151.14) (#75).

### Internal
- Client regenerated from the Prisma 0.151.14 contract; integration notes read up to 0.151.14. The simulated Prisma keeps a record of events and reports start causes from 0.151.14 (#75).

## 0.35.0 - Replace and rename — 2026-10-06

### Added
- On a router with Prisma 0.151.13 or newer, the configuration editor offers **Replace or rename**: a pattern replaced in each statement at the editor's level, previewed (nothing staged) before it is applied, and a pool, prefix-list, route-map, BGP peer-group or interface renamed with every reference the router can follow. A refusal is shown in the router's words, the candidate unchanged (#74).

### Internal
- Coverage map from Prisma 0.151.13 (the contract and the built-in grammar do not change). The simulated Prisma takes both lines and reports 0.151.13; the guard for disabling syslog before 0.149.8 is now checked on the line-only one (#74).

## 0.34.0 - Pool prefix-lists — 2026-10-06

### Added
- On a router with Prisma 0.151.12 or newer, each side of a CGNAT pool can be given by one of the router's prefix-lists instead of prefixes: the pool form offers the lists, and switching a side stages the removal of the other way. The pools table shows a side's list, the prefixes it resolved to, the sources it leaves untranslated and the public addresses it excludes (#73).

### Internal
- Client regenerated from the Prisma 0.151.12 contract, and the built-in grammar from its coverage map; integration notes read up to 0.151.12 (0.151.10 and 0.151.11 change nothing for prisma-web). The simulated Prisma keeps prefix-lists, resolves a pool's lists and refuses what the router refuses (#73).

## 0.33.2 - Listen address lists — 2026-10-06

### Fixed
- On a router with Prisma 0.151.8 or newer, `api listen-address` and `snmp listen-address` with several addresses (IPv4 and IPv6) match their statements on the configuration screen, and the statement's form takes a list, each value checked as an address (#93).

### Internal
- The front has unit tests of its libraries (`npm test`, `node:test`, no dependency). Integration notes read up to Prisma 0.151.9 (0.151.6 to 0.151.9 change nothing through the API) (#93).

## 0.33.1 - Blackhole next hops — 2026-10-05

### Fixed
- A static route to `blackhole`, `Null0`, `reject` or an interface matches its statement on the configuration screen, and the statement's form takes such a next hop: the router's schema calls the next hop an address, though it takes all of these (#92).
- On a router with Prisma 0.151.5, `bgp router-id`, `network` and the other statements of a BGP level that the router describes in more than one part match their statements again on the configuration screen (#92).

## 0.33.0 - Pending configuration — 2026-10-05

### Added
- On a router with Prisma 0.151.5 or newer, a saved configuration the router applied only in part at boot, a card being missing, shows on the router page: the missing cards, the statements left out and since when, with saving refused meanwhile. An operator can give the statements up from there, through a confirmation. The fleet status carries the configuration's health (#70).

### Fixed
- The integration notes' paragraph on dataplane restarts had been split by a later insertion; it is whole again (#70).

### Internal
- Client regenerated from the Prisma 0.151.5 contract; integration notes read up to 0.151.5 (0.151.3 and 0.151.4 change nothing through the API). The simulated Prisma can leave part of its configuration pending (`mock pending on|off`), refuses `save` meanwhile, and gives it up on `clear configuration pending` (#70).

## 0.32.0 - Third-party SFP+ — 2026-10-05

### Added
- On a router with Prisma 0.151.2 or newer, the Interfaces tab shows whether SFP+ modules the network driver does not list are allowed, as configured and as the router booted, says when the next boot will change it, and stages allowing or refusing them for the review (#69).

### Internal
- Client regenerated from the Prisma 0.151.2 contract; integration notes read up to 0.151.2 (0.151.1 changes nothing through the API). The simulated Prisma reports the setting and boots with it (#69).

## 0.31.0 - NAT64 hierarchy — 2026-10-05

### Changed
- On a router with Prisma 0.151.0 or newer, NAT64 pools are their own hierarchy, `nat > nat64`: the CGNAT tab lists them (marked NAT64) beside the CGNAT pools, creates a pool with IPv6 inside prefixes there, and removes it from there. A pool stays CGNAT or NAT64: turning one into the other is refused in the form; add a new pool instead (#68).
- The pool mode `dynamic` is `bpa` from Prisma 0.151.0; the form offers "BPA (dynamic)" there, and "Dynamic" on older routers (#68).
- Routers on Prisma 0.150.x keep working as before (#68).

### Internal
- Client regenerated from the Prisma 0.151.0 contract (breaking); integration notes read up to 0.151.0. The shape is chosen by the router's grammar. The simulated Prisma follows 0.151.0 (#68).

## 0.30.0 - BFD configuration — 2026-10-05

### Added
- On a router with Prisma 0.150.12 or newer, the Routing tab adds, edits and removes BFD sessions (peer, interface or local address, multi-hop, VRF, profile, timers) and BFD timer profiles, each staged and reviewed like every change (#67).

### Changed
- A static route's BFD (and a BGP neighbor's BFD profile) is read from the router's typed fields from Prisma 0.150.12 on (#67).

### Internal
- Client regenerated from the Prisma 0.150.12 contract; integration notes read up to 0.150.12 (0.150.11 fixes BFD over SNMP), with the breaking change the next Prisma release announces (NAT64 to its own area, `mode dynamic` to `mode bpa`). The simulated Prisma serves and takes the `bfd` area (#67).

## 0.29.0 - BFD live — 2026-10-05

### Added
- On a router with Prisma 0.150.10 or newer, the Routing tab shows the BFD sessions with their state, time in it, timers and counters, kept live: a session that goes down or comes back is redrawn as it happens and listed with the time (#66).

### Internal
- Client regenerated from the Prisma 0.150.10 contract; integration notes read up to 0.150.10 (0.150.9 fixes removing BFD). `GET /api/routers/{id}/bfd/watch` relays `WatchBfd` as Server-Sent Events, opened at once even while the router has nothing to report. The simulated Prisma answers both BFD calls (#66).

## 0.28.1 - BFD statements — 2026-10-05

### Changed
- The Settings editor knows Prisma 0.150.8's BFD statements (the `bfd` block, `neighbor X bfd profile`, `bfd` on a static route) on a router that does not serve its own grammar; through the API they are lines for now (#65).

### Internal
- Integration notes read up to Prisma 0.150.8 (contract unchanged), with the known bug that a committed BFD configuration cannot be removed yet (prismarouting #570) (#65).

## 0.28.0 - Probes and screens — 2026-10-04

### Added
- On a router with Prisma 0.150.6 or newer:
  - The console page runs ping, traceroute and mtr from the router, a line at a time, with the summary at the end; stopping or leaving the page stops the probe. Probes are an operator's and recorded with the console's commands (#64).
  - The Routing tab shows the OSPF interfaces (marking an MTU that differs from the dataplane's, which keeps an adjacency from forming), the IS-IS circuits and how each routing daemon logs (#64).
  - The Interfaces tab shows the network cards the host has, those the dataplane holds and the one the default route leaves by, and downloads the router's MIB and a Zabbix 7.0 template with its enterprise number (#64).

### Internal
- Client regenerated from the Prisma 0.150.6 contract; integration notes read up to 0.150.6 (0.150.4 and 0.150.5 change nothing through the API). The simulated Prisma answers the new screens and probes (#64).

## 0.27.0 - CGNAT diagnostics — 2026-10-04

### Added
- On a router with Prisma 0.150.3 or newer, the CGNAT tab has a **Diagnostics** card: which subscriber used a public address and port (an operator's, recorded in the audit log), the fullest subscribers, the port blocks per worker, the drops, the CGNAT memory, the ALGs and port forwards of each pool, the identity file and RADIUS, HA and the history file's verification. Each shows its main figures and the router's own screen (#63).

### Changed
- On Prisma 0.150.3, which fixes 0.150.2's typed interface writes, the interface form writes typed again (#63).

### Internal
- Client regenerated from the Prisma 0.150.3 contract; integration notes read up to 0.150.3. The simulated Prisma answers the ten new screens (#63).

## 0.26.1 - Interfaces as lines on 0.150.2 — 2026-10-04

### Fixed
- On Prisma 0.150.2, whose typed interface writes always fail on the router, the interface form and the shutdown toggle write lines instead; reads stay typed (#62).

## 0.26.0 - PREF64 — 2026-10-04

### Added
- On a router with Prisma 0.150.2 or newer, the interface form lists the NAT64 prefixes its router advertisements carry (PREF64, `ipv6 nd nat64`), so a subscriber's CLAT learns the NAT64 prefix. They are offered while advertisements are sent, and the router's refusals (no advertisements, a prefix no NAT64 pool translates) are shown in its words (#61).

### Fixed
- The interface form read `ipv6 nd suppress-ra` from the configuration lines again: on routers without the typed configuration it always showed advertisements as sent (#61).

### Internal
- Client regenerated from the Prisma 0.150.2 contract; integration notes read up to 0.150.2. The simulated Prisma takes and refuses PREF64 as the router does (#61).

## 0.25.1 - FTP64 — 2026-10-04

### Changed
- A NAT64 pool offers the FTP application gateway, which Prisma 0.150.1 takes through NAT64; the other gateways stay hidden on one, as the router refuses them (#60).

### Internal
- Integration notes read up to Prisma 0.150.1 (contract unchanged). The simulated Prisma takes FTP on a NAT64 pool (#60).

## 0.25.0 - NAT64 — 2026-10-04

### Added
- On a router with Prisma 0.150.0 or newer, the pool form takes IPv6 inside prefixes, which make a NAT64 pool: it then asks for the prefix length each subscriber gets and the NAT64 prefix (empty is the well-known `64:ff9b::/96`), and offers no application gateway, which the router refuses on one. Changing the subscriber prefix length warns of the remap, as the block size does (#59).
- The live log filters a NAT64 subscriber by any address in its delegated prefix and shows the prefix (#59).

### Internal
- Client regenerated from the Prisma 0.150.0 contract; integration notes read up to 0.150.0. The simulated Prisma takes NAT64 pools and refuses an ALG or a bypass on one (#59).

## 0.24.7 - Restart's four minutes — 2026-10-04

### Fixed
- A dataplane restart gets the time Prisma 0.149.33 takes to confirm it (up to about four minutes; prisma-web waits 310 s), and one that runs past that shows the router as in maintenance instead of as a failure (#58).

### Internal
- Integration notes read up to Prisma 0.149.33 (contract unchanged): the restart measured working end to end on 192.0.2.166 (#58).

## 0.24.6 - Restart as maintenance — 2026-10-04

### Fixed
- A dataplane restart that ran puts the router in maintenance until it answers again, whatever the router replied: up to Prisma 0.149.32 a restart that worked can answer `apply_failed` or lose the connection before the router has finished starting. Such a reply is now worded as "wait for it", not as a plain failure (#57).

### Internal
- Integration notes read up to Prisma 0.149.32 (contract unchanged), with the restart measured working on 192.0.2.166 (#57).

## 0.24.5 - Restart guarded through 0.149.31 — 2026-10-04

### Fixed
- The dataplane restart is refused on Prisma 0.149.30 and 0.149.31: on 192.0.2.166 it brought the dataplane up with its interfaces renamed, the saved configuration was refused and the router, managed through its dataplane, went off the network. 0.24.4 offered it there; it is offered from 0.149.32 (#56).

### Internal
- Integration notes read up to Prisma 0.149.30 (contract unchanged) (#56).

## 0.24.4 - Restart held again — 2026-10-04

### Fixed
- The dataplane restart stays refused on Prisma 0.149.29, whose restart fails at once on the router without running (measured on 192.0.2.166); it is offered from 0.149.30 (#55).

### Internal
- Integration notes read up to Prisma 0.149.29 (contract unchanged) (#55).

## 0.24.3 - Restart still held — 2026-10-04

### Fixed
- The dataplane restart stays refused on Prisma 0.149.28, whose restart never starts on the router (measured on 192.0.2.166); it is offered from 0.149.29 (#54).

### Internal
- Integration notes read up to Prisma 0.149.28 (contract unchanged), with the measurement: prisma-web's monitoring never lost the router's API during the attempt (#54).

## 0.24.2 - Restart held — 2026-10-04

### Fixed
- The dataplane restart stays refused on Prisma 0.149.27, which refuses it on the router (prismarouting #564); it is offered from 0.149.28 (#53).

### Internal
- Integration notes read up to Prisma 0.149.27 (contract unchanged): role and `operator` changes reach the router's API at once (#53).

## 0.24.1 - Quiet maintenance — 2026-10-04

### Fixed
- prisma-web leaves a router in maintenance alone: nothing before the time the router said it would be back, otherwise a check every 15 s growing to 60 s, and no telemetry stream until it is out. Calling it every 5 s during a restart could keep the API of Prisma 0.149.25 and 0.149.26 down (prismarouting #564) (#52).

## 0.24.0 - Operator — 2026-10-04

### Added
- On a router with Prisma 0.149.26 or newer, the router's access badge says whether prisma-web's account is an **operator** (it may upgrade, reboot, shut down and restart the dataplane). Where it is not, the System tab shows how the router's administrator grants it instead of the actions; checking for a release stays available to every account (#51).

### Fixed
- A dataplane restart is refused on Prisma 0.149.25 and 0.149.26, which stop the dataplane and never start it again (prismarouting #564). Its confirmation now says that a router whose management address is on a dataplane interface drops off the network, and a restart that loses the connection shows the router as in maintenance until it answers again (#51).

### Internal
- Client regenerated from the Prisma 0.149.26 contract; integration notes read up to 0.149.26. The simulated Prisma reports `can_operate`; the one with mTLS is a 0.149.26 router without `operator` (#51).

## 0.23.0 - System — 2026-10-03

### Added
- On a router with Prisma 0.149.25 or newer, administrators have a **System** tab: check for a release and upgrade to it, following each phase as it happens, and restart the dataplane, reboot or shut the router down. Each asks for the router's name; a refusal is shown in the router's words with what it means, and an unsaved configuration or a pending commit confirmed can be overridden. Every attempt is recorded in the audit log (#50).
- The router shows as **in maintenance** from an upgrade's start until its API is back, and after a reboot or a shutdown until it answers again (#50).
- These calls are root's on the router today, so the router may refuse them to prisma-web's account; the page says so.

### Internal
- `POST /api/routers/{id}/system/{reboot,shutdown,restart-dataplane}`, `GET`/`POST /api/routers/{id}/system/upgrade` (the run as Server-Sent Events); the fleet status carries `maintenance`. The simulated Prisma runs them (nothing really reboots) and the one with mTLS refuses them as the real router does. `--lab` reads the upgrade status and checks for a release only (#50).

## 0.22.0 - Live log — 2026-10-03

### Added
- On a router with Prisma 0.149.25 or newer, the CGNAT screen has a **Live log**: the port blocks the router hands out and takes back as it exports them (subscriber, public address and ports, pool), filtered by subscriber, public address and port, event or pool, with what each log stream delivered and how many events the page missed. It is an operator's, each watch is recorded in the audit log with its filters, and a watch lasts at most 30 minutes; stopping or leaving the page ends it on the router (#49).

### Fixed
- The audit log's action filter found nothing for an action with an underscore in its name (#49).

### Internal
- `GET /api/routers/{id}/logging/watch` relays `TelemetryService.WatchLogging` as Server-Sent Events. The simulated Prisma streams allocations and releases; `--lab` takes a 3 s watch, read only (#49).

## 0.21.0 - Clears — 2026-10-03

### Added
- On a router with Prisma 0.149.25 or newer, the VTY's `clear` lines are a button where the object is shown: the interface counters (Interfaces), a BGP session soft, soft in, soft out or hard, the OSPF process, an OSPF neighbor and an IS-IS adjacency (Routing), and a subscriber's sessions (CGNAT lookup). Each asks for a confirmation that says what it disrupts, is offered to operators and above, and is recorded in the change log, refused or not; a refusal is shown in the router's words. Older routers are offered none (#48).

### Internal
- Client regenerated from the Prisma 0.149.25 contract; integration notes read up to 0.149.25. The fleet status carries the health of the router's `SystemService`. The simulated Prisma answers `Clear`; `WatchLogging` and `SystemService` answer *unimplemented* until their own issues (#48).

## 0.20.0 - Schema positions — 2026-10-03

### Changed
- On a router with Prisma 0.149.24 or newer, the Settings editor reads the grammar's new shape, where each value says where it stands among the words, so lines such as `neighbor 192.0.2.10 remote-as 65000` and `0.0.0.0/0 next-hop 192.0.2.10` match their statements again. Older routers are read as before (#47).

### Fixed
- A BGP neighbor's route map or prefix list in a family asks for its direction (`NAME in` or `NAME out`), as the router requires; a bare name was refused at the commit (#47).
- An OSPF area is added with its type (stub or nssa, optionally without summaries); a bare `area X` is not a statement of the router (#47).

### Internal
- Client regenerated from the Prisma 0.149.24 contract; integration notes read up to 0.149.24. The simulated Prisma answers the new schema shape and *unimplemented* for the new typed objects (#47).

## 0.19.0 - Typed configuration — 2026-10-03

### Changed
- On a router with Prisma 0.149.20 or newer, the interface, pool and log collector forms read and write the configuration as fields; from 0.149.22 the static route and BGP neighbor forms too. The review shows the lines the router wrote for them. Routers without those calls keep the line forms (#46).
- A BGP neighbor is removed the way the router removes it cleanly: with the typed call where it has one, statement by statement on 0.149.20 to 0.149.22, and a plain `no neighbor` before or from 0.149.23 (#46).
- What a routing block holds that no form field takes is shown read only (#46).

### Fixed
- A BGP password is never read or shown; leaving the field empty keeps the current one (#46).

### Internal
- Client regenerated from the Prisma 0.149.22 contract (additions only); integration notes read up to 0.149.23. A third simulated Prisma without the typed calls keeps the line forms tested (#46).

## 0.18.1 - Real box grammar — 2026-10-03

### Fixed
- On a router whose grammar comes from its GetSchema, static routes, BGP neighbors and syslog collectors were read only in Settings: the box's schema writes them in shapes the editor did not read. Every operator line of the test box now matches its setting (#45).

## 0.18.0 - Grammar from the router — 2026-10-03

### New
- **Settings** takes its grammar from the router itself on Prisma 0.149.20 or newer (`GetSchema`), and says where it came from (#44).
- **Check with the router:** a setting can be checked by the router's own VTY before it joins the changes; nothing is staged by the check (Prisma 0.149.20 or newer) (#44).
- The box's own lines (FRR's logging, the box's VRF) are shown read only with the router's reason (#44).

### Fixed
- Reads of the running configuration wait up to 120 s: before Prisma 0.149.21 an account without a configuration role took about 90 s for them and failed (#44).
- `<A.B.C.D|X:X::X:X>` values (either family) are recognised in the structured editor (#44).

### Internal
- Client regenerated from the Prisma 0.149.20 contract (additions only); integration notes read up to 0.149.21. The syslog-disable guard reads the configured collectors from the box (#44).
- Builds cache their compiled artifacts per compose project, and the mock image is named after the project: two checkouts building at once no longer reuse each other's output (#44).

## 0.17.0 - Routing forms — 2026-10-03

### New
- **BGP:** global settings, and the neighbors with their live state beside their configuration: add, change, shut down and remove a neighbor (remote AS, peer group, description, password, update source, multihop, timers, maximum prefixes, next hop self, BFD), and per IPv4 and IPv6 unicast its activation, route map, prefix list and soft reconfiguration; networks, aggregates and redistribution per family. A router without BGP can start it from a small form (#42).
- **OSPF and OSPF6:** router ID, areas, OSPFv2 networks, redistribution, and per interface its area, cost and passive switch (#43).
- **Static routes:** IPv4 and IPv6, by next hop or interface, with distance, tag and description (#43).
- Changes go through the usual review; the forms are offered to operators whose box account is an administrator (#42, #43).

## 0.16.0 - CGNAT forms — 2026-10-03

### New
- **CGNAT settings:** timeouts, block hold-down, inside and outside interfaces, subscriber identity, session table and memory, from one form (#41).
- **Pools:** add, change and remove a pool from a form: inside and outside prefixes, block size, mode, policy, limits, ports, alarms, filtering, TCP MSS and the ALGs. A change that remaps subscribers (a new block size, a prefix change, a removal) is announced in the form before the review (#41).
- **Log collectors:** syslog, IPFIX over TCP and IPFIX over UDP set or disabled from a form next to the log export card; disabling a syslog that was never enabled is warned about first (#41).
- Forms are offered to a box account that is an administrator or a CGNAT operator (#41).

### Fixed
- In the structured editor, values written `<on|off>` were read as two words, so no ALG setting matched its statement (#41).
- A refusal in the review is scrolled into view (#41).

## 0.15.0 - Interface forms — 2026-10-03

### New
- **Interfaces:** one form per port and per bundle: description, MTU, enabled, IPv4 and IPv6 addresses side by side, VRF, CGNAT side, uRPF, router advertisements, VLAN, Linux name and MAC; for a bundle its member ports, LACP mode and rate, and load balancing. A new bundle can be created. The form shows the exact lines it will send, and wrong addresses (family, network or broadcast, overlap with another interface in the VRF, duplicates) are refused before anything is sent. Changes go through the usual review (#40).

### Changed
- The Settings page opens straight on one instance (`?at=`), so the interface form links there for the statements it does not show (#40).
- The MTU in the form stays 1280-9216, IPv6's minimum, although the VTY's grammar accepts from 576 (#40).

## 0.14.0 - Settings — 2026-10-03

### New
- **Settings** tab per router: every part of the configuration (system, interfaces, CGNAT and its pools, BGP, OSPF, IS-IS, static routes, RPKI, policies, route-maps, users, SNMP) is listed with what is set, and every setting can be added, changed or removed through a form generated from the VTY's own grammar, with values checked by type before anything is sent. Changes accumulate and go through the usual review: diff, check, gates and commit confirmed (#39).

### Internal
- The VTY's grammar is extracted from the vendored Prisma coverage map (`scripts/config-grammar.py`); the configuration is read as a tree and each line matched to its statement. 26 of 29 lines of the lab box's configuration match; the other three are box-owned and read-only (#39).

## 0.13.0 - Commit facts from the box — 2026-10-03

### New
- The configuration editor shows when Prisma closes the change if it is left idle (Prisma 0.149.18 or newer) (#37).
- The pending commit-confirmed banner warns when the deadline has passed and the box failed to roll back (#37).

### Fixed
- The pending commit-confirmed banner no longer disappears when the back end restarts during the window: it is read from the box (Prisma 0.149.18 or newer) (#37).
- A candidate the box does not know (closed elsewhere) is no longer reported as expired (#37).

### Internal
- Client regenerated from the Prisma 0.149.18 contract (additions only). Refusal reasons, the candidate expiry and the pending window come from the box; the previous rules remain for older boxes (#37).

## 0.12.1 - Prisma API coverage — 2026-10-03

### Internal
- Prisma 0.149.17 is followed: the guide is re-vendored and the Prisma's API coverage map (which VTY command the API reaches, and how) is vendored as `docs/prisma-api-coverage.md`. The contract is unchanged (#36).

## 0.12.0 - Plaintext opt-in — 2026-10-02

### Changed
- Plain `http://` (gRPC without TLS) is accepted only with `PRISMA_ALLOW_PLAINTEXT=true`, which `.env.example` sets for the simulated Prismas. A real Prisma only speaks mTLS. With it off, an `http://` address is refused with what to do instead, and an `http://` router already registered is shown offline with the reason. **Upgrading an install that uses the mocks:** add `PRISMA_ALLOW_PLAINTEXT=true` to `.env` (#35).

### Fixed
- A router that cannot be dialled (plaintext refused, a TLS profile gone) no longer makes the whole fleet status fail; it is listed with the reason (#35).
- The README gave `http://` for the second simulated Prisma; it is `https://` with the `dev/mock` profile (#35).

### Internal
- Prisma 0.149.16 is recorded in the integration notes: contract and guide unchanged; `monitor cgnat logging` is VTY only (#35).

## 0.11.0 - CGNAT log export — 2026-10-02

### New
- **Log export** card on the CGNAT tab (Prisma 0.149.15 or newer): syslog and IPFIX over TCP and UDP, who carries each stream, its collector and connection, whether it is delivering and why not, records and their rate, what was sent, the backlog and spill against its cap, drops, the box-wide counters and the recent log export events (#34).
- A stalled log export is flagged in the fleet and on the router page, apart from the router's own state (#34).

### Internal
- Client regenerated from the Prisma 0.149.15 contract (additions only). The simulated Prisma implements the log export, with a stall hook. Log export events are kept per router and do not go to the change log. `--lab` no longer fails its history check right after the box reboots (#34).

## 0.10.0 - Per-router access — 2026-10-02

### New
- **Router access** on the Users screen: an administrator can change a user's role on one router, up or down, or hide that router from them. With no change, the global role applies everywhere, as before. A hidden router disappears for that user from the fleet, the menus, its pages and the change log. Granting and revoking are logged (#6).

### Changed
- Editing or removing a router's registration requires the global administrator role; a per-router grant never gives it (#6).
- The router screens (configuration, interfaces, console, policy test) follow the user's role on that router (#6).

### Internal
- Migration `0005_router_access`. `scripts/e2e.py` has 121 checks and the browser tests 8. Prisma 0.149.14 is recorded in the integration notes (#6).

## 0.9.2 - Prisma 0.149.13 notes — 2026-10-02

### Internal
- Prisma 0.149.11 to 0.149.13 are recorded in the integration notes: contract and guide unchanged, nothing to change in prisma-web. The read-only lab checks pass against the lab box on 0.149.13 (#33).

## 0.9.1 - Prisma 0.149.10 notes — 2026-10-02

### Internal
- Prisma 0.149.9 and 0.149.10 are recorded in the integration notes: contract and guide unchanged, and nothing to change in prisma-web (#32).

## 0.9.0 - Reopen on a moved base — 2026-10-02

### New
- When a commit is refused because the router's configuration changed since the change was opened (another operator, someone at the prompt), the review offers **Reopen and apply again**: a new change on the current configuration with the same edits applied again, and a new review of the new diff. Nothing is committed on the way, and a line the new configuration refuses is shown like any refusal, with its lines back in the form. The interfaces page does the same for its edits (#10).

### Changed
- Such a commit answers 409 `candidate_stale` instead of the box's generic refusal (#10).

### Fixed
- The review dialog starts clean for every change instead of keeping the previous one's error and acknowledgements (#10).

## 0.8.3 - Syslog disable guard — 2026-10-02

### Fixed
- On a Prisma older than 0.149.8, a commit that disables a syslog that was never enabled is refused with the reason: on those boxes it stops the dataplane until a reboot (prismarouting #551). It goes through on 0.149.8 or newer, or when a syslog collector is configured (#31).

### Internal
- Prisma 0.149.8 is recorded in the integration notes; contract and guide unchanged (#31).

## 0.8.2 - Browser tests — 2026-10-02

### Internal
- Browser tests of the front end with Playwright (`scripts/ui-tests.sh`): gates keep Apply disabled, a VTY refusal shows its path and line, the pending-commit banner counts down and goes away, the Pools table is drawn, and the home page keeps its layout after a reload. Each test was shown to fail with its behaviour removed (#5).
- Prisma 0.149.7 is recorded in the integration notes: contract and guide unchanged, and its new logging counters are not in the API yet (#30).

## 0.8.1 - Prisma 0.149.6 notes — 2026-10-01

### Fixed
- A configuration commit made on the device right after an action through the web is logged again. The web's own commit is now recognised by its revision, not only by an 8 s window that swallowed both (#30).

### Internal
- Follows Prisma 0.149.6: the API guide is re-vendored, and `docs/prisma-integration.md` records the vendored release and what the Prisma's new `docs/clients.md` says up to 0.149.6. The contract is unchanged (#30).

## 0.8.0 - Prisma 0.149 screens — 2026-10-01

### New
- Router dashboard: memory (used, total, hugepages) and a **Dataplane load** widget with one bar per worker, full at 0.5 busy (VPP's saturation), plus vectors per call and loops per second. Also available on the homepage (#25).
- Interfaces: link speed and utilization. An unknown speed (0, or VPP's 4294967295000) shows no percentage (#25).
- Charts keep their past across restarts: on every connection the back end fills the series from the box's own 24 h history, then follows the live stream (#26, closes #7).
- **Routing** tab: a typed route table with prefix search, VRF, family and protocol filters, selected-only, server-side paging and the snapshot time, plus a RIB/FIB summary per protocol. Older boxes keep the text view (#27).
- The account and role each Prisma gives prisma-web are shown in the connection test, the router list and the router page. With a read-only login the change actions are disabled and the back end refuses the changes itself (#28, closes #12).
- The fleet monitor uses the standard gRPC health check: a box whose dataplane statistics do not answer shows as **not serving** with the reason, not as offline (#29).

### Changed
- A candidate idle for 25 minutes (from its last action, under the box's 30) is expired, and a candidate the box already closed answers with that reason instead of "not found". The configuration screen offers to reopen and apply the same lines again (#11).
- An rpc an older box does not implement answers 501 `router_unimplemented` instead of 502 (#27).

### Internal
- The simulated Prisma implements GetHistory, RouteService, WhoAmI (role from the client certificate's CN), the health service and idle candidate expiry. New dev profile `dev/readonly`. `scripts/e2e.py` has 97 checks and `--lab` 21, passed against the lab box on Prisma 0.149.4 (#24).

## 0.7.2 - Prisma 0.149.2 contract — 2026-10-01

### Internal
- Client regenerated from the Prisma 0.149.2 contract: memory and worker load, link speed, commit revision in events, telemetry history, routes, account role and the standard health check. No screen uses them yet (#23).
- A field added to an existing Prisma message no longer breaks the build. Every message built in the back end and the simulated Prisma leaves new fields at their default (#23).
- Fixed after 0.7.1 without a release of its own: the documentation records that Prisma 0.148.13 lifted the `then reject` + `from policy` limit.

## 0.7.1 - Default gRPC stubs — 2026-10-01

### Internal
- An rpc that the simulated Prisma does not implement now answers `UNIMPLEMENTED`; before, any new rpc in an existing Prisma service broke the build. This lets prisma.v1 keep its services grouped by domain (#22).

## 0.7.0 - Routing policies — 2026-10-01

### New
- **Policies** tab per router: every routing policy with its terms, default action, where it is applied and its VTY text (#21).
- Per-term counters at each place a policy is applied. "no counter" is shown apart from 0, and a term that compiles to nothing at a use is marked (#21).
- Policy test: simulate a policy on a described route, or on one read from the router's RIB, at a given attach point. It shows the verdict, the deciding term, every step and the route before and after the sets. Needs Prisma 0.148.12 or newer (#21).

### Internal
- Client regenerated from the Prisma 0.148.12 contract (three new read-only rpcs). The mock implements them. `scripts/e2e.py` has 63 checks, and `--lab` has 14 checks, passed against the 0.148.12 lab box (#21).

### Limits
- A `then reject` term with `from policy X` rejects more than X accepts on the Prisma until 0.148.13 (Prisma #542); prisma-web shows what the box answers (#21).

## 0.6.0 - Uptime breakdown — 2026-10-01

### New
- Uptime card per router: since when the box, the dataplane, the routing daemons and the management container run, why the box last booted (as recorded by the box) and when the running release was installed. Needs Prisma 0.148.7 or newer (#20).
- Warning when the dataplane restarted by itself after the box booted, in the router dashboard and in the fleet: every session it carried was dropped (#20).

### Internal
- Client regenerated from the Prisma 0.148.7 contract (additions only); unset timestamps reach the UI as `null` and are shown as "unknown" (#20).
- `prisma-mock-2` simulates a dataplane restart (`MOCK_DATAPLANE_RESTARTED=1`). `scripts/e2e.py` has 55 checks, and `--lab` has 12 checks, passed against the 0.148.7 lab box (#20).

## 0.5.0 - English — 2026-10-01

### Behaviour changes
- prisma-web is now written in **English**: every screen, message, error and toast, the documentation and the source comments. Dates and numbers are formatted as en-US (#15, #16, #17, #18, #19).
- Error messages returned by the API are in English. Clients that matched the Portuguese texts need to match the new ones (#17).
- `docs/arquitetura.md` and `docs/prisma-integracao.md` are now `docs/architecture.md` and `docs/prisma-integration.md` (#19).
- The simulated Prismas are now named `prisma-hq` and `prisma-branch`, and the development TLS profiles `dev/other-ca` and `dev/intruder` (#17).

### Internal
- `scripts/check-docs.py` enforces English in every `*.md` file and source comment; tool-generated files have their own exception block in CONTRIBUTING (#16).
- Fixed after the 0.4.2 release, without a release of their own: the Prisma 0.148.6 behaviour (hostname filled directly; `Show` no longer blocks the reads, measured on the lab box) is recorded in the documentation.

### Limits
- Issues #1–#14, the releases published before this one and their names stay in Portuguese, as historical record. So do the comments of SQL migrations already applied, which sqlx checksums, and the audit rows written before the change (#15, #17).

## 0.4.2 - Console sem falso offline — 2026-10-01

### Fixed
- A long-running console command, such as `ping` or `traceroute`, made the router appear **offline** on Prisma 0.148.4 and 0.148.5, which serve one call at a time per account. It now appears as **busy (console)**, with the latest data (#14).

### Internal
- The simulated Prisma reproduces the one-call-at-a-time lock and a `ping` with `count` that really takes time (#14).
- Proto and API guide updated to Prisma 0.148.5, which only changes comments. The lab on 0.148.5 passed `--lab` (`fix/proto-0.148.5`).

## 0.4.1 - Hostname do Prisma — 2026-10-01

### Fixed
- The name of Prisma 0.148.4 routers was shown empty: their API returns an empty hostname (a Prisma bug, fixed in 0.148.6). prisma-web now takes the name from the running configuration, read at most every 10 min (#13).
- "Restart pending" now reads "reboot pending to finish the upgrade" and explains that the dataplane only switches version on reboot (#13).

## 0.4.0 - mTLS com o Prisma real — 2026-10-01

### Behaviour changes
- prisma-web connects to a real Prisma over **mTLS**. Each router chooses a TLS profile (a host certificate directory, mounted read-only) and the server name in the certificate. The connection test shows the account (CN) used (#4).
- `https://` requires a TLS profile, and `http://` is only for the simulated ones (#4).
- `prisma-mock-2` now requires mTLS like the device. The development certificates are generated by the `dev-certs` service (#4).
- The internal `tap*` interfaces that Prisma 0.148.4 lists are hidden until 0.148.5 (#4).
- The traffic chart starts on an interface with link (#4).

### Fixed
- The documentation said the Prisma API existed in 0.148.3, from a reading taken in the middle of an upgrade. It exists from 0.148.4 onwards (`fix/api-desde-0.148.4`).
- The Prisma team's answers to the integration questions were recorded in `docs/prisma-integration.md` (`fix/api-desde-0.148.4`).

### Internal
- `scripts/e2e.py`: 49 checks, including the mTLS refusal cases, and the read-only `--lab` mode for a real Prisma (10 checks passed against 0.148.4) (#4).

### Limits
- Replacing or adding certificates requires access to the host, not to the screen (#4).

## 0.3.1 - Guia da API do Prisma — 2026-10-01

### Behaviour changes
- The simulated Prisma prints and accepts interface configuration the way the real device does: `ipv4 address` (no longer `ip address`), `shutdown` before `mtu`, and the block closed with `exit` (#9).

### Fixed
- The README said a real Prisma could be registered with `http://`. The API guide shows that the Prisma server only accepts mTLS, so that only works after #4 (#9).

### Internal
- Official API guide (`docs/prisma-api.md`) and newest proto copied without changes. The generated code is identical to the previous one (#9).
- Questions to the Prisma answered, with the source of each answer, in `docs/prisma-integration.md` (#9).
- Version format: tag `X.Y.Z`, release `X.Y.Z - name`, patch as a pre-release and major forbidden. Previous tags and releases migrated (#8).

## 0.3.0 - Integração gRPC — 2026-10-01

### Breaking changes
- prisma-web now talks to the Prisma **only over gRPC** (`prisma.v1`). The JSON contract and the access token no longer exist. Routers already registered need the gRPC address (`http://host:50051`), and `https://` is refused until mTLS exists (#4) (#3).

### New
- Changes through the VTY model: candidate, diff, `commit check`, explicit confirmation of the `remap`/`cutoff`/`diverge` gates and `commit confirmed` with a warning and countdown. The Prisma undoes the change by itself if nobody confirms (#3).
- VTY refusals are shown with the message, the path and the line cited (#3).
- New per-router screens: Configuration (running, revisions, rollback, editor, save for boot), CGNAT (pools and subscriber lookup), Routing (BGP, OSPF, IS-IS, VRRP, bundles and routes) and Console (#3).
- Traffic and CGNAT charts fed by the Prisma's telemetry. The new widgets are CGNAT and BGP neighbors (#3).
- The change log stores the diff of each commit, the confirmations, the console commands and the device's own events, such as the automatic rollback (#3).
- The comment of every commit carries `[prisma-web:<user>]` for the device's audit trail (#3).

### Fixed
- The Pools table was hidden on the CGNAT screen by a layout problem (#3).

### Internal
- gRPC client generated from the proto with protox, without `protoc`. gRPC mock of the three services (#3).
- `scripts/e2e.py` (40 checks through the API) and `scripts/check-docs.py` (CONTRIBUTING rules) (#3).
- Adoption of CONTRIBUTING: documentation, issues and releases. Versions 0.1.0 and 0.2.0 were recorded retroactively (#1, #2, #3).

### Limits
- No TLS/mTLS (#4). The chart history lives in memory and resets when the back restarts (#7). Roles apply to all routers (#6).

## 0.2.0 - Vários Prismas e homepage — 2026-10-01

### New
- Several Prismas: registration with a connection test, fleet status cached (from ~3 s to 4–7 ms with one router offline) and a change log per router (#2).
- Widget homepage, saved per user (#2).

### Limits
- Roles apply to all routers.

## 0.1.0 - Estrutura inicial — 2026-09-30

### New
- First version: separate containers (proxy, front, back, db, mock), IPv4 and IPv6 access, local accounts with Argon2id, change log, dashboard with charts (#1).
