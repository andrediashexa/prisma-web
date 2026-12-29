# prisma-web architecture

**TL;DR:** the Rust back is the only piece that talks to the Prismas. For each registered router it
keeps a gRPC channel, a telemetry stream and the cached status. To the front it serves a REST API.
Changes follow the VTY model (candidate, diff, check, commit confirmed), and each candidate belongs
to the web user who opened it. The chart history is built in the back, in memory, from the
telemetry counters, and filled from the box's own history on every connection; beyond 24 hours
the charts read the history stored in PostgreSQL, a row a minute and a row an hour (#176). A separate
`updater`, the only service with the Docker socket, updates prisma-web itself to a signed release
when a global administrator asks (#103).

The key words MUST, MUST NOT, SHOULD and MAY follow [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119).

| 5W2H | |
|---|---|
| **What** | How the back talks to the Prismas and why each piece is the way it is. |
| **Why** | Whoever changes the integration needs to know what was decided and what was discarded. |
| **Who** | Whoever develops prisma-web or the management side of the Prisma. |
| **Where** | `back/crates/server` (bridge), `back/crates/prisma-proto` (generated code), `back/crates/prisma-mock` and `back/crates/updater` (the self-update, #103). |
| **When** | Since version 0.3.0 (issue #3). |
| **How** | Sections below. |
| **How much** | Per router: one HTTP/2 channel, one telemetry stream every 5 s, 24 h of history in memory, and a row a minute (7 days) and an hour (400 days) per interface in PostgreSQL. |

## Contract

The contract is the Prisma's proto and its API guide, in the repository
`andrediashexa/prismarouting`. It is **not committed here** (#91): `scripts/fetch-contract.sh` fetches
the release named in `prisma-contract.lock` (today `v0.156.16`) into git-ignored paths
(`back/proto/prisma/v1/prisma.proto`, `docs/prisma-api.md`, `docs/prisma-api-coverage.md`), checks
each file against the sha256 the lock lists, and generates the structured editor's grammar from the
coverage map. The files are the Prisma's, unchanged and already in English, so they need no
language exception in CONTRIBUTING. The `prisma-proto` crate generates the types, clients and
servers with `tonic` and `prost`. The `.proto` is compiled by **protox** (pure Rust), so the build
does not depend on `protoc` in the image.

| Decision | Rejected | Why |
|---|---|---|
| Fetch the contract pinned by release and sha256 | A copy committed in `back/proto` (until #91); a submodule of the Prisma repository | The repository went public (#91) and the contract is the Prisma's to publish. The lock keeps the build reproducible: a file that does not match its sha256 stops it. CI fetches with a read-only deploy key, or anonymously while prismarouting is public. |
| `serde::Serialize` generated on the proto types | Hand-written DTOs | The JSON the front receives is the contract itself, with no third description to maintain. |
| REST API between front and back | gRPC-web directly from the browser | Authentication, roles, candidate ownership and auditing MUST stay in one place, and the browser MUST NOT reach the Prismas. |

### Keeping up with the contract

`prisma.v1` only grows, and prisma-web is built so that growth never breaks its build: the server
traits get a default for every rpc, answering `UNIMPLEMENTED` until the mock implements it (#22),
and every proto struct literal in the back end and the mock ends with `..Default::default()`, so a
field added to an existing message is simply left at its default (#23). A new rpc or field reaches
the UI only when a change uses it.

## mTLS with the Prismas

The Prisma only accepts mTLS, and the account used on the device is the CN of the client
certificate. The certificates live **in files on the host**, mounted read-only in the back at
`/run/prisma-tls/host`. Each router points to a **profile**: a subdirectory with `ca.crt` and a
`<name>.crt`/`<name>.key` pair. It also stores the name the server presents (`domain_name`,
`prisma-api` on the Prisma).

| Decision | Rejected | Why |
|---|---|---|
| Profile in files, mounted read-only | Uploading the certificate and key through the screen, with the key encrypted in the database | The key never goes through the browser, the API or the database backups. The Prisma team explicitly asked to keep it out of the repository and the image. |
| One profile per router | A single global identity through environment variables | Serves several Prismas, with different CAs and accounts. |
| `https://` MUST have a profile, and `http://` MUST NOT | Accepting TLS without a client certificate | The Prisma refuses a client without a certificate, and a middle ground would only postpone the error. The rule is also in the database (`routers_tls_consistent`). |
| `http://` only with `PRISMA_ALLOW_PLAINTEXT=true` | Accepting `http://` everywhere | Plaintext exists for the simulated Prismas; a real one only speaks mTLS, and a router registered as `http://` failed with handshake errors instead of a clear refusal (#35). With the flag off, an existing `http://` router is listed offline with the reason and never dialled; a router that cannot be dialled no longer fails the whole fleet. |

The profile id comes from the client and is validated against path traversal (`tls::tests`). The
profile listing shows the account (CN), the CA and the validity, but never the contents of the
files.

`prisma-mock-2` serves mTLS like the real Prisma. The `dev-certs` service generates a development
CA and five profiles: `dev/mock` (valid), `dev/other-ca` (the client MUST refuse the server),
`dev/intruder` (the server MUST refuse the client), `dev/readonly` (CN `noc`, which the mock maps
to a read-only login) and `dev/cgnat` (CN `cgnat-ops`, a cgnat-operator, whose edits outside
`nat > cgnat` the mock refuses like the box, #41). `scripts/e2e.py` checks all five. The mock takes the account from the client
certificate's CN like the box, and its roles from `MOCK_ACCOUNTS`.

## Builds

A release runs the signed images CI pushed for its tag (`ghcr.io/andrediashexa/prisma-web-*`,
#103, `docs/deploy.md`). Built on the host, the images are tagged `local-<compose project>`, so a
test stack's build never replaces the running stack's image. The Rust images cache their compiled
artifacts per compose project (`CACHE_ID`, set from `COMPOSE_PROJECT_NAME`), and the mock image is
named after the project. Two checkouts building at
once (a test stack and the running one) otherwise shared one cargo target directory, and cargo's
file-time fingerprints then reused one branch's build-script output for another's sources (#44).

## Fleet status

The monitor queries `GetVersion`, `GetSystem` and `GetSessionsSummary` of every router in parallel,
every 5 s, with a 4 s limit, and the interface reads that cache. Alongside them it asks the
standard health check (`grpc.health.v1`) for `prisma.v1.OperationalService`: a box that answers
`NOT_SERVING` is shown as *not serving* with the reason (its dataplane's statistics do not
answer), not as *offline*. A box without the health service reports no health and is judged by
the reads alone (#29). It also asks `prisma.v1.LogExport` (Prisma 0.149.15): `NOT_SERVING` there
means a configured CGNAT log stream is stalled and is shown as *log export stalled*, separately
from the router's own state (#34). The mock's `Show "mock stats-segment down|up"` simulates it for e2e. The first query of a newly
registered router happens in the request itself.

Measurement from version 0.2.0, still valid: with one router down, the status dropped from about
3 s (the timeout wait) to 4 to 7 ms.

## Telemetry

```mermaid
sequenceDiagram
    participant B as back
    participant P as Prisma
    B->>P: GetHistory(since = newest sample held, counters, CGNAT)
    P-->>B: HistorySample × n (one a minute, oldest first)
    Note over B: rates between consecutive minutes,<br/>appended after what each series holds
    B->>P: Subscribe(interval 5000 ms, counters, CGNAT, events, logging_events)
    loop every 5 s
        P-->>B: InterfaceBatch (absolute counters)
        Note over B: rate = Δbytes × 8 / Δt<br/>counter lower than the previous one: drop the sample
        P-->>B: CgnatTotals
    end
    P-->>B: Event (commit, confirm-pending, confirmed, rolled-back, saved)
    Note over B: becomes box.* in the change log<br/>(the echo of the web's own action is suppressed)<br/>log-* events: kept per router, not logged
    B--xP: stream drops
    Note over B: reconnects after 2 s, doubling up to 30 s,<br/>forgets the last sample and backfills the outage
```

- **History in memory (24 h), backfilled from the box:** storing it in PostgreSQL was rejected,
  because it would be 17,280 samples per interface per day just to feed charts. Since Prisma
  0.149.2 the box keeps its own 24 h at one sample a minute (`GetHistory`), so before each
  `Subscribe` the back reads the samples newer than the newest it holds and turns them into rates
  with the same reset rule. A restart of the back costs the 5 s resolution of the past, not the
  past itself (#26). Charts are downsampled by time, so minute and 5 s samples share one series.
  Covered by `telemetry::tests::history_backfills_rates_skips_resets_and_never_duplicates`.
- **The long history in PostgreSQL (#176):** a chart beyond the last 24 hours, or a range typed
  by hand, reads `traffic_minute`/`cgnat_minute` (one row per interface a minute, the average and
  the highest sample; kept `HISTORY_MINUTE_DAYS`, 7) or `traffic_hour`/`cgnat_hour` (an hour each,
  from its minutes; `HISTORY_HOUR_DAYS`, 400). Five-second samples are still not stored: a minute
  holds what a week's chart needs, 1,440 rows a day per interface. `history::run` wakes a few
  seconds into each minute, writes the minutes that closed in memory, three more before them for
  late samples, and the whole day the first time (the box's refill). It also writes again from
  where `GetHistory` refilled after an outage (`Telemetry::minutes`). Each write recomputes the
  touched hours from their minutes, so the current hour is always readable, and an hour's pass
  prunes both. The routes take `minutes` (1 to a year) or `from`/`to` (RFC 3339): a window that
  starts within the last 24 hours reads the memory as before. An older start reads the minutes
  while they are kept, else the hours, in whole-minute or whole-hour steps for at most 180 points
  (`history::plan`, `date_bin`). `source` says which one answered. A backwards range, or one
  older than the hours are kept, is refused (422). Covered by `history::tests`,
  `telemetry::tests::minutes_group_whole_minutes_only` and
  `routes::ops::tests::a_window_is_the_last_minutes_or_a_range_within_the_history`.
- **A dataplane restart takes the stream again (#139):** a box before Prisma 0.160.6 kept serving
  a stream opened before its dataplane restarted from the dead dataplane's statistics, so the
  traffic read 0 until the stream ended (prismarouting #709). The monitor compares each reading's
  `GetSystem.dataplane_started` with the last one (`registry::dataplane_restarted`); when it moved,
  it rings the router's `Notify` and the collector drops its stream and subscribes again at once,
  its history backfilled. A first reading, or one whose `GetSystem` was not read, is no restart.
- **Counter reset:** a reboot or a `clear counters` must not turn into a traffic spike. The sample
  is dropped and becomes the new baseline. This is covered by the test
  `telemetry::tests::counter_reset_produces_no_sample`.
- **Echo:** a `commit` event whose revision prisma-web committed itself is its echo and does not
  create a second log entry; any other revision is a change made on the device, even right after a
  web action (#30). Other events (confirmation, save) and a commit event without a revision count
  as the echo when they arrive up to 8 s after a web action. Covered by
  `telemetry::tests::own_commit_is_matched_by_revision_not_by_time`.
  `rolled-back` is the exception: it always goes into the log, because nobody asked for it.

## Uptime breakdown

From Prisma 0.148.7, `SystemInfo` says since when each part of the box runs: the kernel boot, the
dataplane (VPP, by its own clock), the routing daemons, the management container, why the box last
booted (verbatim, never guessed) and when the running release was installed. `dataplane_restarted`
is true when the dataplane started more than five minutes after the box, which means it restarted
by itself and dropped every session it carried. prisma-web shows the breakdown in the router's
Uptime card and warns in the fleet and in the router dashboard when the dataplane restarted (#20).
A field the box could not read is unset and MUST be shown as unknown, never as zero or as 1970;
`crate::ser::timestamp` serializes an unset timestamp as `null`.

## Routing policies

From Prisma 0.148.12 the back end passes three read-only rpcs through (#21): `ListPolicies`
(`GET /api/routers/{id}/policies`), `GetPolicyCounters` (`GET …/policies/counters?policy=`) and
`TestPolicy` (`POST …/policies/test`, operators only, since it makes the box work even though it
changes nothing). The Policies tab shows each policy with its terms, default action, where it is
applied and its VTY text; the counters per attach point, where `counted = false` is shown as
"no counter" (the daemon reported no such map, which is not zero) and `compiled = false` as "not
compiled here"; and a test form with the verdict, the deciding term, every step and the route
before and after the sets. A `then reject` term with `from policy X` is not special-cased. Before
Prisma 0.148.13 the box rejected more than X accepts (Prisma #542). From 0.148.13 it rejects only
the routes X accepts, and the routes X rejects continue to the next term, as in Junos. A commit is
still refused when X itself holds a `from policy` term that is not `accept` (the VTY says why), and
a policy literally named `X-SUB` or `X-NOT` may collide (Prisma #543, open).

Since #89 the tab is a menu - **Policy** (all of the above), **Prefix-list** and **BGP community** -
each a page under `routers/[id]/policies/`, in the sidebar as a sub-menu and in a row above the page
(`components/sub-nav.tsx`, shared with Routing). `policies/layout.tsx` holds
`components/policies/policies-context.tsx`: GetConfig's `policy` and `frr_lists` areas (Prisma
0.149.24) read once, the staged changes and their review. policy-options' `prefix-list`,
`community`, `large-community` and `extended-community` are shown with their members and the
policies that name them - read from ListPolicies' text (`from <kind> <name>`, `set <kind> add|set|delete
<name>`), so it holds on any box - and an administrator of the box adds and removes members and
lists. They are written as lines, as the contract writes policy-options: a prefix-list's networks in
its own mode (`policy-options > prefix-list <name>`), a community as one `members` line, rewritten
whole (`no community X`, then the line), since the contract does not say whether a second line adds
or replaces. A list a policy names asks before it is removed. FRR's own `ip`/`ipv6 prefix-list` and
`bgp community-list`/`large-community-list` are shown read only; a box before 0.149.24 answers 501
for the areas and the pages say it does not report the lists. `front/src/lib/policy-lists.ts` holds
the checks of a member by kind and the lines.

## Routing table

From Prisma 0.149.2 the back end passes `RouteService` through (#27): `ListRoutes`
(`GET /api/routers/{id}/routes?vrf=&family=&prefix=&protocol=&selected=&page_size=&page_token=`)
and `GetRouteSummary` (`GET …/routes/summary?vrf=`), both open to every role, like the other
reads. A full table holds about a million routes, so the back end MUST NOT read it whole: each
request is one `ListRoutes` call, one page of the box's snapshot. `page_size` is capped at 5000,
Prisma's own ceiling, and it is per call, so a token request sends it again; the filters belong
to the snapshot and a token ignores them. The call gets 65 s instead of the usual 10, because a
page waits up to 60 s for the box's snapshot to reach it. Empty query fields mean "any", so the
query is parsed by hand into a JSON 422 rather than refused by Axum as plain text.

The Routing tab shows the summary (RIB and FIB per VRF, family and protocol; a row filters the
table to it) and the table, with a prefix search, VRF, family, protocol and selected-only
filters, and server-side paging. The front keeps a stack of the tokens it reached, so Back
returns to a page already read without asking the box again; the first page (no token) is a new
snapshot and is fetched only when the filters change or on New snapshot, never on focus. The
total is shown only when `total_known`, and the snapshot time always. A token the box no longer
holds (idle for 10 minutes, or one of more than four snapshots) answers 409 and the tab offers a
new snapshot. A box without `RouteService` answers `UNIMPLEMENTED`, which the back end turns into
501 `router_unimplemented`, and the tab falls back to the text of `show ip route` and
`show ipv6 route` through `Show`, as before (that view needs an operator, like the console).

The mock serves a fixed table of 11,710 routes (two VRFs, both families; bgp, connected, local,
static, ospf and ospf6, with floating statics that BGP beats, so selected-only and RIB versus FIB
differ), three pages at 5000. Its refusals follow what Prisma 0.149.4 answered on the lab box: an
unknown VRF is `NOT_FOUND`, an unknown protocol word `INVALID_ARGUMENT`, and a malformed or
unknown token `FAILED_PRECONDITION`. One difference is deliberate: the mock's first page reports
`total_known = false` whenever more pages follow, so the "total not known yet" path is always
exercised, while the lab box, with 9 routes, knew its total on the first page.

## Configuration

```mermaid
sequenceDiagram
    actor U as Operator
    participant B as back
    participant P as Prisma
    U->>B: open change
    B->>P: OpenCandidate
    Note over B: candidate now belongs to this user
    U->>B: lines (path + lines)
    B->>P: Edit
    P-->>B: accepted, or INVALID_ARGUMENT with Diagnostics
    U->>B: review
    B->>P: Compare + Check
    B-->>U: diff, diagnostics, remap/cutoff/diverge gates
    U->>B: apply (confirmations + commit confirmed N min)
    B->>P: Compare (the diff goes to the log)
    B->>P: Commit "[prisma-web:user] comment"
    B-->>U: revision + deadline
    U->>B: confirm
    B->>P: Confirm
```

- **Pending commit confirmed:** read from the box with `GetPendingConfirm` (Prisma 0.149.18), so
  the banner survives a restart of the back; the web user is the `[prisma-web:<user>]` of the
  commit's comment, and an overdue window (the box failed to revert) is shown as such. An older box
  keeps the banner in the back's memory, from the commit's own reply and the `confirm-pending` /
  `confirmed` events (#37).
- **One account for everyone:** without a certificate, every web user is the same account on the
  Prisma. That is why the back MUST control candidate ownership (`routes/config.rs`). The commit
  MUST carry the user in the comment, and `Confirm`, which applies to the whole account, is only
  accepted from the author or an admin.
- **Orphaned and idle candidates:** since Prisma 0.149.18 the box says when it closes a candidate
  (`expires_at` and `idle_seconds` from `OpenCandidate`, a new `expires_at` from each `Edit`), and
  why a call on a gone one fails (`REASON_CANDIDATE_EXPIRED` or `REASON_CANDIDATE_UNKNOWN`). The
  back follows that expiry (5 s early) and answers `candidate_expired` (410) only for an expiry; an
  unknown candidate is a plain 404. The editor shows when the change closes if left idle. On an
  older box the 25-minute rule applies (from the last call, under the box's 30), and any `NOT_FOUND`
  on a candidate is taken as an expiry (#11, #37). It is closed on the next `OpenCandidate`. The
  configuration screen closes its own on exit, and after an expiry reopens one and applies the
  same lines again (#11). `prisma-mock-2` closes candidates after 15 s
  (`MOCK_CANDIDATE_IDLE_SECS`) so e2e sees it happen. A crash of the back still leaves candidates open
  on the Prisma until the Prisma discards them (question 1.4 of `prisma-integration.md`).
- **Refusal reasons and stale base:** since Prisma 0.149.18 every refused configuration call
  carries `Diagnostics.reason` (stale base, gates, confirm pending, grammar, limit…), which reaches
  the front end by name. A commit refused with `REASON_STALE_BASE` answers `candidate_stale` (409)
  without reading anything else. On an older box, whose wording is not part of the contract, the
  back compares the candidate's base revision with the running one on a `FAILED_PRECONDITION`
  commit, as before (#10, #37). The review offers to reopen: a new candidate on the current configuration, the same edits
  applied again in order, and a new review of the new diff; nothing is committed on the way. A line
  the new base refuses is shown like any edit refusal, with its lines back in the form (#10).
- **Structured configuration (#39):** the **Settings** tab reaches every statement of the VTY's
  configuration without typing it. The grammar comes from the vendored coverage map, which Prisma
  generates from the VTY's own grammar (#558): `scripts/config-grammar.py` extracts it to
  `back/crates/server/src/config_grammar.json` (`check-docs.py` fails when it is stale), and
  `config_model.rs` parses each statement's syntax (keywords, typed values with their ranges,
  optional parts, choices). The running configuration is read as a tree and every line matched to
  its statement, which also gives the values to prefill a form. Forms are generated from the syntax;
  changes accumulate and are applied as lines to one candidate, then go through the usual review.
  A line no statement matches (FRR's own, the backplane VRF) is shown read-only. The box account's
  role decides what is editable (a cgnat-operator only the CGNAT modes). Since Prisma 0.149.20 the
  grammar comes from the box's `GetSchema` (kept ten minutes per router), converted to the same
  model (`config_model::from_schema`); the coverage map remains the source for an older box. The
  box's own lines are marked from `TypedConfig.box_owned`, with the box's reason, and a setting can
  be checked by the VTY itself (`ValidateLines`, nothing staged) before it joins the changes (#44).
  From Prisma 0.149.24 a statement's `words` are literal and each argument carries its `position`
  among them; `from_schema` places each form's arguments there and keeps the words every form
  starts with in front (#47).
  The syntax parser lives in `prisma_proto::vty`, shared with the mock, whose `GetSchema` is built
  from the same grammar. A real box's schema puts placeholders in a statement's words (`<prefix>`,
  `neighbor <address>`) and once splits a range choice (`1-4294967295>`), and its running
  configuration writes keyword parts in its own order (`port … enterprise …`); prisma-web parses the
  words with the syntax parser, takes a choice that is a value as a value, and accepts a statement's
  keyword parts in any order. On 192.0.2.198 every operator line matches its statement (#45).
- **Interface forms (#40):** the **Interfaces** tab edits a port (`interface <name>`) or a bundle
  (`interface bond<n>`) in one form: description, MTU, admin state, IPv4 and IPv6 addresses (a
  list per family, dual stack), VRF, CGNAT side, uRPF, `ipv6 nd suppress-ra`, VLAN, Linux name and
  MAC address, `mpls` from Prisma 0.161.19 (#163), and for a bundle its members, LACP mode and rate and load balancing. A new bundle is
  created by its first lines. The rest of the mode (OSPF, IS-IS, VRRP) is listed and reached on the
  Settings page (`settings?at=interface <name>`). The form reads the running configuration tree and
  MUST refuse an invalid address before it reaches the box: not an address of the family, a /0, an
  IPv4 network or broadcast address, a multicast address, an address already on the interface, or
  one that overlaps a prefix of another interface in the same VRF. Saving stages the lines (removals
  first, so an address can be replaced) with `use-config-changes.ts`, the staging the Settings page
  uses too; they go to one candidate and the usual review. `front/src/lib/interface-config.ts` is
  the only place that knows the interface lines, and holds the typed implementation too (#46). There is no statement to delete a bundle in the grammar, so the
  form does not offer it.
- **CGNAT forms (#41):** the **CGNAT** tab edits `nat > cgnat` without the generic editor: the
  global settings (timeouts, block hold-down, inside and outside interfaces, subscriber identity,
  session table and memory), the pools (create, edit, remove; prefixes, block size, mode, policy,
  limits, filtering and ALGs, the rest of a pool through a link to Settings) and the log collectors
  (syslog, IPFIX over TCP and UDP, each sent to a collector or disabled). `front/src/lib/cgnat-config.ts`
  is the only place that reads those lines from the tree and writes them, and holds the typed
  GetConfig/SetConfig implementation beside them (#46). Changes are staged with
  `use-config-changes.ts`, keyed by form so editing again replaces them, each with an optional
  warning shown in the staged list, and go through ChangeReview, which keeps the gates. A form MUST say before the review what the gates
  will ask: a new block size, a prefix change or a removed pool remaps subscribers, and disabling
  a syslog that was never enabled is refused by the back before 0.149.8 (#31), whose reason the
  review shows. A statement the VTY has no `no` form for (the global timeouts, a pool's block
  size, mode and policy, a collector) can be changed, not cleared. A cgnat-operator gets these
  forms and, outside `nat > cgnat`, nothing (Settings shows the rest read-only). The Log export
  card reads GetLogging, which reports the collectors the configuration sets, so it follows a
  commit; the mock derives its streams from its running configuration the same way.
- **Routing forms (#42, #43):** the **Routing** tab has dedicated forms for BGP (global settings,
  neighbors with their live `ListBgpNeighbors` state beside their configuration, and per IPv4/IPv6
  unicast family: activation and policies per neighbor, networks, aggregates, redistribution), OSPF
  and OSPF6 (router ID, areas, OSPFv2 networks, redistribution, and per interface the area, cost
  and passive switch) and static routes (IPv4 and IPv6, next hop or interface, distance, tag).
  `front/src/lib/routing-config.ts` is the only place that reads these statements (from
  `/config/tree`) and builds their lines, with the syntax of `config_grammar.json`, and the typed
  reads and edits of Prisma 0.149.22 beside them (#46). Changes are staged with
  `front/src/hooks/use-config-changes.ts`, shared with the other configuration tabs, and go through the same
  candidate and review. Since #88 the tab is a menu - Routing table, Static, BGP, OSPF, IS-IS, BFD,
  VRRP and Logging, each a page under `routers/[id]/routing/`, in the sidebar as a sub-menu and in
  a row above the page; a sub-menu opens while one of its pages is shown, and its chevron opens or
  closes it without leaving the page (#90) - and `routing/layout.tsx` holds what they share
  (`components/routing/routing-context.tsx`: the configuration read once, the staged changes and
  the review), so a change staged on one page is still staged on another and they are applied
  together. Bundles are on the Interfaces page. A changed `remote-as` is sent as the new line alone, because FRR's
  `no neighbor … remote-as` removes the whole neighbor; `no neighbor <address>` is how a neighbor
  is removed as a line before Prisma 0.149.20 and from 0.149.23, and statement by statement in
  between (#46). OSPF6 has no `network` statement: an interface joins an area with
  `ipv6 ospf6 area`. An area is declared only with its type (`area 0.0.0.1 stub`), and a
  neighbor's route map or prefix list in a family with its direction (`NAME in`), as FRR takes
  them (#47). The grammar types a static route's next hop as an address; the form also takes
  an interface name, as the issue asks, and the box has the last word in the review. The forms are
  offered to operators and above whose box account can change the routing modes (administrator).
- **Clears (#48):** `OperationalService.Clear` (Prisma 0.149.25) behind `POST
  /api/routers/{id}/clear` (operator and above, audited as `router.clear`), and
  `front/src/components/clear-action.tsx`, a button with a confirmation that says what the clear
  disrupts, placed where the object is shown (interfaces, BGP sessions, OSPF, IS-IS, a CGNAT
  subscriber). The monitor probes `prisma.v1.SystemService`'s health to know whether a box has it.
- **BNG (#98):** the PPPoE reads of Prisma 0.155.7 behind `routes/pppoe.rs`:
  `GET /api/routers/{id}/pppoe/sessions`, `/pppoe/sessions/{session_id}` (16 hexadecimal digits,
  checked before the box), `/pppoe/summary`, `/pppoe/history?user&address&session_id&at|since&last`
  and `/pppoe/verify`, each the box's typed answer with its screen in `text`; a box before
  0.155.7 is 501 with the release named. The history says who held an inside address and when,
  so, like the CGNAT translation lookup, it is an operator's and recorded (`router.pppoe-history`,
  with its filters). The session clears (`pppoe_session`, `pppoe_user`, `pppoe_address`,
  `pppoe_all`) go through the same `POST /api/routers/{id}/clear`, refused (409) on a box before
  0.155.9, where no API client may end a session. The front's `/routers/{id}/bng` pages
  (Sessions, Status, Session trail) share `components/bng/`; the mock's `bng.rs` answers three
  sessions, RADIUS with a server in its dead-time and a trail in which an address changed hands.
- **BNG configuration (#99):** the `pppoe` and `aaa` areas of Prisma 0.155.7 through the same
  `/config/typed` routes as every typed form (`routes/config.rs`): GetConfig areas `pppoe,aaa`,
  SetConfig objects `pppoe` and `aaa` (always with their fields; `"rate_limit_default"` is both
  rates, RADIUS's are `"radius.<field>"`) and DeleteConfig areas `pppoe` and `aaa`, the whole block,
  a name refused. The secrets are write only: a read blanks any `password`/`secret` a box answered,
  and `mask_password` blanks the word after `password` or `secret` in a reply's lines and output.
  The page `/routers/{id}/bng/config` (`components/bng/bng-config.tsx`, `lib/bng-config.ts`) edits
  the settings by the fields that changed, and each list - local users, RADIUS servers,
  Disconnect/CoA clients, rate profiles - whole, staged as one SetConfig keyed by the list, so
  editing it twice starts from what was staged and two edits cannot undo each other. A secret is
  sent only when typed and a summary says only that one was set. A `pppoe` change carries the
  warning that its commit makes every session redial. From 0.156.5 the box's commit check
  refuses at SetConfig (409, in its words) what a commit of the blocks would; the review shows it.
  The mock's `bng_config.rs` reads and writes the blocks as lines, masks the secrets on its
  screens and says the refusals (no gateway, no access interface, an address pool
  no CGNAT pool covers, a Disconnect/CoA listener not on the box).
- **Secrets in the configuration's text (#100):** `GetRunning`, `ShowCandidate` and
  `OpenCandidate` return the text the box holds, with every secret in clear (Prisma's clients.md:
  do not show it raw). `routes/config.rs` masks each text it gives the browser - running, a
  candidate as opened and shown, the tree, the diff (and the change log's), edit and commit
  output - and `routes/ops.rs` the console's: `mask_text` writes `<set, not shown>` for the word
  after `password`, `secret`, `private-key`, `preshared-key`, `authentication-key`,
  `area-password` or `domain-password` (after `clear`/`md5` when given), OSPF's
  `message-digest-key <n> md5 <key>` and SNMP's community, the spacing kept; `generate`, a public
  key and a BGP community are not secrets. A line the browser sends back as it read it (removing a
  neighbour or a local user, rewriting a line in the editor) is given its secret again by `unmask`:
  the one line of the candidate's text that masks to it, refused (422) when none or several do.
  The mock's text holds its secrets as the box's does, and its Compare masks them.
- **Tunnels (#101):** Prisma 0.156.10 makes a tunnel an interface (`interface tun<n>`, GRE or
  IPIP) and 0.156.11 adds WireGuard. `GET /api/routers/{id}/tunnels` is `ListTunnels` (every
  user; 501 before 0.156.10) and the typed area `tunnels` reads each tunnel's own statements. The
  page `/routers/{id}/tunnels` (`components/tunnels/tunnels.tsx`, `lib/tunnel-config.ts`) shows
  each tunnel as configured and as the dataplane has it - NOT ENCRYPTED for GRE and IPIP, as the
  contract asks, the overhead, MTU and MSS clamp, a WireGuard peer's state, endpoint, handshake
  and counters, and the warning that a box's CGNAT translates what enters a tunnel. A tunnel is
  staged as one Edit of lines at `interface tun<n>` (its `tunnel` statements are written only as
  lines; its interface statements go in the same block), keyed by its name, and removed with
  DeleteConfig area `interfaces`. A WireGuard key is typed or generated on the box
  (`generate`), never read; the staged list shows a typed one masked (`ConfigChange.shown`), a key
  removed is sent masked and the back end gives it its key, and a change to a WireGuard tunnel
  says the peer re-handshakes. `unmask` takes the secret the edited block holds after the same
  words, so a line whose other words changed keeps its secret (CGNAT's `identity radius`), and a
  refusal is masked too (`error.rs`), a secret found in its lines blanked wherever it is quoted.
  `tcp-mss` is an interface field from 0.156.10 (the interface form shows it), and CGNAT's
  `rebalance enable|disable` (0.156.8) a line of `nat > cgnat`. The mock's `tunnels.rs` simulates
  both releases, the keys (a stand-in for Curve25519) and the commit check's refusals.
- **IPsec (#102):** Prisma 0.156.12 adds `tunnel mode ipsec` and GRE over IPsec (`tunnel
  protection ipsec`). The tunnel form (`IpsecFields` in `components/tunnels/tunnels.tsx`, rules in
  `lib/tunnel-config.ts`) writes the `tunnel ipsec` statements as lines at `interface tun<n>`;
  a list of proposals is a preference, so a change sends it again whole in its new order. The
  preshared key is typed, or made in the browser (`generatePsk`, 32 letters and digits from
  `crypto.getRandomValues`) and shown only in the open form, since the peer needs the same one
  and the box shows a key it generates only at its prompt; once staged it is masked like every key. A
  certificate and a CA are chosen from the store. The tunnel card adds the IKE SA, the CHILD SAs
  with their counters and the last failure. The store is `routes/ops.rs` `ipsec_pki`,
  `import_pki` and `delete_pki`, shown by `components/tunnels/pki.tsx`: an import needs an
  operator here (an administrator on the box), the PEM is never stored or logged, a refusal is
  stripped of any line of it (`without_pem`), and the audit log records the kind, the name and
  the fingerprint. The mock simulates the IPsec statements, the box's refusals (weak proposals
  with the box's reasons, the twins, the store), the SAs and the store (x509-parser, sha256).
- **A branch's WAN and a hub's ranges (#104):** Prisma 0.156.13 and 0.156.14. The interface
  form's DHCP switch and distance are `ipv4_dhcp` and `dhcp_distance` (lines on a box without
  typed interfaces); the Interfaces page shows each lease under the addresses
  (`components/dhcp-lease.tsx`). A tunnel's source is an address or an interface it follows
  (`sourceCandidates`, `sourceOf` in `lib/tunnel-config.ts`). The BGP page's listen ranges
  (`ListenRanges` in `components/routing/bgp-config.tsx`) are lines at `router bgp <asn>`. The
  rules the box's commit check applies are in `lib/wan.ts`, which the unit tests load. The back
  end drops `interface pppoe_session<n>` blocks, which 0.156.10 to 0.156.14 list as
  configuration, from every text it hands over (`mask_text`) and from GetConfig. The mock leases
  addresses from documentation prefixes, follows them in its tunnels, accepts two sessions per
  range, and lists the session interfaces between 0.156.10 and 0.156.14 (`prisma-mock/src/wan.rs`).
- **A router's latency is its ping (#120):** the status poll (`registry.rs`) sends an ICMP echo
  (`ping.rs`) to the host of each router's API address on every poll, with a one-second timeout,
  while the API is down too. It uses an unprivileged ICMP datagram socket (`SOCK_DGRAM` with
  `IPPROTO_ICMP` or `ICMPV6`), which Docker allows by default through `net.ipv4.ping_group_range`:
  the back end keeps running as nonroot with no capability added. `latency_ms` is that round trip to
  the microsecond (shown as `ping` prints it, three significant figures), or null when nothing
  answered (the badge says "no ping"). The health check's round trip, which adds TLS, HTTP/2 and the
  box's own answer, is `api_round_trip_ms` (#112); with `status_read_ms` and `slowest_call` it goes
  in the badge's title, so a slow API or a slow GetSystem is not read as a slow link. An offline
  router whose address still answers shows its ping beside "offline".
- **The CGNAT blocks left to hand out (#114):** the blocks screen (`routes/cgnat_screens.rs`,
  `blocks_json`) adds `free` to each worker of `ListBlocks` (its blocks less those in use and
  those lent to another worker, never below 0) and to each pool, and `tightest`: the worker of a
  dynamic pool with the fewest free, the one that refuses first since a subscriber draws only from
  its own worker's slice; `low` under 10% of its slice. It is the figure Prisma 0.158.5 gives the
  MIB (#661), computed from the reading the screen already makes; the status poll gains no call.
  The table marks that worker and the screen says it (`lib/cgnat-blocks.ts`).
- **Why an interface dropped (#115):** `GET /api/routers/{id}/interfaces/drops` (`routes/ops.rs`)
  answers GetInterfaceDrops (Prisma 0.158.10): each interface that dropped, its own drops (a
  parent's counter less its sub-interfaces'), the reasons the box sums across workers, each rated
  `expected` or `look`, the remainder no counter explains, and the reasons no one interface owns.
  The Interfaces page's card (`components/interface-drops-card.tsx`, `lib/interface-drops.ts`)
  reads it every 30 s, puts the drops beside what the interface received, and flags an interface
  where a `look` reason counted. A box before 0.158.10 answers 501 and the card is not shown. The
  mock keeps each interface's dataplane drops apart from its counters, so `clear interface
  counters` leaves the reasons, as the box's error counters do.
- **The forwarding headroom (#116):** `GET /api/routers/{id}/system/load?seconds=N`
  (`routes/ops.rs`, `system_load`) answers GetSystemLoad (Prisma 0.158.11) over a window of 1 to
  10 s, 2 by default, with the call's deadline at the window plus 10 s. The box takes the window to
  answer in the account's operational process, so nothing polls it: the dataplane load widget's
  "Measure now" asks once (`lib/system-load.ts`). Said plainly since #135: a verdict (`loadVerdict`)
  from the busiest worker - the box's limit - against what a worker carries as Prisma measured it
  in a production VM (`WORKER_REFERENCE_PPS`, 130 to 190 kpps at 1,500 bytes; watch from 50%, near
  from 70%, watch too when a card lost packets), the traffic now, a bar per worker, and under
  details the box's own `headroom_floor_pps`. That field is a floor on what the busiest worker
  carries **in all** (its pps over its busy ratio), not what it carries more, and Prisma found it 12
  to 30 times low with little traffic; under 5% busy the box gives none. The action is offered
  from 0.158.11 (`SYSTEM_LOAD_FROM`). The mock sleeps the window and gives the floor as a real box.
- **What the router does by itself (#117):** a change or a reboot at a moment the router carries
  out with nobody logged in (Prisma 0.159.0). The commit route takes `at` and the reboot action
  takes `at`; both check the moment's shape (`schedule_at`: one line, up to 40 characters) and
  read the box's release first (`require_schedule`), because a box before 0.159.0 ignores the
  unknown field and would act at once. A scheduled commit goes with no comment (the box refuses
  one; the user's stays in the change log), no confirm window and no acknowledgement, which the
  back end refuses before the box. `GET /api/routers/{id}/schedule` answers GetSchedule; the clear
  route cancels with `schedule_commit` (an operator's), `schedule_reboot` and `schedule_all` (an
  administrator's). The change review offers "Apply later" from 0.159.0 when no gate needs an
  acknowledgement, the System page "Reboot at…", and `components/schedule-card.tsx` lists what
  waits (on the overview only while something does) with `lib/schedule.ts`'s wording. The mock
  keeps the two slots and parses the moments as the box does; it does not carry them out.
- **Everything about a BGP session (#118):** `GET /api/routers/{id}/bgp/neighbor?peer=X`
  (`routes/bgp_detail.rs`) joins the session's `ListBgpNeighbors` summary, FRR's
  `show bgp neighbor <peer>` read through `Show` (the Prisma types only the summary; its coverage
  map says the rest is text) and parsed into fields (state and for how long, both ASes and router
  IDs, timers, both ends, next hops, round trip, capabilities, messages, per family what was
  accepted and sent, prefix statistics, graceful restart, connections and the last reset), and the
  neighbor's lines of the running configuration with the block each is in. The text and the
  configuration are masked. It is a fixed read for anyone who can see the router: not the console,
  not recorded. A peer is an address or an interface name, checked before the box; one with no
  session is 404. Clicking a session on the BGP page or in the BGP widget opens
  `components/routing/bgp-neighbor-sheet.tsx`, laid out to be read (#127): the figures that
  matter at the top, both ends side by side, FRR's durations and the last reset in plain time
  (`lib/bgp-detail.ts`), the exchange, the configuration and the router's output on tabs.
- **What exactly was done (#119):** an entry of the change log reads as a sentence
  (`lib/audit-describe.ts`: "admin applied a change to prisma-hq, to be confirmed within 5 min"),
  one per action prisma-web records, then the facts it recorded, labelled. `components/audit-entry.tsx`
  shows who, when (exact and relative), from which address, on which router (a link), whether it
  worked and the error when it did not, an edit's before and after, a change's diff, the router's
  diagnostics, and everything else recorded that the description did not say, so nothing is
  hidden. Clicking an entry of the Recent activity widget opens it in a dialog; the change log's
  expanded rows use the same body. Front end only: each entry already carries its details.
- **The interface's languages (#122):** English, Portuguese and Spanish. `lib/i18n.ts` translates
  a text with the English as its key (`translate`), so a text missing from a dictionary shows in
  English, and fills its `{placeholders}`; `lib/locales/pt.ts` and `es.ts` are the dictionaries.
  `components/i18n-provider.tsx` keeps the language (chosen with `components/language-select.tsx`
  in the header and on the sign-in page, kept in `localStorage`, the browser's own at first,
  English on the server's render) and gives `useT()`; dates and relative times follow it through
  `setDateLocale` in `lib/format.ts`, numbers stay as the router prints them. Libraries that build
  sentences (the change log's descriptions, the schedule, the latency, the BGP session's facts)
  take `t` as an argument, English by default, and stay pure for their tests; data defined as
  constants (a menu's labels) is marked with `tx()` and translated where shown.
  `lib/i18n-keys.ts` finds every marked text in the sources, and a unit test fails on any without
  its Portuguese and Spanish or with other placeholders. The router's own words, the
  configuration, and what the change log records stay as they were said. Translated so far (#122, #123): the
  shell, the sign-in, the home page, a router's dashboard, tabs and banners, the BGP session sheet,
  the activity dialog, the schedule card, and the Routers, Users, Change log, My account, Update
  and SD-WAN pages (#122, #123); the Interfaces page with its form and cards, the change review,
  the staged changes, the pending banners, the clear dialog and the shared fields and sections
  every router page uses (#124); the configuration editor, the router's Settings, System and
  Console pages and the Tunnels page with its steering and certificates (#125). From #125 the
  pages' JSX text and text attributes are wrapped by a script and reviewed by hand; a component
  that already has a `t` of its own (a tunnel, a token) calls the translator `tr`. The routing pages,
  the policies, CGNAT and BNG follow (#126).
- **The heaviest port users (#128):** `components/cgnat/top-ports-card.tsx` reads
  `/cgnat/top?count=N` (ListTop, `show cgnat top`) every 30 s and ranks the subscribers by the
  ports in use, as a real Prisma ranks them, each with a bar of how full its blocks are (amber from
  90%, red when full) and the connections it was refused for want of a port (`lib/cgnat-top.ts`).
  On the CGNAT page, the router's dashboard and as the "Top port users" widget; not on a box before
  0.150.3 (501).
- **Whose content an address is (#130):** `contents.rs` ships a catalog (Google/YouTube, Google
  Cloud, Meta, Netflix, Microsoft, Apple, TikTok/ByteDance, Globo, Valve, Riot, and the shared
  CDNs Akamai, Cloudflare, Amazon CloudFront and Fastly; each AS checked against its holder) and
  refreshes it daily (`CONTENT_REFRESH`): the ranges a provider publishes (`goog.json`,
  `cloud.json`, Cloudflare's lists, AWS's CloudFront ranges) as source `list`, and the prefixes
  its ASes announce (RIPEstat) as `asn`; a source that fails or answers nothing keeps its last
  set. A request is tried 3 times on a network error, a 5xx or a 429, and a source never read or
  failed is tried again within the hour, not the next day (#131). Administrators add contents and their own prefixes (`manual`); `dns` is for phase 2.
  Prefixes are `cidr` with a GiST index; an address or a route is matched by `>>=`, the more
  trusted source first (manual, dns, list, asn), then the longest prefix, then a shared CDN, so
  Google Cloud's customers (more specific in `cloud.json`) are not called Google. `routes/contents.rs`:
  the catalog, `lookup`, `classify` (a table's addresses in one query) and the edits, each in the
  change log. The front's `/contents` page, and `ContentTag` beside BGP peers and routes
  (`hooks/use-content-labels.ts`). No subscriber data.
- **Traffic by content (#141):** `content_traffic.rs`, every minute, for each router with
  `routers.content_counting` on (an administrator's choice, off by default, since it loads the
  catalog into the router's dataplane): the catalog as Prisma 0.161.0's named prefix sets, one per
  enabled content named `c-<id>`, each prefix given only to the content a lookup would name (the
  more trusted source, a shared CDN, the name), pushed with `SetPrefixSets` when its fingerprint
  changed or the box lost them (`loaded` false or another `loaded_at`, as after a dataplane
  restart); then `ListPrefixSetCounters`, whose bytes since the last reading go into the 5-minute
  bucket of `content_traffic` (the nil UUID is "other"; 8 days kept). Off, the router's sets are
  cleared. The push holds the router as busy (the console's guard: the box answers an account's
  calls one at a time, so the status reads would time out behind it), may take 120 s, waits after a
  failure 15 minutes doubled up to 6 hours (`backoff`), and takes sets the box loaded after the
  deadline as loaded (`holds`), #145. `routes/content_traffic.rs` sums a window (1 h, 24 h, 7 d) for a router or the routers
  a user sees; the front's `ContentTrafficCard` draws the donut (`lib/content-traffic.ts`).
- **The capture of one subscriber (#140):** `routes/capture.rs` starts, follows, stops and deletes
  Prisma 0.161.0's captures, reads `AnalyzeCapture` and relays `StreamCapture` as a .pcap file. The
  API takes inside IPv4 addresses only, so prisma-web resolves a PPPoE login (`ListPppoeSessions`)
  and a public address and port (`LookupTranslation`) on the box first and says how it found the
  address. An administrator's of that router; every start, stop, fetch and delete is in the change
  log. The router's Capture page polls a running capture every second and opens an ended one in the
  packet viewer, its table per port said plainly (`lib/capture.ts`).
- **The packet viewer (#136):** `/packets` reads a .pcap or .pcapng in the browser, like
  Wireshark; the file never leaves it. `lib/pcap.ts` reads pcap (micro- and nanoseconds, either
  byte order) and pcapng (section, interface with `if_tsresol`, enhanced and simple packet blocks)
  and dissects Ethernet, 802.1Q/802.1ad, Linux cooked v1/v2 and raw IP; IPv4, IPv6 (and its
  extension headers), ARP, TCP (flags, MSS, window scale, SACK permitted), UDP, ICMP, ICMPv6 and
  DNS (names with compression, A, AAAA and CNAME answers), as far as a packet's bytes go, so a
  headers-only capture is read too. `lib/pcap-filter.ts` compiles display filters (`==` any value,
  `!=` the field present and no value, `contains`, comparisons, `and`/`or`/`not`, parentheses, an
  address against a prefix). `components/packets/packet-viewer.tsx`: a virtualised list (up to
  250,000 packets), the selected packet's layers as a tree and its bytes in hex, a field and its
  bytes lit together both ways. `lib/pcap-sample.ts` is an example capture with documentation
  addresses, the page's "Open an example" and the unit tests' input. It is where Prisma's
  subscriber capture (prismarouting #706) will open when it ships.
- **The SD-WAN map (#108):** `GET /api/sdwan/topology` (`routes/sdwan.rs`) reads `ListTunnels`
  and `ListBgpNeighbors` of every router the user can see, in parallel, each box at most every 3 s
  whatever the number of pages (`ReadingCache`). It joins the two ends of each tunnel by their
  overlay (the same /30, /31, /126 or /127, a different host), which survives NAT, then by their
  underlay (one's destination is the other's source), each tunnel once. A tunnel left alone goes to
  an external node named by its destination or WireGuard endpoint. A router is a hub with a
  session a listen range accepted, a tunnel waiting for any peer, or tunnels to two far ends. An
  edge carries both ends, the BGP sessions over each and the worse side's state (down, demoted,
  good, not measured). The page draws it as an SVG (`lib/sdwan.ts`: the hubs in the centre, the
  others on a ring, parallel tunnels bent apart), with no graph library, and reads it every 5 s.
  The mock's `prisma-mock-sdwan` (`MOCK_SDWAN=branch`) is the far end of `prisma-mock`'s GRE and
  WireGuard tunnels, with BGP over the GRE. Since #110 the same read asks `ListSteeringRules`
  (UNIMPLEMENTED before Prisma 0.157.4, or a failed read, is no rules), and each side carries the
  rules whose `via` is its tunnel, with the box's `unreadable` sentence; the map marks a path that
  steers rules, in the demoted colour when one fell back, and the path panel lists them with
  their state and the box's reason.
- **prisma-web's own update (#103):** the `updater` service (`back/crates/updater`) is the only
  container with the Docker socket; it has no port, and its networks reach the database, `back`'s
  `/api/health` and the internet. The back end never touches Docker: `routes/system_update.rs`
  checks a global administrator, the password and a newer version, then drops a request naming
  only that version in a spool volume the two share (`spool.rs`: requests, status, a heartbeat,
  audited markers). The updater checks the GitHub release, its `images.json` and each image's
  cosign signature (this repository's `ci.yml`, the tag), takes a `pg_dump` (three kept), pulls by
  digest, writes `/var/lib/prisma-web-updater/version.env` and recreates `back` and `front`, waits
  180 s for `/api/health` to answer the new version, and otherwise restores the backup and the
  previous version; it replaces itself last, from a short-lived container. Each phase is a status
  file the back end streams as SSE (from `Last-Event-ID` after a restart); each request and outcome
  is `system.update` in the audit log. The procedure is written against a `Host` trait, so its
  tests run it on a fake Docker and GitHub. CI's `images` job builds, pushes and signs the images
  of a tag. Deploying and the manual steps: `docs/deploy.md`.
- **A tunnel's path quality (#105):** Prisma 0.156.16. The tunnel form's quality fields are lines
  under `interface tun<n>`; the rules the VTY and the commit check apply, and how a reading is
  said, are in `lib/quality.ts`, which the unit tests load. The Tunnels page shows a table of the
  measured paths and each card's `QualityDetails` (`components/tunnels/tunnels.tsx`), reading
  ListTunnels every 5 s, the prober's window. The mock (`prisma-mock/src/quality.rs`) keeps the
  statements, refuses them in the box's words and measures each path against a simulated
  underlay: 12 to 20 ms, about 90 ms toward one congested WAN, nothing over a tunnel that is
  down; demoted paths are ranked, the least bad taking local preference 99 and one prepend.
- **Steering and a WAN by PPPoE (#109):** Prisma 0.157.4 and 0.157.5. The Tunnels page's steering
  card (`components/tunnels/steering.tsx`) reads GetConfig area `steering` and
  `GET /api/routers/{id}/steering` (`ListSteeringRules`, every 5 s) and stages the
  `traffic-steering` block as lines; the rules its commit check applies and how a rule's state is
  said are in `lib/steering.ts`. The interface form's PPPoE switch and fields are
  `ipv4_pppoe` and `pppoe_*`; the password is sent only when typed and never shown back, and the
  back end blanks `pppoe_password` on every GetConfig answer (`blank_secrets`). The Interfaces page
  shows the session (`PppoeSessionInfo`), and the rules for the form are in `lib/wan.ts`. The mock
  (`prisma-mock/src/steering.rs`, `wan.rs`) keeps both, refuses them in the box's words, seeds two
  rules on the hub (one steering over tun1, one fallen back over the demoted tun2), dials a
  session at once on a WAN that is up, and fails discovery on one that is shut.
- **Live CGNAT log (#49):** the back end's only streaming route, `routes/log_watch.rs`, relays
  `WatchLogging` as Server-Sent Events (axum's `Sse`, a keep-alive every 15 s); Caddy passes
  `text/event-stream` through as it comes. `front/src/components/cgnat/live-log.tsx` reads it with
  `fetch` (not `EventSource`, so a refusal's JSON and its status reach the page) and an
  `AbortController` that ends the stream when the panel stops or the page closes.
- **System actions (#50):** `routes/system.rs` (administrators; the router's name typed in the
  body as `confirm`) and the registry's maintenance window, overlaid on the fleet status when it
  is read (`Registry::maintenance_begin`, `maintenance_until`, `maintenance_end`; it holds until
  `until`, or with no `until` until the box answers again). While it holds the monitor skips the
  box (`Maintenance::quiet`: nothing before `until`, otherwise a probe every 15 s growing to
  60 s) and stops its telemetry stream; the monitor ends it as soon as its last status shows it
  no longer holds (#52). The upgrade is the second
  Server-Sent Events route; `front/src/lib/sse.ts` reads both streams.
- **Forms on the typed configuration (#46):** on a box that answers `GetConfig` for their area
  (Prisma 0.149.20 for interfaces, pools and the log collectors; 0.149.22 for the routing areas),
  the Interfaces, CGNAT and Routing forms read typed and write with `SetConfig` / `DeleteConfig`;
  a box that answers 501 keeps the line implementation of #40-#43. Each data layer
  (`front/src/lib/interface-config.ts`, `cgnat-config.ts`, `routing-config.ts`, with the shapes in
  `typed-config.ts`) holds both implementations behind the same form shapes, and the page picks
  one with `useTypedConfig`, which returns the line form only on a 501, so a typed box that failed
  to answer is never handed lines it would take differently. A typed change is staged in the same
  `use-config-changes.ts` list as a line change, carrying its `SetConfig` / `DeleteConfig` calls;
  they are made against the one candidate when the review opens (lines first, so a new bundle's
  `member` creates it), and the lines the box answers are shown in ChangeReview above the diff,
  which, with the check and the gates, is unchanged. The back end serves
  `GET /api/routers/{id}/config/typed?areas=…[&candidate=…]` (GetConfig; an area the box does not
  type, or a box without the rpc, answers 501 `router_unimplemented`),
  `POST /api/routers/{id}/config/typed/{cid}/set` (one object, `interface`, `pool`, `logging`,
  `static_route` or `bgp_neighbor`, and `fields`) and `POST /api/routers/{id}/config/typed/{cid}/delete`
  (DeleteConfig's `area`, `name`, `transport`, `prefix`, `next_hop`, `asn`, `vrf`), with Edit's
  checks: the candidate's owner, an operator, and a box account that can change something; like an
  Edit, neither is in the change log, whose commit entry keeps the diff. The back end refuses a
  `set` without fields (422), because an empty mask sets every field and clears what a partial
  object leaves out, and masks any `password <secret>` in a reply. What the box does not type yet
  stays lines: a bundle's members, LACP and load balancing, the CGNAT global settings, BGP's global
  settings, networks, aggregates and redistribution, and OSPF. Each routing block's `other`
  statements are listed read only, a BGP password is write only (sent when typed, never read), and a
  VRF's static route is read only. The mock types every area off its configuration and writes the
  lines an operator would type through the same `Config::edit` as Edit; `prisma-mock-lines`
  (`MOCK_NO_TYPED=1`) answers `UNIMPLEMENTED` for the three rpcs, and the browser tests run the
  forms' line specs against it and `typed-forms.spec.ts` against `prisma-mock`.

| Decision | Rejected | Why |
|---|---|---|
| Both implementations in each data layer, chosen per area by whether GetConfig answers | Typed only, or a version check | Boxes before 0.149.20 (the lab box is on 0.149.14) and 0.149.20/21 boxes without the routing areas stay in the fleet; the answer is the box's own, not a version table. |
| Typed calls made when the review opens, the box's lines shown there | Calling SetConfig at "Add to the changes" | One candidate per review, as for lines: nothing reaches the box before the review, and a reopened change (#10) applies the same calls again. |
| A third mock with `MOCK_NO_TYPED=1` | A per-test switch on one mock | The mock has no control plane, and a box either has the calls or not: two registered routers keep both paths under test in the same run. |

## Single sign-on

Besides a username and password (argon2, sessions as SHA-256 of the token), users can sign in with
Microsoft Entra ID or Google by OpenID Connect (#161, `docs/sso.md`). `sso.rs` reads the provider's
discovery document, sends the browser with `state` (hashed in `sso_pending`, bound to the `pw_sso`
cookie, used once), `nonce` and PKCE S256, trades the code for the ID token and checks it with
`jsonwebtoken` against the provider's `jwks_uri`. The account finds its user in `user_identities`,
else by `users.email`, else a user is created when the provider allows it for its domains. The
providers' configuration is in `sso_providers` (the client secret never leaves the back end) and
prisma-web's address in `sso_settings`. The tests use `scripts/sso-mock.py`, a simulated provider,
only when `SSO_GOOGLE_ISSUER` and `SSO_MICROSOFT_AUTHORITY` point at it.

## Brand

prisma-web shows Prisma's official mark (#166), taken from the brand kit in prismarouting
(`docs/brand`): the horizontal signature (`02-horizontal`) in the sidebar and on the sign-in page,
the symbol (`03-symbol`) when the sidebar is folded to icons and beside the sign-in form, and a
favicon by the system's mode. They live in `front/src/assets/brand/`, drawn by `components/prisma-logo.tsx`: the positive version on the
light theme, the negative one (white instead of black, the green `#33CC33` kept) on the dark.
The favicon follows the system's light or dark mode, not the page's theme (#167): the root
layout's metadata lists `public/brand/icon-light-*.png` and `icon-dark-*.png` with
`prefers-color-scheme` media queries, then `public/brand/icon.svg`, which holds both and switches
by itself (Chrome, Edge and Firefox honour media queries inside an SVG favicon); the kit's
`favicon.ico` stays in `public/` as the last resort for a client that asks for it by name, and is
not linked, so a browser does not prefer it over the others. The kit's PNGs are only trimmed of
empty margins and scaled, never recoloured or redrawn. The
negative symbol is cut from the negative signature, because the kit's own
`03-symbol/prisma-symbol-negative-transparent.png` is truncated at 64 KiB. When the kit changes,
the images are taken again from it.

The colours are the kit's too (#167), in `front/src/app/globals.css`: `--primary` is the green
`#33CC33` in both themes, and so are the focus ring and the underline of the active tab. Green text
on a light background uses `--primary-ink` (`text-primary-ink`), the same hue deeper (`#1A7A1A`,
5.5:1 on white), because `#33CC33` on white is 2.1:1; on the dark theme the ink is `#5FD35F`. The
other chart series are blue, violet, amber and red, so they stay apart from the green; amber still
means "getting full" and red "full or failed". The packet viewer keeps its own colours per protocol.

The look is a network operations tool's (#170), approved from a mock-up:

- **Type.** Oxanium, Hexa Networks' typeface, for the text; IBM Plex Mono for addresses, figures and
  configuration, with tabular figures in every table. Both come from npm (`@fontsource-variable/oxanium`,
  `@fontsource/ibm-plex-mono`) and are served by prisma-web itself: the page asks no font service.
- **Colour.** Green marks a state (up, established, enforced) or the place you are, nothing else.
  The main action (`Button` default, `--action`) is the kit's black with white on it, and on the
  dark theme the reverse. The dark theme puts the kit's black `#080B0A` under the sidebar and a
  step lighter under the page.
- **Shape.** 4 px corners (`--radius: 0.25rem`), hairline borders and no shadows. A card inside a
  card is a section of it, a hairline above it, not a second box (`globals.css`, `@layer components`).
- **Navigation, one per level.** The sidebar lists the routers, one line each with its state, then
  the fleet's and the administration's pages. A router's sections are the underlined tabs under its
  name (`routers/[id]/layout.tsx`); a section with pages (Routing, Policies, BNG) lists them beside
  them from md up and in a row above them on a phone (`components/sub-nav.tsx`).
- **Words.** A card's or a page's long explanation, one with no figures, sits behind a help mark
  (`components/ui/help-mark.tsx`) beside the title, read out to a screen reader; a short line, or
  one that carries figures, stays under the title.
- **Figures.** The dashboard's summary is one strip of cells with hairlines between them
  (`StatStrip`), a small label, the figure in the monospace face; charts are lines with no fill.
- **Sign-in.** The form on a plain ground and the kit's black beside it with the symbol; nothing
  about the network is shown before signing in.

## Errors

The back converts the gRPC status into HTTP and passes the `Diagnostics` from
`prisma-diagnostics-bin` on to the front, which shows the message, the path and the line the VTY
cited:

| gRPC | HTTP | Code in the JSON |
|---|---|---|
| `INVALID_ARGUMENT` | 422 | `router_rejected` |
| `FAILED_PRECONDITION` | 409 | `router_refused` |
| `NOT_FOUND` | 404 | `router_not_found` |
| `PERMISSION_DENIED` | 403 | `router_forbidden` |
| `DEADLINE_EXCEEDED` | 504 | `router_timeout` |
| `UNIMPLEMENTED` | 501 | `router_unimplemented` (a box older than the rpc; the front falls back) |
| others | 502 | `router_unavailable` |

## Limits

- Replacing or adding certificates requires access to the host, not to the screen (decision of #4).
- 0.148.4 lists the linux_cp `tap*` interfaces in `ListInterfaces`, and the back hides them
  (`routes/ops.rs`). From 0.148.5 onwards, the Prisma itself omits them (verified in the lab), and
  the filter only has an effect while there are devices on 0.148.4.
- **Console and status (issue #14):** on 0.148.4 and 0.148.5, `Show` shares the account's
  operational process with the reads, which serves one call at a time. A long `ping` made the
  monitor exceed the 4 s, and the router appeared offline (reproduced in the e2e: OFFLINE in 4
  consecutive reads). The back counts the `Show` calls in progress per router and, in that case,
  keeps the latest data with `busy = true` ("busy (console)"). 0.148.6 gives `Show` its own
  process, and the flag is no longer needed. Measured in the lab on 2026-10-01: during a 15 s
  `Show`, 20 `GetVersion` calls took from 0.185 to 0.371 s, against 0.187 to 0.409 s without a
  `Show`. The mock reproduces the 0.148.5 lock. Using a separate account for the console (a second
  certificate and a second account on each device) was rejected, and so was serializing everything
  in the back (it would slow the screens down needlessly on 0.148.6).
- **Per-router access (#6):** a user's web role applies to every router unless `router_access`
  overrides it for one router, up or down; `none` hides that router. The user extractor resolves
  the role whenever the path names a router (`/routers/<id>/…`), so every per-router check uses
  the role on that router, and a hidden router answers 404 as if it did not exist. The router list,
  the fleet status and the change log leave hidden routers out. A global administrator always has
  every router and cannot be limited, and router registration (edit, remove) stays with global
  administrators whatever the grants. Granting and revoking go to the change log
  (`user.access.grant`, `user.access.revoke`).
- Each router also has the box's own role for prisma-web's
  account (`WhoAmI`, refreshed every minute by the fleet monitor). A read-only login disables the
  change actions on that router and the back refuses its changes with `router_read_only` before
  calling the box. A box older than 0.149.2 answers `UNIMPLEMENTED`: the role is unknown and
  nothing is disabled (#28).
- The front has browser tests (`scripts/ui-tests.sh`, #5) for the screen rules the API cannot
  see - at desktop width, and at a phone's (`mobile.spec.ts`, 390 px, #80: no page scrolls
  sideways, every tab and the tables' key columns in sight) - and unit tests of its libraries (`npm test`: `node:test` with the types stripped, no
  dependency; `src/lib/*.test.ts`, since #93); `scripts/e2e.py` covers the behaviour through the API.
