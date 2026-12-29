# prisma-web × Prisma: what is missing on the Prisma side

**TL;DR:** what prisma-web needs to know or receive from the Prisma to use the `prisma.v1` contract
in full. The five questions are answered, and the suggestions for new fields were accepted by the
Prisma (prismarouting #533). The API exists from 0.148.4 onwards, is enabled on the lab device, and
prisma-web already connects to it over mTLS (#4). The gaps in section 2 are suggestions for new
fields, all compatible with v1.

The key words MUST, SHOULD and MAY follow [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119).

| 5W2H | |
|---|---|
| **What** | Open questions and gaps in the proto as seen by the web client. |
| **Why** | The integration was built against the proto and a mock. What the mock assumes needs to be confirmed by the Prisma. |
| **Who** | Whoever maintains the Prisma's management server. |
| **Where** | `back/proto/prisma/v1/prisma.proto` (fetched by `scripts/fetch-contract.sh`, pinned in `prisma-contract.lock`, #91) and the Prisma's gRPC server. |
| **When** | Before registering the first real device, reviewed on 2026-10-01 with the API guide (issue #9); kept up to each Prisma release since (section 4, now up to 0.163.4). |
| **How** | Answer section 1. The fields in section 2 go in as additions to `prisma.v1`. |
| **How much** | 5 questions, all answered, and 6 suggestions, accepted as prismarouting #533. None requires `prisma.v2`. |

Legend: **🔴 blocks** · **🟡 can be worked around** · **🟢 suggestion**

---

## 1. Questions

Sources: **guide** is `docs/prisma-api.md`; **device** is the lab Prisma `192.0.2.166`;
**Prisma** are the answers from the session that maintains Prisma Routing, checked against the code
or the device and relayed on 2026-10-01.

### ✅ 1.1 Grammar for editing an interface — answered
Inside `interface <name>` the valid lines are `description <text>`, `no description`, `mtu <n>`,
`shutdown`, `no shutdown` and **`ipv4 address <cidr>`** (not `ip address`). Blocks close with
`exit`. The `no` forms were confirmed with `commit check` on the device, without applying anything,
and produce the expected diff in `compare` (Prisma). The mock follows this format since issue #9,
and the mapping lives in `front/src/lib/interface-config.ts` (#40).

### ✅ 1.2 Access to the device — answered
- **The API exists from 0.148.4 onwards** and ships disabled; `api enabled yes` turns it on. The
  guide said "0.149.0", which will be corrected in 0.148.5. The published 0.148.3 does **not** have
  `apiserver.py` (Prisma, confirmed by inspecting the `prisma-mgmt:0.148.3` image). In the lab,
  0.148.4 has the API **enabled** and the certificates in `/etc/prisma-routing/api/`.
- **Port 50051** on the management address. Test endpoint: `https://192.0.2.166:50051`.
- **mTLS only**: the server does not start without certificates and refuses a client without a
  certificate (guide).
- **Hostname:** 0.148.4 and 0.148.5 return an empty `hostname` in `GetVersion` and `GetSystem`.
  prisma-web takes it from the running configuration (#13). 0.148.6 fills it in directly (verified
  in the lab on 2026-10-01).
- **The account is the CN of the client certificate**, and the role comes from the VTY. The
  prisma-web certificate has CN `prisma-web`, with an administrator role (Prisma). Since 0.149.2
  `SessionService.WhoAmI` says so directly: the connection test, the router list and the router
  page show the account and role, and with a read-only login the change actions are disabled and
  the back refuses `OpenCandidate`, `Confirm` and `Save` itself (#28, closing #12). Verified on the
  lab box on 2026-10-01: `prisma-web` is `administrator`.
- **Server name in the certificate: `prisma-api`**, and the IP is also in the SAN (Prisma).
- 0.148.4 lists the internal linux_cp `tap*` interfaces in `ListInterfaces`. 0.148.5 already omits
  them (Prisma; verified in the lab on 2026-10-01), and the back's filter only has an effect on
  0.148.4.

### ✅ 1.3 `Show` and commands that take long — answered
Each call runs in the account's process, with a **300 s** limit on the server; past that time, the
response is `UNAVAILABLE`. The console's 30 s cut-off is shorter, and that is acceptable. From
0.148.5 onwards, `Show` refuses `monitor`, which redraws a terminal the call does not have. Live
counters come from `TelemetryService.Subscribe`. Each session serves **one request at a time**: a
candidate is one process, and the account's operational reads are another (guide, section *Limits
a client meets*). The effect of this on prisma-web is in issue #14. (Prisma, guide)

### ✅ 1.4 Abandoned candidates — answered
The server closes a candidate **idle for 30 min** and an account's operational process idle for
5 min. The cleanup happens on the next API call, not on a timer (Prisma). prisma-web treats a
candidate idle for 25 min, counted from its last call, as expired, and turns the box's `NOT_FOUND`
for a candidate into `candidate_expired` (410) with the reason. The configuration screen then
offers to reopen and apply the same lines again, in order (#11).

### ✅ 1.5 One account for all web users — answered
One certificate per user is the recommendation for the future, so each one appears under their own
name in the device's audit trail. To start with, the `prisma-web` account with
`[prisma-web:<user>]` in the commit comment is acceptable. `Confirm` applies to the whole account on
the device (Prisma).

### Suggestions from section 2
They were accepted by the Prisma as **prismarouting issue #533**, all as compatible additions to
`prisma.v1`. `ListRoutes` will need pagination and filtering, because a full table has about
1 million routes.

---

## 2. Gaps in the proto that limit the interface

### ✅ 2.1 CPU and memory only as text — delivered in 0.149.2, used since #25
`SystemInfo` carried only `cpu_text` and `memory_text` verbatim, with no numbers. Prisma 0.149.2
added `memory_total_bytes`, `memory_used_bytes`, `memory_hugepages_bytes` and a `WorkerLoad` per
worker (fields 17-20). The dashboard's **Dataplane load** widget and the memory card of the key
metrics use them (#25). `busy_ratio` saturates at about **0.5**, not 1 (see `docs/prisma-api.md`,
"A worker's load"), so the worker bar MUST read 0.5 as full and the raw ratio is shown beside it.
A box that reports 0 / no workers (before 0.149.2) MUST get the verbatim text, never a 0% bar.

The original suggestion, kept for the record:

Suggestion (new fields, compatible with v1):
```proto
message SystemInfo {
  // ...
  uint64 memory_total_bytes = 10;
  uint64 memory_used_bytes = 11;
  // Load of each VPP worker (vectors/call or % of loops with work),
  // since polling keeps the CPU always at 100%.
  repeated WorkerLoad worker_load = 12;
}
message WorkerLoad { uint32 cpu = 1; double vectors_per_call = 2; double busy_ratio = 3; }
```

### ✅ 2.2 Untyped route table — answered
Prisma 0.149.2 added `RouteService` (`ListRoutes`, paged from a snapshot and filtered by VRF,
family, prefix, protocol and selected; `GetRouteSummary`, RIB and FIB counts), and the Routing tab
uses it from #27 (`docs/architecture.md`, *Routing table*). The text of `show ip route` stays as
the fallback for boxes that answer `UNIMPLEMENTED`. The original suggestion was:
```proto
rpc ListRoutes(ListRoutesRequest) returns (ListRoutesResponse);
message Route {
  string vrf = 1; string prefix = 2;              // "2001:db8::/32", both families
  repeated string next_hops = 3; string protocol = 4; uint32 distance = 5; uint32 metric = 6;
  bool selected = 7;
}
```

### ✅ 2.3 Link speed — delivered in 0.149.2, used since #25
`Interface.speed_bps` (field 10) gives the link speed; the interfaces page and widget show it and
the utilization, the busier direction of the latest telemetry rate over the speed (#25). 0 means
the dataplane reports none. **4294967295000** is VPP's "unknown" (u32 max in kbps) passed on by
0.149.2; it MUST be treated as 0. With an unknown speed no percentage is shown.

### ✅ 2.4 Counter history — answered
Prisma 0.149.2 keeps 24 h at one sample a minute and serves it through
`TelemetryService.GetHistory`. On every connection prisma-web first reads what it missed (all of
it after a restart, the outage after a reconnection) and then follows the live stream, so a
restart of the back no longer empties the charts (#26, closing #7). A box without the rpc answers
`UNIMPLEMENTED` and the charts start from the live stream, as before.

### ✅ 2.5 Identifying its own commit in the events — delivered in 0.149.2, used since #30
`Event` carries `revision` and `comment` since 0.149.2. prisma-web remembers the revisions it
committed, and a `commit` event with one of them is its own echo. Any other revision is logged as a
change made on the device, even right after a web action; the box event can arrive before the
`Commit` reply, so during the 8 s window the decision waits for that reply. An empty revision
(another commit landed while the box read it) falls back to the time window.

### ✅ 2.6 Health check — answered
Prisma 0.149.2 serves `grpc.health.v1.Health`. The fleet monitor checks
`prisma.v1.OperationalService` alongside the status reads; `NOT_SERVING` (the dataplane's
statistics segment does not answer) shows as *not serving*, with the reason, instead of
*offline* (#29). A box without the service keeps the old behaviour. Verified on the lab box on
2026-10-01: `SERVING`.

---

## 3. How prisma-web uses each rpc

| rpc | Where it shows up |
|---|---|
| `GetVersion`, `GetSystem`, `GetSessionsSummary` | Fleet status (every 5 s), router dashboard |
| `ListInterfaces` | Interfaces, interfaces widget |
| `Subscribe` (counters, CGNAT, events) | Traffic and session charts; events go to the change log |
| `ListPools`, `GetSubscriber` | CGNAT screen, subscriber lookup |
| `ListBgpNeighbors`, `ListOspfNeighbors`, `ListIsisAdjacencies`, `ListVrrp`, `ListBundles` | Routing screen |
| `ListRoutes`, `GetRouteSummary` | Routing screen: route table, paged and filtered, and the RIB/FIB summary (#27) |
| `Show` | Command console (operator or admin), and route text on boxes without `RouteService` |
| `OpenCandidate` → `Edit` → `Compare` → `Check` → `Commit` → `CloseCandidate` | Configuration editor and interface editing |
| `Confirm` | Pending *commit confirmed* warning, with countdown |
| `GetRunning`, `ListRevisions`, `Rollback`, `Save` | Configuration screen |
| `GetHistory` | Fills the charts on every connection of the telemetry stream (#26) |
| `grpc.health.v1.Health/Check` | Fleet status: *not serving* when `OperationalService` is `NOT_SERVING` (#29) |
| `GetLogging`, `Subscribe` with `logging_events`, Health `prisma.v1.LogExport` | Log export card on the CGNAT tab; *log export stalled* in the fleet and on the router (#34) |
| `WhoAmI` | Account and role in the connection test, router list and router page; read-only enforcement (#28) |

## 4. Keeping the proto up to date

The contract is not in this repository (#91): prismarouting is private, so the proto, `api.md` and
the coverage map are fetched by `scripts/fetch-contract.sh` from the release `prisma-contract.lock`
pins, each checked against its sha256 there, into the git-ignored paths below; the script then
generates `back/crates/server/src/config_grammar.json` from the coverage map. Following a new
Prisma release is changing the lock and fetching again; the gRPC client is generated from the proto. By the proto's own compatibility
rules (add only), an old prisma-web keeps working with a new Prisma.

Since 0.149.6 the Prisma keeps `docs/clients.md`: per release, what changes for an API client
(contract sha256, behaviour, fields, known bugs, the lab box's version and upgrade windows).
prisma-web compares it with the release recorded below and follows every entry.

| Fetched to | From prismarouting | sha256 (`prisma-contract.lock`) |
|---|---|---|
| `back/proto/prisma/v1/prisma.proto` | `api/prisma/v1/prisma.proto` at v0.163.4 | `37c21b9c07c22e1775bac7377da06d717129f4ee74c25da36030cb2d82f84b44` |
| `docs/prisma-api.md` | `docs/api.md` at v0.163.4 | `7e25695ce66af7d00ba3b1e3c193a1c8516608e7bfa85f33f38c3d991bc8f9b8` |
| `docs/prisma-api-coverage.md` | `docs/api-coverage.md` at v0.163.4 | `d4fdaf2e2e45077ff152fa7b30e3bdfeda227fd4e85cbb45da666b4c274264a3` |

0.149.23 changed none of the three; 0.149.24 (#47) and 0.149.25 (#48) change all three; 0.149.26 (#51) and 0.150.0 (#59) and 0.150.2 (#61) the proto and the coverage map; 0.150.3 (#63) and 0.150.6 (#64) all three; 0.150.4, 0.150.5 and 0.150.7 none; 0.150.8 (#65) the coverage map only; 0.150.10 (#66) and 0.150.12 (#67) and 0.151.0 (#68) and 0.151.2 (#69) and 0.151.5 (#70) all three; 0.150.9, 0.150.11, 0.151.1, 0.151.3, 0.151.4 and 0.151.6 to 0.151.11 none; 0.151.12 (#73) the proto and the coverage map; 0.151.13 (#74) the coverage map only; 0.151.14 (#75) and 0.151.15 (#76) all three; 0.151.16 and 0.151.17 none; 0.152.0 (#78) all three; 0.152.1 the coverage map and api.md; 0.152.2 (#79) the proto and the coverage map; 0.152.3 none; 0.152.4 (#82) the proto and the coverage map; 0.152.5 (#94) the coverage map only; 0.152.6 and 0.152.7 none; 0.152.8 and 0.152.9 (#87) all three; 0.152.10 none; 0.152.11 (#95) all three; 0.153.0 none; 0.153.1 (#96) all three; 0.153.2 none; 0.153.3 (#97) the proto and api.md; 0.153.4 to 0.156.7 (#98) all three (the proto at 0.155.7, 0.155.12 and 0.155.15); 0.156.8 to 0.156.11 (#101) all three (the proto at 0.156.10 and 0.156.11); 0.156.12 to 0.156.16 (#102) all three (the proto at 0.156.12, 0.156.13, 0.156.14 and 0.156.16); 0.156.17 to 0.157.3 (#107) none; 0.157.4 to 0.157.7 (#109) all three (the proto at 0.157.4 and 0.157.5); 0.157.8 to 0.158.3 (#111) none; 0.158.4 to 0.158.6 (#113) the coverage map only; 0.158.7 to 0.158.9 none; 0.158.10 (#115) and 0.158.11 (#116) all three; 0.159.0 (#117) the proto and the coverage map; 0.160.0 (#121), 0.160.1 (#129), 0.160.2 (#132), 0.160.3 (#134), 0.160.4 (#137), 0.160.5 (#138) and 0.160.6 (#139) none; 0.161.0 (#140) the proto and the coverage map; 0.161.1 (#142), 0.161.2 (#143) and 0.161.3 (#144) none; 0.161.4 (#146) the coverage map only; 0.161.5 (#147), 0.161.6 (#148), 0.161.7 (#149), 0.161.8 (#150), 0.161.9 (#151), 0.161.10 (#152) and 0.161.11 (#153) none; 0.161.12 (#154) the coverage map only; 0.161.13 (#155), 0.161.14 (#156), 0.161.15 (#157), 0.161.16 (#158), 0.161.17 (#159) and 0.161.18 (#160) none; 0.161.19 (#163) the proto and the coverage map; 0.161.20 (#163) the coverage map only; 0.161.21 (#163) none; 0.162.0 (#164) none; 0.162.1 (#164) and 0.162.2 (#164) the proto and the coverage map; 0.162.3 (#165) none; 0.162.4 (#165) the proto and the coverage map; 0.162.5 (#165) the coverage map only; 0.162.6, 0.162.7 and 0.162.8 (#168) none; 0.162.9 (#169) none; 0.162.10 (#169) the proto only; 0.162.11 and 0.162.12 (#171) none; 0.162.13 (#172) the proto only; 0.163.0 and 0.163.1 (#177) none; 0.163.2 (#178) none; 0.163.3 (#178) the proto and the coverage map; 0.163.4 (#178) none.

Read up to 0.163.4 in `clients.md` and the release notes; handled up to 0.163.4:
- 0.149.3 made an unknown `speed_bps` 0; prisma-web still treats 4294967295000 as unknown for
  0.149.2 boxes (#25).
- 0.149.4: after an upgrade the API can refuse connections for a while on older boxes; the monitor
  and the telemetry stream retry forever with backoff (up to 30 s).
- 0.149.5: after a dataplane crash the box restores its configuration in about 10 s. Counters
  restart from zero (no spike, by the reset rule) and Health answers `NOT_SERVING` meanwhile, which
  the fleet shows as *not serving* (#29).
- `GetHistory` survives upgrades but **not a reboot** of the box: after one, the charts start from
  the reboot.
- A route snapshot not paged for 10 min is dropped; its token answers `FAILED_PRECONDITION` and the
  route table offers a new snapshot (#27).
- 0.149.7 (CGNAT log export no longer endangers the dataplane) changes nothing a client reads: its
  logging drop counters are only in `show cgnat logging` until the export moves to its own
  container (prismarouting #550), which `clients.md` announces before it ships.
- 0.149.8 fixes a dataplane stop: before it, committing `logging syslog disable` on a box whose
  syslog was never enabled closes the dataplane's stdin and the next operation stops it until a
  reboot, with no client-side recovery. prisma-web MUST NOT send that commit: on a box older than
  0.149.8 whose running configuration has no `logging syslog <collector>`, the back end refuses it
  (409) with the reason (#31). Only a diff carrying the line costs the extra `GetVersion` and
  `GetRunning`.
- 0.149.9 starts the dataplane again after a clean exit nobody asked for (up to five times a boot),
  like a crash since 0.149.5: the same `NOT_SERVING` window and counters from zero, already shown
  and handled.
- 0.149.10 refuses, at commit, a `cgnat identity file|dhcp-leases <path>` of 256 characters or more
  with `FAILED_PRECONDITION` naming the 255 limit. prisma-web has no form for it (the editor is free
  text), so the box's message reaches the user as a refusal. If the base also moved, the stale-base
  check (#10) answers first; the reopened change then gets the box's own refusal.
- 0.149.11 and 0.149.12 move CGNAT log export out of the dataplane (its event rings into a segment
  of their own, then the TCP streams into a `logger` container). Nothing an API client calls
  changes; only the text `Show` returns for `show cgnat logging` gains lines, and prisma-web does
  not parse it. The logging counters and a health status for the export are not in the API yet
  (prismarouting #550 announces them in `clients.md` first).
- 0.149.13 roots PRISMA-ROUTING-MIB at `.1.3.6.1.4.1.67033`, NetConfig's IANA Private Enterprise
  Number; prisma-web does not use SNMP.
- 0.149.14 sends the UDP IPFIX export from the log container too; again only the `show cgnat
  logging` text changes.
- 0.149.15 puts the CGNAT log export in the API (additions only): `GetLogging`, `log-*` events on
  `Subscribe` (`logging_events`) and the health name `prisma.v1.LogExport`. prisma-web shows it on
  the CGNAT tab, flags a stalled export in the fleet and on the router (without calling the router
  offline), and keeps the last 50 log events per router in memory, out of the change log: they are
  operational, not configuration changes (#34). A box before 0.149.15 answers `UNIMPLEMENTED` and
  the card is hidden; checked on the lab box on 0.149.14.
- 0.149.16 adds `monitor cgnat logging` to the VTY only (`Show` refuses `monitor`); `GetLogging`
  stays the API's view of the export. Nothing to change in prisma-web.
- 0.149.17 publishes `docs/api-coverage.md` (vendored here as `docs/prisma-api-coverage.md`):
  every VTY command classified as typed, text or not reachable, with the rpc that serves it, and
  the #558 phases in the order prisma-web asked for (refusal reasons, the pending commit confirmed
  and candidate lifecycle first). It is the map for what prisma-web can type next.
- 0.149.18 is phase 1 of #558, prisma-web's items 1-3: `Diagnostics.reason` on every refused
  configuration call (and `CheckResponse.reason`), `GetPendingConfirm` and the candidate lifecycle
  (`ListCandidates`, `expires_at`). prisma-web uses all three and drops its guesses where the box
  answers: stale base from the reason, expiry from `expires_at` and the reason, the pending banner
  from the box, so it survives a restart of the back (#37). Each guess stays as the fallback for a
  box before 0.149.18, such as the lab box on 0.149.14.
- 0.149.19 changes only the VTY's completion.
- 0.149.20 is phase 2 of #558: `GetSchema` (the whole configuration grammar from the VTY's own
  tree), `GetConfig`/`SetConfig`/`DeleteConfig` (interfaces, pools and log collectors as fields),
  `ValidateLines` and `TypedConfig.box_owned`. prisma-web's Settings editor takes its grammar from
  `GetSchema` when the box has it (the coverage map otherwise), shows the box's own lines read only
  with the box's reason, and checks a setting with `ValidateLines` before staging it; the 0.149.8
  guard reads `configured` from `GetConfig` (#44). The dedicated forms (#40, #41, #42/#43) still
  wrote lines through `Edit` then; #46 moved interfaces, pools and collectors to `SetConfig`.
  The coverage map also gained `<A.B.C.D|X:X::X:X>` for a value of either family.
- 0.149.21 fixes two box-side bugs. An account with no configuration role waited about 90 s for any
  read of the running configuration; prisma-web gives those reads (`GetRunning`, `GetConfig`) a
  120 s deadline, as `clients.md` asks for older boxes (#44). And `no mtu` now really returns an
  interface to the default MTU; the running configuration still names an MTU for every interface.
- 0.149.22 is phase 3 of #558 (additions only): GetConfig's routing areas (`static`, `bgp`,
  `ospf`, `ospf6`, `isis`, `interface_routing`, each block's leftovers in `other`) and typed edits
  of a static route and a BGP neighbor (`SetConfig`), removed with `DeleteConfig`. prisma-web's
  Interfaces, CGNAT and Routing forms read with GetConfig and write with SetConfig/DeleteConfig
  where the box answers GetConfig for their area, and keep their lines where it answers 501 (#46).
  Every SetConfig names its fields: an empty mask sets every field, so the back end refuses one
  (422) before it reaches the box. A BGP password is write-only: the form starts empty, sends it
  only when typed (`password` named only then, so an empty field never clears it), and no reply or
  read shows it (the back end also masks any `password <secret>` in a reply's lines, and every
  secret in the configuration's text, #100). A family
  listed for a neighbor is set whole, so the form lists only the families that changed, each built
  from what the box read (a `default-originate` the form does not show is kept). A neighbor is
  removed with `DeleteConfig`, statement by statement as the box reads them, never a bare
  `no neighbor` (refused by frr-reload next to family statements there). `default_ipv4_unicast`
  decides whether a neighbor with no IPv4 `activate` line is active in IPv4 unicast. A VRF's static
  route is listed read only (`REASON_USAGE` on SetConfig: a line of its `vrf` block). OSPF and
  OSPF6 are read typed and still written as lines; IS-IS has no form.
- 0.149.23 (contract and guide unchanged) makes an `Edit` with `no neighbor X` at a `router bgp`
  path remove the neighbor and every statement naming it, and commit clean; a peer-group a member
  still names is refused (`REASON_GRAMMAR`, nothing staged, the message naming the members), and
  `no <statement>` removes it in the block of the path it is sent at. The routing forms' line
  implementation therefore removes a neighbor with a bare `no neighbor` before 0.149.20 (as always)
  and from 0.149.23, and statement by statement (families first, `remote-as` last) on 0.149.20 to
  0.149.22; a box that types BGP (0.149.22 on) gets `DeleteConfig`. The refusal of a peer-group is
  shown with the change it came from and the box's message; the mock refuses it the same way (#46).
- On 2026-10-03 the read-only checks ran against 192.0.2.198 on 0.149.22 (typed reads of every
  area, held to its running configuration) and on 192.0.2.166 on 0.149.14 (GetConfig answers 501:
  the forms keep the lines). After .198's upgrade to 0.149.24 the typed reads still pass there; the
  #45 check that every operator line matches its GetSchema failed on two lines with 0.149.24's new
  schema until #47 (below).
- 0.149.24 changes the shape of `GetSchema`: a statement's `words` are literal keywords only, and
  each `SchemaArgument` says where it stands among them (`position`, the number of words before
  it), whether keyword-led parts come in any order (`unordered`, `group`) and whether it takes
  several values to the end of the line (`many`). From a box at 0.149.24 or later prisma-web places
  each form's arguments among the words by `position` (`neighbor <address> remote-as <asn>`,
  `<prefix> next-hop <address>`); an older box's schema is read as before. It also adds
  `SetConfig` objects (`System`, `VrfDevice`) and a `KeyValue` message; the mock answers
  *unimplemented* for the new objects (#47).
- 0.149.25 (phase 5 of #558, additive) leaves nothing the VTY does out of the API's reach.
  `OperationalService.Clear` is followed (#48): the Interfaces, Routing and CGNAT screens offer the
  clears of interface counters, a BGP session (soft, soft in, soft out, hard), the OSPF process and
  an OSPF neighbor, an IS-IS adjacency and a CGNAT subscriber's sessions, each after a confirmation
  that says what it disrupts, to operators and above; `POST /api/routers/{id}/clear` records each
  one (`router.clear`), refused or not. A box has them when its `prisma.v1.SystemService` answers
  health (it came in the same release; the fleet status carries it as `system_service`); an older
  box is offered none. `TelemetryService.WatchLogging` and `SystemService` (reboot, shutdown,
  dataplane restart, upgrade) are followed below; their calls are root's on the box, so
  prisma-web's `prisma-web` account gets `PERMISSION_DENIED` for them today. The mock simulates
  `Clear` (a hard BGP clear restarts the session; a name that is not one word is
  `INVALID_ARGUMENT`; an unknown neighbor or interface `FAILED_PRECONDITION`) and the line-only
  mock stands for a box before it. 192.0.2.198 is on 0.149.25 since 2026-10-03 (with a reboot);
  no clear is sent to a real box by the tests.
- `TelemetryService.WatchLogging` (0.149.25) is followed (#49): the CGNAT screen's **Live log**
  watches the box's `monitor cgnat logging` through `GET /api/routers/{id}/logging/watch`, which
  relays the stream as Server-Sent Events (`log` with one `LogEvent` as JSON, the kind by name;
  `error` when the stream breaks; `end`). Filters are the monitor's (subscriber, public address
  with port, event, pool); a watch lasts at most 30 minutes (the box's `seconds`) and leaving the
  page cancels it. It says who had which public address, so it is an operator's and each watch is
  audited (`router.log_watch`) with its filters. `LOST` (events this reader missed) and `DELIVERY`
  (what each log stream sent) are shown as such. The mock streams allocations and releases every
  half second and a `DELIVERY` every 10 s; the line-only mock answers *unimplemented*.
- `SystemService` (0.149.25) is followed (#50): a **System** tab, an administrator's on a box that
  has it, checks for and runs an upgrade (Server-Sent Events of `UpgradeProgress` through `POST
  /api/routers/{id}/system/upgrade`, `GET` for `GetUpgradeStatus`) and sends a dataplane restart,
  a reboot or a shutdown (`POST …/system/{restart-dataplane,reboot,shutdown}`). Each asks for the
  router's name typed; an upgrade check (empty version) does not, as it changes nothing. A
  refusal is shown in the box's words with what its reason means: `REASON_UNSAVED` and
  `REASON_CONFIRM_PENDING` may then be forced (reboot, shutdown), `REASON_BUSY` says another run
  is in progress, `REASON_PERMISSION` that the box gives these to root only. The fleet status
  carries `maintenance` (what, since, until): from an upgrade's `STARTED` until
  `api_away_seconds` after its `API_RESTART` (a `FAILED` ends it), and from a reboot or shutdown
  until the box answers again a minute or more later. Every attempt is audited
  (`router.system.*`). On the box these calls are root's today, so prisma-web's account is
  refused there; granting them is the maintainer's and the user's decision. The mock without
  `MOCK_SYSTEM_DENIED` lets them run (nothing really reboots; an upgrade to `0.149.26-mock` goes
  through every phase, any other version fails with the run's output) and refuses a reboot while
  a commit is not saved; prisma-mock-2 refuses them as the real box does. `--lab` sends only
  `GetUpgradeStatus` and an upgrade check. On 2026-10-03 on 192.0.2.198 (0.149.25)
  `GetUpgradeStatus` answered `NOT_FOUND` ("no upgrade was started through the API on this box",
  read as no run), and the check was not refused to prisma-web's account: it came back `FAILED`,
  "the newest release could not be read" (the management container had no DNS; 0.149.26 reads it
  through the host).
- 0.149.26 (#563, additive) is followed (#51). `WhoAmIResponse.can_operate` says whether the
  account may run `SystemService` (root, or `operator` in its user block: `user prisma-web` /
  `role administrator` / `operator` / `exit`, committed by the box's root); `UserConfig.operator`
  reads it in GetConfig's accounts. The access badge shows *operator*; on a box that reports it
  (0.149.26 on) without it, the System tab shows that grant instead of the actions, keeping the
  upgrade check, which is every account's since 0.149.26. A grant reached the API only after the
  API restarted on 0.149.26 (prismarouting #565); from 0.149.27 a role or `operator` change
  reaches it at once (revoked and re-granted on 192.0.2.198, `can_operate` followed), and a
  candidate opened before it is closed and answers `CANDIDATE_EXPIRED`, which prisma-web shows as
  an expired change (#11).
- **A dataplane restart through the API is refused on 0.149.25 to 0.149.31** (#51, #53-#57): the
  containers' stop fails early and the restart script gives up without starting them again, and
  every client connection meanwhile counts against the API socket's trigger limit, which keeps
  the API down even after (prismarouting #564). 0.149.27 runs the restart as a host unit of its
  own and resets the socket, but on 192.0.2.198 on 2026-10-04 the host refused to start that
  unit ("could not be started the host's door"), safely (#53). 0.149.28 lets it through the door,
  but on 192.0.2.166 (upgraded from 0.149.14 with a reboot, `operator` granted) the call hung
  for its 180 s deadline without reaching the host (`/run/prisma-routing/api/` missing); the box
  stayed up and prisma-web's monitor, polling every 5 s with a telemetry stream, never lost its
  API (76 of 76 polls answered) (#54). 0.149.29 makes a detached action fail at once with its
  reason (`FAILED_PRECONDITION`, `apply_failed`) when it writes nothing in 20 s; on .166 the
  restart failed so, "the host would not start it" (the host's door refuses the API's command),
  the dataplane untouched (#55); that refusal came from the old API still running against the
  new door during the upgrade. On 0.149.30, on .166 once its API was on 0.149.30 too, the restart
  ran end to end and the API socket came back, but the dataplane came up with its interfaces
  renamed (`eth0`, `eth1`, `eth2`: the restart stopped the boot tuner that names the cards and
  did not run it again), the saved configuration was refused, and the box, managed through the
  dataplane, went dark until its VM was reset (#56). 0.149.31 only cleans up tests. On 0.149.32,
  on .166, a restart through the API with prisma-web's certificate worked: the cards kept their
  names and the box, its API and its configuration came back by themselves in 70-130 s while
  prisma-web's monitor polled. prisma-web offers the restart from 0.149.32 (`RESTART_FIXED`).
  Up to 0.149.32 the call can still answer `apply_failed`, or end with "Socket closed", though
  the box comes back (its check runs before FRR has started; fixed in 0.149.33), so any restart
  that ran (answered, `apply_failed` or a lost connection) puts the box in maintenance until it
  answers again, and the page words `apply_failed` as such; refusals before it runs do not
  (#57). A grant of `operator` that is not saved is gone after the restart, which loads the
  saved configuration. 0.149.33 closes prismarouting #564: the restart waits for the
  configuration to load (retrying up to 180 s, the server waiting up to 300 s), so the call can
  take about four minutes; prisma-web gives it 310 s and counts a passed deadline as a restart
  that ran (#58). On .166 it completed and the box was back whole in about 83 s; the call itself
  still ends "Socket closed", the API restarting with the containers.
  No test reboots a real box. On 2026-10-04 a restart on
  192.0.2.198, whose management address is on a dataplane interface (ens18), took it off the
  network until a VM reboot. Since #52 the monitor leaves a box in maintenance alone: no call
  before the `until` the box gave, otherwise a probe at most every 15 s growing to 60 s, and no
  telemetry stream until it is out. The back answers 409 before calling the box, and the page says
  why. A restart that loses the connection on any release (`Unavailable`, "Socket closed")
  leaves the box in maintenance (`dataplane`) until it answers again, and its audit entry
  records `connection_lost`; the confirmation says a box with its management on the dataplane
  drops off the network. The mock reports `can_operate`; prisma-mock-2 is a 0.149.26 box
  (`MOCK_RELEASE`) whose account has no `operator`, and `mock restart-dataplane drops` makes the
  next restart lose the connection. prisma-web sends no power action or upgrade to a real box.
- 0.150.0 (additive) brings NAT64 (#485 phases 1-4), followed in #59. A pool whose inside
  prefixes are IPv6 is a NAT64 pool, with `PoolConfig.subscriber_length` (25, the delegated
  prefix each subscriber gets, `subscriber-length <32-128>`) and `nat64_prefix` (26, "" is the
  well-known `64:ff9b::/96`, `nat64-prefix <X:X::X:X/M>`); `prefix-inside` takes either family.
  The pool form asks for them once an inside prefix is IPv6, drops them for an IPv4 pool, and
  offers only the FTP ALG on a NAT64 pool (FTP64 since 0.150.1, #60; the box refuses `bypass`
  and the other ALGs there for good in its commit check, each in its own words; a 0.150.0 box
  refuses FTP too); changing the subscriber length warns of a remap as the block size does.
  A NAT64 subscriber is its delegated prefix (`2001:db8:1200:ab00::/56`) in the live log, which
  filters by any address inside it, and in `Clear`'s subscriber target, which takes one; a port
  forward on a NAT64 pool takes an IPv6 private address (edited in Settings, by the grammar). The
  mock takes NAT64 pools (typed and as lines) and FTP on one, refuses another ALG or a bypass on one and a subscriber
  length on an IPv4 pool, and streams a NAT64 subscriber as its /56. A fresh 0.150.0 install has
  `prisma-operator` from the start. 192.0.2.166 is on 0.150.0 since 2026-10-04.
- 0.150.2 (additive) adds PREF64 (RFC 8781), followed in #61: `InterfaceConfig.pref64` (16) are
  the NAT64 prefixes an interface's router advertisements carry, `ipv6 nd nat64 <prefix>`, so a
  subscriber's CLAT learns the NAT64 prefix. The interface form lists them while advertisements
  are not suppressed (and refuses to suppress them while it lists one); typed as `pref64`, as
  lines `ipv6 nd nat64`, written before a suppression and after advertisements are turned on.
  The box refuses one on an interface that does not advertise, and a prefix no NAT64 pool
  translates, in its words; the mock does the same (a NAT64 pool's `nat64_prefix`, or
  `64:ff9b::/96` when empty). The line reading of the interface form also takes
  `ipv6 nd suppress-ra` again, which an earlier `ipv6` rule had kept from being read. On
  2026-10-04 192.0.2.166 (on 0.150.2) was found powered off with no shutdown in its journal,
  and started again; its API was away meanwhile.
- **Known bug in 0.150.2:** `SetConfig` with an `interface` always fails with `UNKNOWN` (the
  repeated `pref64` cannot be handed to the box's worker; fixed in 0.150.3). On 0.150.2 the
  interface form and the shutdown toggle write lines through `Edit`, reading the interfaces
  typed as before (`interfaceSetWorks`, #62). 0.150.3 fixes it: there the form writes typed again.
- 0.150.3 (additive, #558 phase 6) types the rest of `show cgnat`, followed in #63: ten
  `OperationalService` reads, each with the VTY's screen in `text`, behind
  `GET /api/routers/{id}/cgnat/{screen}` (`translation`, `top`, `drops`, `memory`, `blocks`,
  `identity`, `history`, `algs`, `forwards`, `ha`; enums by name: `source` of a translation,
  `verdict` of the history). The CGNAT tab's **Diagnostics** card shows their main fields and
  the router's screen; a router before 0.150.3 answers *unimplemented* (probed with `drops`)
  and gets no card. The translation lookup (public address and port to the subscriber, an IPv4
  address or a NAT64 /56) is an operator's and audited (`router.translation`), as the live log
  is; the box answers NOT_FOUND for an address no pool owns. `show cgnat ha peer <file>` stays
  text through the console (it names a path on the box). `GetSubscriber.blocks`, empty since
  0.148.4, now lists the subscriber's blocks, which the subscriber lookup already shows. The
  mock answers the ten (the line-only mock, as a box before 0.150.3, does not).
- 0.150.4 and 0.150.5 change nothing through the API: they fix the exit status of `prismash -c`
  on the box, which matters only to a client running the VTY over ssh.
- 0.150.6 (additive, #558 phase 7) types the last screens and streams the probes, followed in
  #64. `GET /api/routers/{id}/screens/{ospf-interfaces,isis-interfaces,hardware,routing-logging}`
  relay `ListOspfInterfaces` (the MTU ospfd advertises beside the dataplane's; `mtu_stall`
  marks one that keeps an adjacency from forming), `ListIsisInterfaces`, `GetHardware` (the
  host's NICs, those the dataplane holds, the default route's) and `GetRoutingLogging` (FRR's
  logging; GetLogging stays the CGNAT export); `answered` false is the daemon not answering and
  is shown so. `GET …/snmp-file?kind=mib|zabbix` downloads `GetSnmpFile` under the box's
  filename and media type (the box's enterprise number inside). `POST …/probe/{ping,traceroute,
  mtr}` relays the `ProbeEvent` stream as Server-Sent Events (`probe` with the line and its
  reply, hop or mtr hop, the last with `end`); it is an operator's, recorded as a console
  command, and leaving the panel cancels the call, which stops the probe on the box (one at a
  time per account, count 1-100, 300 s at most; prisma-web waits 320 s). The Routing tab shows
  the OSPF interfaces, IS-IS circuits and FRR logging; the Interfaces tab the hardware and the
  SNMP files; the console page the probes. A box before 0.150.6 answers *unimplemented* and is
  offered none; right after an upgrade the API can answer with the old methods for about a
  minute, and the next read retries. Only `show cgnat ha peer <file>` stays text. `--lab` reads
  the four screens and the SNMP files; no probe is sent from a real box by the tests.
- 0.150.7 changes nothing through the API: the box removes the container images no release it
  keeps uses.
- 0.150.8 brings BFD at the VTY (#559 phase 1), followed in #65: a `bfd` block with `peer`
  sessions and `profile` timers, `neighbor X bfd [profile <name>]` under `router bgp` and
  `[bfd]` on a static route; `show bfd peers` and `show bfd peer <address>`. Through the API they
  are text for now (lines through Edit, screens through Show; typed reads, typed config and a
  session event are phase 2), so prisma-web re-vendors the coverage map and regenerates its
  fallback grammar with them; the Settings editor offers them, and the BGP neighbor form's BFD
  switch writes `neighbor X bfd` as before. A box upgraded to 0.150.8 refuses BFD statements at
  commit until its routing container restarts (a reboot), and says so. **Known bug
  (prismarouting #570):** once BFD is committed, removing it fails the commit check; prisma-web
  shows that refusal in the box's words, and its tests commit no BFD on a real box. 0.150.9
  fixes it: a `no` of a block now removes its whole body (checked on 192.0.2.166).
- 0.150.10 (additive) types BFD's sessions, followed in #66. `GET /api/routers/{id}/screens/
  bfd-sessions` relays `ListBfdSessions` (state by name, seconds in it, diagnostics, both ends'
  timers in ms, the counters; `answered` false is bfdd not answering) and `GET …/bfd/watch`
  relays `WatchBfd` as Server-Sent Events (`bfd` per event: `INITIAL` for each session, then
  `CHANGED` with the previous state, `APPEARED`, `GONE`, `UNANSWERED`; at most 30 minutes; the
  page leaving cancels it). The Routing tab's **BFD sessions** card reads the list and keeps it
  live from the watch, listing each change with its time. BFD configuration stays lines. Over
  SNMP the box serves BFD-STD-MIB (RFC 7331, no traps), but on a real box it answers nothing yet
  (snmpd's user cannot reach bfdd, prismarouting #571): prisma-web reads BFD through the API.
  The mock seeds one session (the `bfd` block's peer on lan0) and one per BGP neighbor with
  `bfd`, and `mock bfd down|up <peer>` flips one for the tests. `--lab` reads the list and opens
  a short watch. 0.150.11 fixes BFD-STD-MIB on a real box (prismarouting #571): SNMP answers it.
- 0.150.12 (additive, #559 phase 3) types BFD's configuration, followed in #67: GetConfig area
  `bfd` (`bfd_peers`, `bfd_profiles`, their timers as `BfdTimers`, 0 / false not stated),
  SetConfig `bfd_peer` (found by address, multihop, local address, interface, VRF) and
  `bfd_profile` (by name) with `timers` or `timers.<field>` masks, DeleteConfig area `bfd` (a
  profile by `name`, a session by `bfd_peer`, or the whole block). The Routing tab's **BFD
  configuration** adds, edits and removes sessions and profiles as fields, through the review; a
  new session on its defaults names `timers` so the box enters its mode. It also reads
  `BgpNeighborConfig.bfd_profile` and a static route's `bfd`, `bfd_multihop`, `bfd_source`,
  `bfd_profile`, no longer among its `extra` words (shown with them in the static routes table).
  A box before 0.150.12 refuses the area and is offered Settings for BFD, as before. The mock
  serves and takes the `bfd` area. **Announced, breaking, for the next release:** NAT64 moves
  to `nat > nat64` with its own API area (#572), and a pool's `mode dynamic` becomes `mode bpa`
  (#573); prisma-web follows them when they ship.
- **0.151.0 is breaking**, followed in #68. NAT64 pools are their own hierarchy, `nat > nat64`:
  `Nat64PoolConfig` in GetConfig's area `nat64` (`TypedConfig.nat64_pools`), SetConfig's
  `nat64_pool`, DeleteConfig's area `nat64`, lines under `["nat","nat64","pool <name>"]`, and
  GetSchema's `nat64` and `nat64 pool` modes. `PoolConfig` loses `subscriber_length` and
  `nat64_prefix` (25 and 26 reserved): area `pools` is the CGNAT pools only, an IPv6 inside
  prefix or a NAT64 pool's name there is refused. A pool's mode is `deterministic` or `bpa`
  (`dynamic` refused; a box upgraded with a saved `mode dynamic` reads `bpa`), and
  `Translation.Source` 3 is `BPA`. `ListPools` adds `level`. prisma-web picks the shape by the
  router's grammar: a `nat > nat64` mode means 0.151.0's (the CGNAT tab then reads area
  `nat64` too, puts a new pool with IPv6 inside prefixes under `nat > nat64`, typed as
  `nat64_pool`, removes it in area `nat64`, offers `bpa` for the mode, and refuses turning a
  CGNAT pool into a NAT64 one or back: it is a new pool); otherwise the old shape, where a NAT64
  pool's own two fields, no longer in this client's contract, are read off the configuration
  tree and written as lines. The pools table marks NAT64 pools. The mock is 0.151.0's: NAT64 pools
  under `nat > nat64` (typed and as lines), `mode bpa`, the refusals above, `level` in
  ListPools. 0.151.1 changes nothing through the API (`show cgnat pool` says `bpa` too).
- 0.151.2 (additive) makes SFP+ modules the ixgbe driver does not list an opt-in (prismarouting
  #574), followed in #69: `unsupported-sfp allow` under `system > hardware` (lines through Edit;
  `SystemConfig.hardware` reads it), in effect from the next boot, and `SystemInfo`'s
  `unsupported_sfp_configured`, `unsupported_sfp_booted`, `unsupported_sfp_booted_known` and
  `hardware_text`. On 2026-10-05 a refused module took 192.0.2.166 dark for about 45 minutes
  after a reboot: the box refused its whole saved configuration, management included, for the
  card that was missing (prismarouting #575 will apply the rest and report the gap). The
  Interfaces tab's **Third-party SFP+ modules** card shows the configured and the booted state,
  says when the next boot will change it, and stages the line (or its `no`) through the review,
  where the box's grammar has the `system hardware` mode. The mock reads the setting from its
  configuration and "boots" with it at a simulated reboot.
- 0.151.3 commits a VLAN sub-interface together with its `cgnat inside|outside` through
  SetConfig or Edit (prismarouting #578): it failed with "the dataplane does not have it", and a
  box saved that way came up with nothing at boot. The commit check's words say `bpa` where 0.151.2
  still said `dynamic` (#577). Nothing else changes through the API.
- 0.151.4 brings back every card the dataplane held across `RestartDataplane` (prismarouting
  #576), the management card included, where on 0.151.1 to 0.151.3 a box with an AF_XDP hot card
  could come back without it. Nothing changes through the API; `RESTART_FIXED` stays 0.149.32.
- 0.151.5 (additive) applies a saved configuration in part when a card is missing at boot
  (prismarouting #575, the 2026-10-05 outage on 192.0.2.166 under 0.151.2), followed in #70:
  the rest is applied, `prisma.v1.Configuration` in grpc.health.v1 turns `NOT_SERVING`, and
  `OperationalService.GetPendingConfiguration` lists the missing cards, the statements left out,
  since when, the configuration file, and whether a card came back after a commit
  (`held_for_a_commit`: then the statements wait for an operator). `save` is refused
  (`FAILED_PRECONDITION`) until they are applied or given up with `Clear`'s
  `TARGET_CONFIGURATION_PENDING` (`clear configuration pending`). The monitor probes the service's
  health with the others (`configuration` in the fleet status, null on a box before 0.151.5); the
  router page shows a banner with the cards and the statements, and an operator can give them up
  through the clear's confirmation. The mock's `mock pending on|off` stands in for the missing
  card. `--lab` reads only the health and the screen.
- 0.151.6 (an SSH login to the VTY during an upgrade waits) and 0.151.7 (the VTY refuses FRR's
  `ip address` in an interface block, naming `ipv4 address`; prisma-web never writes it, and the
  mock already refused it) change nothing through the API.
- 0.151.8 lets `api listen-address` and `snmp listen-address` hold several addresses,
  space-separated (prismarouting #582), followed in #93. GetSchema still states one `address`
  (`many` false) on 192.0.2.166 at 0.151.8, whose configuration holds
  `api listen-address 192.0.2.166 2001:db8:6::166`: from 0.151.8 prisma-web reads those
  two statements' address as a list, each value an address (the matcher and the form check every
  word of a list parameter); `ssh listen-address` and older boxes keep one. For the Prisma side to
  state as `many`. 0.151.9 changes nothing through the API: SNMP answers IPv6, and a running API's
  address can change (on 0.151.5 the change rolled back while the API's proxy held the port, seen
  on .166 on 2026-10-05, where the API's `Save` also wrote a file without the users' password
  hashes and with stale `ssh` lines; fixed by hand there).
- 0.151.10 (SetConfig no longer warns of a bpa pool with no exporter; SNMP settings from the VTY
  take effect) and 0.151.11 (the repository's own test suite) change nothing for prisma-web.
- 0.151.12 (additive, prismarouting #589) gives each side of a CGNAT pool to an `ip prefix-list`
  instead of typed prefixes, followed in #73: `PoolConfig.prefix_list_inside` / `_outside` (27/28,
  `prefix-list-inside <name>`, `no prefix-list-inside`), never both on one side (refused at
  commit); ListPools' `Pool.prefix_list_inside` / `_outside` (14/15), `untranslated` (16, the
  sources the inside list denies) and `outside_excluded` (17), with `prefixes_inside` /
  `_outside` now what a list resolved to (permits less denies; an entry with `ge`/`le` covers
  its prefix only when 32 is in its window). `PrefixListEntry.description` (6) is an entry's own
  description, written at the end of its line. A NAT64 pool takes no list. On a router whose
  grammar has `prefix-list-inside` under a CGNAT pool, the pool form lets each side be its
  prefixes or one of the router's IPv4 prefix-lists (named from the configuration tree);
  switching stages the removal of the other way, and the review warns of the remap. The pools
  table shows a side's list, what it resolved to, the untranslated sources and the excluded
  addresses. Prefix-lists themselves, an entry's description, `insert seq` and `resequence`
  are edited in Settings, by the box's grammar. The mock keeps top-level `ip prefix-list`
  lines, resolves a pool's lists, reports the four fields, refuses at the check and the commit
  what the box does (both ways, a missing or empty list, an entry that matches no address, a
  list that translates nothing or leaves no public address), and a list change re-maps its
  pools. 192.0.2.166 is on 0.151.10.
- 0.151.13 (contract unchanged, prismarouting #585) has Edit take two lines that change the
  candidate as a whole, as in Junos, followed in #74: `replace pattern <regex> with
  <replacement> [upto <n>] [| compare]` (matched in each statement on its own, never across one;
  a level covers what is inside it, not its own header; an empty match and a line break refused;
  `| compare` answers the difference in `output` and stages nothing) and `rename <what> <name> to
  <new-name>` for CGNAT and NAT64 pools, IPv4 and IPv6 prefix-lists, route-maps, BGP peer-groups
  and interfaces (every reference the box can follow, or the whole rename refused). GetSchema does
  not list them and the coverage map marks them n/a, so the built-in grammar does not change and
  the release says whether the box takes them: from 0.151.13 the candidate editor offers
  **Replace or rename**, which builds the line (pattern and replacement double-quoted, `\"` for a
  quote, the VTY's form for a value with spaces or a `|`), previews a replace with `| compare`,
  applies it as an edit, and shows a refusal with its diagnostics. The mock takes both lines in
  its blocks and prefix-lists (not in the interfaces it keeps as fields) and renames pools and
  IPv4 prefix-lists with their references; the main mock reports `0.151.13-mock` (compose's
  `MOCK_RELEASE`), so the guard for syslog disable before 0.149.8 (#31) is checked on the
  line-only mock, which stays `0.149.0-mock`.
- 0.151.14 (additive, prismarouting #588 phase 1) gives `show log` as
  `OperationalService.ListEvents` and the start causes, followed in #75. ListEvents answers the
  box's record, oldest first: `BoxEvent` with `time`, `severity`, `source`, `text` (shown as
  is), `account`, `origin`, `kind` (`commit`, `rollback`, `confirm`, `confirm-expired`,
  `asked`, `start`, `boot`, `upgraded`; more may come) and, for a start, `component` and
  `cause`; its filters are `last` (0 with no `since` is the last 50), `since` (`30m`, `1h`,
  `2d`, `1w` or an ISO date or time), `severity` (that level and above) and `source`, and a
  filter the box does not take is INVALID_ARGUMENT in its words. The back relays it as
  `GET /routers/{id}/events` (501 before 0.151.14); the router page's **Box log** card shows it,
  newest first, with the four filters. `SystemInfo.dataplane_start_cause` (25) and
  `control_plane_start_cause` (26) are `boot`, `operator`, `upgrade`, `unexpected`, or `""`
  when the box has not recorded that start (a release before 0.151.14 started it): with
  `dataplane_restarted`, the Uptime card, the router's header badge and the fleet list say
  "restarted by itself" only for `unexpected`, name the cause for `operator` and `upgrade`, and
  say the start was not recorded for `""` (on 2026-10-05 the "restarted by itself" on
  192.0.2.166 was the 0.151.4 upgrade). The API's own commits, confirms and system actions are
  recorded by the box with the certificate's account. The mock keeps such a record (its commits
  and confirms, the reboots, shutdowns and dataplane restarts asked, and the starts with their
  causes; `mock dataplane-start <cause>` for a start), answers the filters and reports the causes
  from 0.151.14; the line-only mock has no ListEvents. 192.0.2.166 is on 0.151.10.
- 0.151.15 (additive, prismarouting #590) gives `show interface transceiver` as
  `OperationalService.ListTransceivers`, followed in #76: per port (DPDK) or Linux card, the
  module's `status` (DDM, NO_DDM, COPPER, ABSENT, UNREADABLE, with `why`), its identity, and with
  DDM its temperature, voltage and per lane bias, TX and RX power, each a `TransceiverLevel`:
  `known` before `value` and `thresholds_known` before the four thresholds (0 is not absent),
  `level` against them, and for a power `dbm` with `no_light` for 0 mW (no dBm). `names` narrows
  it and `missing` lists a name that is no port; `dataplane_answered` false leaves only the Linux
  cards. The back relays it as `GET /routers/{id}/transceivers?names=` with the status and the
  levels by name (501 before 0.151.15); the Interfaces tab's **Transceivers** card shows it, read
  once a minute (each call reads the modules over I2C): a value not known reads "not measured",
  a level without thresholds is unknown, never an alarm, 0 mW is "no light", and a level past a
  warning or an alarm stands out, counted in the title. The two new notes of `show interface`
  (an RX power past its warnings, a CRC error ratio above 0.01%) are in its text only. The mock
  answers a module of each status (`mock transceiver wan0 rx <mW>` moves wan0's RX power) from
  0.151.15; the main mock reports `0.151.15-mock`.
- 0.151.16 (contract unchanged) says, between an upgrade and the dataplane's restart, why
  ListTransceivers lists no dataplane port: `dataplane_answered` is true, the plugin the dataplane
  still runs predates 0.151.15 and cannot read modules, and the Linux cards are still listed;
  `system dataplane restart` or the next reboot loads the new plugin. No field says it, only the
  note in `text`. Seen on 192.0.2.166 on 2026-10-06 (VTY 0.151.16, plugin 0.151.4), followed in
  #77: with no dataplane port the card says so and shows the box's `text`; the mock answers the
  case on `mock transceivers old-plugin on|off`.
- 0.151.17 (contract unchanged) lets a box whose `snmp listen-address` names one of its interfaces
  come up, SNMP applied once the interfaces are; and drops a redundant line under the
  older-plugin note. On 2026-10-07, with its dataplane restarted, 192.0.2.166's enp1s0 read RX
  -14.9 dBm, a low warning (read only), which the card shows as such; its two virtual cards read
  UNREADABLE with the box's `why`.
- 0.152.0 (additive, prismarouting #588 phase 2) records what the box sees happen, followed in
  #78: new kinds `link`, `transceiver`, `bgp`, `bfd`, `pool`, `collector`, `login`, `settings`
  and `gave-up` (sources unchanged), `BoxEvent.subject` (an interface, a port, a peer, a pool, a
  log stream, an account, `snmp` or `api`) and `BoxEvent.reason` (FRR's last reset, bfdd's
  diagnostic, the threshold crossed, `authentication failed`, a flapping subject's count), and
  `ListEventsRequest.kind` (INVALID_ARGUMENT for a kind the box has not got). A subject changing
  more than 4 times in 5 minutes is one event per 5 minutes, so counting events undercounts a
  flap. The back relays `kind`; the Box log has a Kind filter and shows each event's subject and,
  when the text does not already say it, its reason; a kind the page does not know is shown by
  its `text`. The mock records a BFD session down (with bfdd's reason) and up, a transceiver past
  a threshold, a login and a failed one, and filters by kind from 0.152.0; the main mock reports
  `0.152.1-mock`.
- 0.152.1 (contract unchanged, #592) makes 1500 the default MTU: `mtu` 0 is now 1500, and a box
  upgraded onto it pins `mtu 9000` where it had none (one `host` event says which). prisma-web
  assumes no default MTU: the interface form sends the value typed, and GetConfig names the
  device's MTU. 192.0.2.166 runs 0.152.1.
- 0.152.2 (additive, prismarouting #588 phase 3), followed in #79:
  `OperationalService.WatchEvents(ListEventsRequest)` streams the record as it is written
  (`monitor log`): `severity`, `source` and `kind` select, `last` and `since` say what is sent
  first, and with neither nothing is (the stream starts now, unlike ListEvents' last 50); events
  appended late (a start, a login) can arrive out of time order. The back relays it as
  `GET /routers/{id}/events/watch` (Server-Sent Events: `open` at once, `event` each, `error`,
  `end`; cancelled when the page leaves, at most 30 minutes, as the BFD watch), and the Box log's
  **Follow** switch adds each event as it comes, sorted by time. The first reading of each boot
  says what already stands wrong, once, as events whose `text` begins "standing at start: " (the
  same kind, subject, severity and reason as a change): the Box log marks them. The record's
  remote syslog destinations are `system > logging` (`host <address> [port <n>] [protocol
  udp|tcp] [severity <level>] [source-address <a>] [vrf <name>]`, lines through Edit at
  `["system","logging"]`, typed in `SystemConfig.log_destinations`; ports default to 514 udp and
  601 tcp), and `SystemInfo.logging` says how each goes (`known`, `state` ready, sending or not
  reached with `error`, `sent`, `last_sent`; `logging_text`): the Box log lists them with their
  state and links to Settings at `system > logging`, which edits them by the grammar (the built-in
  grammar has the new mode). SNMP's two new traps are an NMS's concern. The mock streams its
  record, says a standing-at-start event (lan0's dirty fibre), keeps the destinations and reports
  UDP ones as sending and TCP ones as not reached; the main mock reports `0.152.2-mock`.
  192.0.2.166 runs 0.152.2.
- 0.152.3 (contract unchanged) sends BFD-STD-MIB's `bfdSessDown`/`bfdSessUp` traps: an NMS's
  concern; ListEvents, WatchEvents and WatchBfd are as they were.
- 0.152.4 (additive, prismarouting #580) puts the box's management in a VRF of its own, followed
  in #82: `system > management > vrf <name>` (lines through Edit at `["system","management"]`,
  `no vrf`; the VRF must be a `vrf <name> table <id>` of the box with an interface in it, or
  `commit check` refuses it), read typed in `SystemConfig.management` (12, KeyValue) and reported
  in `SystemInfo.management` (29, `ManagementState`: the VRF and its table, the table the box's
  own traffic goes to per family, the three host settings it needs or `known` false, the
  interfaces in the VRF, `in_effect`) and `management_text` (30). The API keeps listening where
  it did; a commit that moves management in or out of the VRF may end the streams and sessions
  opened over it. The Interfaces tab's **Management** card shows the main table or the VRF with
  all of that, says when configured and in effect disagree, links to Settings at `system >
  management` (the built-in grammar has the new mode) and warns that moving it can end the
  connections made over it, prisma-web's included. The mock keeps the statement, refuses a VRF it
  has not got at commit, and reports the state; the main mock reports `0.152.4-mock`.
  192.0.2.166 has its management in `vrf mgmt` (table 100, enp6s18), read only on 2026-10-08.
- 0.152.5 (contract unchanged, prismarouting #593) lets `ssh listen-address` hold several
  addresses, as `api` and `snmp` since 0.151.8 (#93), and prints IPv6 bracketed as sshd does
  (`192.0.2.166 [2001:db8:6::166]`; with none, `0.0.0.0 [::]`, where it read `[::]` or
  `0.0.0.0`); `no ssh listen-address` is a statement now. GetSchema marks the three `many`, and
  the coverage map writes them `<A.B.C.D|X:X::X:X>...`. Followed in #94: the built-in grammar's
  parser reads a trailing `...` as a list of that kind (each value checked), a bracketed IPv6
  address is an address wherever one is (matcher and form), and the mock's schema states `many`
  for such a list. #93's reading of `api`/`snmp listen-address` as lists on 0.151.8 to 0.152.4,
  whose schema says one address, stays for those boxes.
- 0.152.6 (contract unchanged, #594): right after a commit moves the management card to another
  VRF, the API answers on the IPv6 management address at once (it could stay unresolvable for
  over 20 s). Nothing for prisma-web to change.
- 0.152.7 (contract unchanged, #595): a commit that moves an interface between VRFs, or removes a
  VRF, waits for FRR's zebra on each move - milliseconds normally, about a second a move under
  load, at most 10 s - and a wait that runs out is a `warning` event of kind `vrf-settle`, the
  commit not failed. Followed in #84: prisma-web called Commit, Edit and SetConfig with its 10 s
  default, so a commit of two moves could read as failed (`502 router_unavailable: Timeout
  expired`, measured with the mock delaying its commit 12 s) while the box applied it; Commit,
  Check, Edit, SetConfig, DeleteConfig, Confirm and Rollback now have 120 s (`COMMIT_TIMEOUT`).
  The Box log offers `vrf-settle` among its kinds. The mock's `mock commit-delay <s>` makes its
  next commit that slow.
- 0.152.8 (additive, #596): `GetTuningAdvice` (`show system tuning advice` typed) answers after
  its measuring window, 1 to 60 s. Vendored with 0.152.9; prisma-web does not call it yet (a
  later issue).
- 0.152.9 (additive, #598, asked for by prisma-web): `SystemInfo.cpu_topology`, `cpu_usage`,
  `cpu_cores_text` and `cpu_usage_at`; `GetHistoryRequest.cpus` and `HistorySample.cpus`.
  Followed in #87: the Resources card shows the model, sockets, physical cores, threads per core,
  logical CPUs and NUMA nodes, and each map tile its socket and core; a new **CPU usage** card
  (router page and home dashboard, lines or heatmap, 15 min to 24 h) shows each CPU now and over
  time from `GET /api/routers/{id}/cpu-history?minutes=1..1440` (GetHistory with `cpus` and
  `workers`, nothing else). A CPU's load is `busy_ratio` over the saturation figure (0.5) when
  `polling` - its `busy_percent` reads ~100 whatever it forwards - and `busy_percent` otherwise;
  a polling main thread (a box with no workers) has no busy ratio and shows *polls*. The usage is
  the box's last minute: empty for a minute after its API starts, which the card says. On a box
  before 0.152.9 the history falls back to the workers' `busy_ratio`. `cpu_usage_at` is a
  timestamp field (`build.rs`).
- 0.152.10 (contract unchanged): SNMP only, ENTITY-MIB and ENTITY-SENSOR-MIB for the ports and
  their modules. prisma-web reads the same through the API's transceiver fields; nothing to change.
- 0.152.11 (additive, #558 closed): `GetHaStatusRequest.peer_path` is `show cgnat ha peer <file>`.
  Followed in #95: the CGNAT HA screen takes an optional absolute path (checked before the box,
  `GET /api/routers/{id}/cgnat/ha?peer_path=`) and shows the path read and, when the copy was not
  read, the box's reason, which is not an error status. A box before 0.152.11 would ignore the
  field and answer the default copy as if it were the one asked, so the back end refuses a path
  there (501, the release named); the front offers the field only from 0.152.11. The coverage map
  is all typed (778, 0 text, 0 none); the grammar regenerated from it is unchanged in shape. The
  event record (#588) now writes link and module events of the cards Linux holds with `source
  host` and "interface X (held by Linux)", and flaps between two readings (`reason flap`):
  prisma-web filtered by kind already, and its source filter offers Host; the mock records both.
- 0.153.0 (contract unchanged): the ISO's serial console (#600). Nothing for a client.
- 0.153.1 (additive, #485): `HaRouter.family` (4 or 6; 0 from an older box, read as 4). `vrrp
  <vrid> address` takes IPv6 (the link-local first), and such an id is two virtual routers, one per
  family, each with its own state and virtual MAC (`00:00:5e:00:02:<vrid>` for IPv6). Followed in
  #96: the CGNAT HA screen and the VRRP page key a router by interface, vr_id and family and label
  it IPv4 or IPv6; the mock answers vrid 10 twice from 0.153.1 and `family` 0 before it. The
  coverage map's `vrrp ... address` now reads `<A.B.C.D | X:X::X:X>`; prisma-web edits VRRP only as
  lines, so the box's `commit check` sentences (an IPv6 router with no link-local; an IPv4 router
  tracking an interface with no IPv4 address, a new warning that existing configurations may show)
  reach the operator through the existing validate and commit screens. NAT64 pools in a VRRP pair
  now fail over; nothing to change.
- 0.153.2 (contract unchanged): a lab bench (#475). Nothing for a client.
- 0.153.3 (additive, #602): `UpgradeProgress` gains `downloaded_bytes`, `total_bytes`,
  `bytes_per_second` and `seconds_left`, and `Upgrade` streams live: after the URL, a `DOWNLOAD`
  every ~5 s with the progress, and one with only a message per connection dropped and resumed or
  package downloaded again. Followed in #97: the Upgrade card read each message's phase already;
  it now keeps only the latest progress, last, as a bar and the box's own precision (decimal 0.1 MB,
  KB/s under 1 MB/s), leaves out a size or time the box could not tell (0), and keeps the other
  `DOWNLOAD` lines as rows. "Last run" (GetUpgradeStatus) shows the numbers during a download. The
  back end already passed every field. The mock streams a download with a stall and a resume from
  0.153.3. A sha256 mismatch retried once and a `FAILED` output naming the connections need nothing.
- 0.153.4 to 0.153.8 (contract unchanged): screen text (`GetHardware`'s claim note), which public
  address a BPA arrival gets, fewer `settings` warnings at boot, a lab, and a statistics segment
  sized per thread. prisma-web parses none of it; nothing to change.
- 0.154.0 to 0.155.6 (contract unchanged): the BNG arrives as configuration text (`pppoe`, then
  RADIUS under `aaa`), `show pppoe` screens, `pppoe_session<n>` and `tap1863` interfaces the client
  must not configure, and the events' component `bng` with kinds `start`, `exit` and `radius`.
- 0.155.7 (additive, #597), 0.155.12 (IPv6) and 0.155.15 (shapers): the BNG typed. Followed in #98
  for its reads and clears: the `BNG` pages list the sessions (IPv6 prefixes, the plan), a
  session's shapers and policers, the summary with each RADIUS server's state, and the session
  trail with its hash chain; the trail is an operator's and recorded. The clears need 0.155.9
  (before it only root may, and a client's certificate never is), so prisma-web refuses them
  there; a box before 0.155.7 is 501 with the release named. The box log offers the kinds `radius`
  and `trail` (0.155.5, 0.155.11), and shows any other kind as it comes. The configuration areas
  `pppoe` and `aaa` are followed in #99: BNG > Configuration reads both blocks and stages changes
  by the fields named (the IPv6 fields and the shapers only when named, as the contract asks of a
  client that writes the block whole), each list whole; the secrets are write only and never
  reach the browser, a summary or the change log.
  The same release says that `GetRunning` and `ShowCandidate` carry the box's secrets (BGP, SNMP,
  RADIUS) and that a client must not show that text raw; prisma-web did until #100, which masks
  every secret in each configuration text it returns (0.156.11 adds a WireGuard tunnel's keys).
- 0.155.8 to 0.155.11, 0.155.13, 0.155.14, 0.155.16 to 0.155.19, 0.156.0 to 0.156.3 (contract
  unchanged): session limits, bug fixes the release gates above follow, SNMP, a VM's management
  card in a VRF, the medium, documents, and `LookupTranslation`'s text saying `BPA`
  (prisma-web reads `source`).
- 0.156.5 (contract unchanged): the commit check says the `pppoe` and `aaa` refusals, so
  SetConfig answers them as FAILED_PRECONDITION in the VTY's words and the review shows them
  (#99); two are new (#622): an address pool no CGNAT pool serving VRF 0 covers, and a
  Disconnect/CoA listener on an address the box does not hold.
- 0.156.4 (contract unchanged): a certificate naming root, or one naming no account, is
  `UNAUTHENTICATED` in the box's words. prisma-web's certificates name `prisma-api`; the fleet
  status shows the refusal as it comes.
- 0.156.6 and 0.156.7 (contract unchanged): wording, and `LogStream.spill_cap_bytes` sized from the
  log volume; the log export card already shows the cap the box sends.
- 0.156.8 (contract unchanged): `rebalance enable|disable` under `nat > cgnat`, read in
  `cgnat_globals`' `other` and written as a line; the CGNAT settings switch it (#101).
  `show cgnat blocks` gains a first line prisma-web does not parse.
- 0.156.9 (contract unchanged): measurement labs and `docs/sdwan.md`; nothing to change.
- 0.156.10 (additive) and 0.156.11 (additive): tunnels (#626, #627). Followed in #101: the
  Tunnels page reads `ListTunnels` and the area `tunnels`, writes a tunnel as lines at `interface
  tun<n>`, says NOT ENCRYPTED for GRE and IPIP, and keeps a WireGuard key write only (typed or
  `generate`, never read). `InterfaceConfig.tcp_mss` is a field of the interface form; the
  interface kind `tunnel` sends its edit to the Tunnels page. A loopback created by a commit now
  comes up unless it says `shutdown`; prisma-web reads its state as the box reports it.
  The coverage map writes a placeholder of two shapes with spaces (`<A.B.C.D | X:X::X:X>`);
  `scripts/config-grammar.py` makes it one word for the structured editor.
- 0.156.12 (additive): IPsec IKEv2 tunnels (#628). Followed in #102: the tunnel form offers mode
  `ipsec` and `tunnel protection ipsec` on GRE, writes the `tunnel ipsec` statements as lines and
  refuses what the commit check does; a tunnel card shows the IKE SA, the CHILD SAs and the last
  failure, and says when the IKE daemon cannot be read instead of showing it down. The
  preshared key is write only: `ike_preshared_key_set`, masked in every text the back end hands
  over. The box shows a key it generates once, at its prompt (a file must carry the key, and
  `clients.md` says a line's output is no channel to parse), so the form makes the key in the
  browser and shows it there once, for the peer. `ListIpsecPki`, `ImportIpsecPki` and `DeleteIpsecPki` are `GET/POST
  /api/routers/{id}/ipsec/pki` and `DELETE .../ipsec/pki/{name}`: the PEM goes to the box and
  nowhere else, a refusal is stripped of any line of it, and the audit log records the kind, the
  name and the fingerprint.
- 0.156.13 (additive): BGP listen ranges (#629). Followed in #104: the BGP page lists, adds and
  removes `bgp listen range <prefix> peer-group <group>` and sets `bgp listen limit`, as lines at
  `router bgp <asn>` (`BgpConfig.listen_ranges`, `listen_limit` read them), and refuses what
  `commit check` and FRR refuse: a group not declared or without `remote-as`, host bits, two
  ranges that overlap. A peer-group a range names is not offered for removal. A session a range
  accepted (`BgpNeighbor.dynamic`) is listed as such, not as one the configuration lacks.
- 0.156.14 (additive): a branch's WAN by DHCP (#631). Followed in #104: `ipv4_dhcp` and
  `dhcp_distance` are fields of the interface form, offered on a port, a sub-interface or a
  bundle and refused beside a typed IPv4 address; a line `ipv4 address dhcp` is no address. The
  Interfaces page shows `Interface.dhcp`. The tunnel form writes `tunnel source <interface>`
  (`source_interface`); `source` is then what it resolved to, and a card shows the box's
  0.0.0.0/8 placeholder as a tunnel waiting for an address. `ipv4 address pppoe` is refused by
  the box until 0.157.5; the web offers it from then (#109).
- 0.156.15 (contract unchanged): 0.156.10 to 0.156.14 list each PPPoE session's interface
  (`interface pppoe_session<n>` with its `tcp-mss`) in the running configuration (#634).
  Followed in #104: the back end drops those blocks from every configuration text and diff it
  hands over (`mask_text`) and those interfaces from GetConfig, whatever the release.
- 0.156.16 (additive): a tunnel's path quality (#630). Followed in #105: the tunnel form writes
  `quality probe stamp|icmp [destination <address>]`, `quality threshold`, `quality hold` and
  `quality hysteresis` as lines under `interface tun<n>` (`TunnelConfig.quality_*` read them; 0
  is no threshold, -1 a timer not said), and refuses what the VTY and `commit check` refuse:
  values out of range, a destination that is not unicast, no far end to probe on a subnet wider
  than a /30 or /31 with no destination, a destination of a family the tunnel holds no address
  of. With no probe the form sends `no quality`, so "quality without a probe" never leaves it.
  The Tunnels page shows `Tunnel.quality_*`: a table like `show quality` and, on each card, the
  probe, the thresholds, the figures (each direction's for STAMP; ICMP says it has none), and a
  demoted path's reason, local preference and prepend. `quality_state` "" is shown as
  unreadable with `quality_unreadable`, never as good. ListTunnels is read every 5 s on such a
  box, the prober's window, and every 10 s before it. `commit check`'s warning about a BGP
  session over a measured tunnel with no import policy reaches the review as the box words it.
- 0.156.17 to 0.157.3 (contract unchanged, the three files byte for byte; followed in #107).
  0.156.17 and 0.157.1 fix labs only. 0.156.18 gives back 2 GB of hugepages an untuned box held
  and never used. 0.157.0, a minor, carries SD-WAN (0.156.9 to 0.156.16) on the install medium:
  through the API a box upgraded to it has nothing new over 0.156.16. 0.157.3 is documentation.
  0.157.2 (#640) stops the VTY falling back to a shared-memory client that VPP reaped, which
  could block VPP's main thread and leave the CLI, the API and the counters dead (seen as
  GetVersion taking 3 to 14 s). A message the dataplane cannot be sent is now refused at once,
  "the dataplane could not be asked", distinct from "the dataplane does not have it". prisma-web
  shows that refusal as the box words it, so the operator knows to retry rather than reading it
  as absent configuration.
- 0.157.4 (additive): steering by prefix and DSCP (#642). Followed in #109: the Tunnels page reads
  GetConfig area `steering` and `ListSteeringRules` (every 5 s, as clients.md asks: the box reads
  the dataplane's counters per rule) and writes the `traffic-steering` block as lines through
  Edit, at `["traffic-steering"]` (`interface <name>`, `no rule <name>`) and
  `["traffic-steering", "rule <name>"]` (`match destination`, `match dscp`, `via`). The rule
  form refuses what `commit check` refuses that it can know: a rule that matches nothing or names
  no tunnel, a tunnel not configured or with no address of the rule's family, two rules with the
  same match (`ef` and `46` are one), a destination with host bits or inside a connected subnet,
  and offers as interfaces only ports with no CGNAT; the rest (tables, VRFs) reaches the review in
  the box's words. A rule's `state` "" is shown as unknown with `unreadable`, never as steering.
- 0.157.5 and 0.157.6 (additive): a WAN that dials by PPPoE (#643, fixed in 0.157.6). Followed in
  #109: the interface form writes `InterfaceConfig.ipv4_pppoe` and the `pppoe_*` fields through
  SetConfig. `pppoe_password` is write-only: the form sends it only when one is typed (empty keeps
  the one held, as the contract says), shows `pppoe_password_set` as "a password is set", and the
  staged list and the preview say `pppoe_password (set, not shown)`; the back end blanks
  `pppoe_password` on every GetConfig answer and masks `pppoe password` in every text, as it does
  every `password`. `no ipv4 address pppoe` takes every `pppoe` statement with it, so the form
  sends that field alone to stop dialling. The form refuses DHCP and PPPoE together, PPPoE beside
  a typed address, on a loopback or a tunnel, in a VRF, and with no username or password. The
  Interfaces page shows `Interface.pppoe` (state, addresses, distance and whether its default
  route is the preferred one, the last failure in pppd's words, the tunnels that follow it) and
  offers nothing to edit on the session's own `pppoe-client<n>` row.
- 0.157.7 (contract unchanged): a tunnel sourced from a DHCP or PPPoE WAN gets a /32 to its far
  end through that WAN (#646), and `show route` names a tunnel route's hop right (#647). Nothing
  for prisma-web to change.
- 0.157.8 to 0.158.3 (contract unchanged, #111): fixes inside the box, nothing for prisma-web to
  change. 0.157.8: `exit` after a commit that touched FRR no longer says the change was discarded
  (#648), which the console showed in the box's words; a tunnel made again under its name gets its
  STAMP sockets back, so its quality is measured again instead of "no probe answered" (#649).
  0.157.9, 0.158.1 and 0.158.2: IPsec against IOS-XE after a rekey collision or a deleted IKE SA,
  and behind a NAT whose address changed (#650, #654, #655); the tunnel's SAs read the same.
  0.158.0, a Y release: the medium's installer carries the PPPoE client (#644), and the MIB's
  PPPoE group has its own OID (#653). 0.157.10 and 0.158.3 are documentation only.
- 0.158.4 to 0.158.6 (the coverage map only, #113): four console screens and a fix to `save`,
  nothing in the API. `show system load` (#659) prints GetSystem's `worker_load`, which prisma-web
  already shows, plus a window's packets a second and a headroom floor the API does not carry;
  `show interface drops` (#656) splits ListInterfaces' `drops` by reason on the console only;
  `show running-config interface <name>` and `show configuration interface <name>` (#657) select
  one interface's block. `commit`, `rollback` and `save` are listed at every configuration level
  (#658), and 0.158.6 stops `save` warning right after a commit (#662); prisma-web commits through
  the API and is not affected. 0.158.5 gives the MIB and `show bpa pool` the blocks and ports left
  per pool and per worker (#661); ListBlocks already carries `blocks`, `in_use` and `lent`, from
  which prisma-web computes the same figure (#114).
- 0.158.7 to 0.158.10 (#115), three of them asked for by prisma-web after 0.158.6: 0.158.7 prices
  the busy ratio from the window's exact calls and vectors (#664); before it, six hours after a
  start, a loaded worker could read 0% and an idle one 100% in `worker_load` too, which the load
  widget drew as given. 0.158.8 refuses `router bgp <AS>` when the default VRF already runs
  another AS, naming it (#665): the commit check's words reach the editor as they are. 0.158.9
  fixes `show route verbose` on blackholes (#668), a console screen. 0.158.10 asks `GetSystem`'s
  nine questions in one block (0.96 s to 0.20 s on a production box) and answers a second client
  inside the busy meter's window with the reading just taken (#669), which is what made the status
  read take up to 1.5 s (#112); `api.md` now says to poll it no oftener than every 5 s, which is
  what prisma-web does. It adds `GetInterfaceDrops` (#670): prisma-web shows it as the Interfaces
  page's "Why packets were dropped" card (#115).
- 0.158.11 (#116), the third request: `GetSystemLoad` (#671) measures `show system load` over a
  window: each worker's packets a second, the busiest worker, a floor on its headroom (unset under
  5% busy), the cards' losses and the buffer pool. It takes the window to answer, in the account's
  operational process, so prisma-web never polls it: the dataplane load widget measures it when
  asked, over 2 s, with the call's deadline at the window plus 10 s, and the back end refuses a
  window outside 1-10 s so a measurement cannot hold the 5 s status read past its 4 s timeout.
  The main mock and the SD-WAN branch mock reported 0.158.11.
- 0.159.0 (#117), a Y release: `commit at <when>` and `system reboot at <when>` (#666), two slots the
  box carries out by itself from a file a timer polls every 15 s, so no session is needed then.
  `CommitRequest.at` and `SystemActionRequest.at` take "04:00", "tomorrow 03:00", a weekday,
  "YYYY-MM-DD HH:MM" or "in <n> minutes|hours" in the box's local time, at least a minute and at
  most 30 days ahead; `GetSchedule` lists both with their moment and the account that asked;
  `Clear` cancels them (`TARGET_SCHEDULE_COMMIT`, `_REBOOT`, `_ALL`). The box takes a scheduled
  commit "as it is": it refuses `at` with a comment, a confirm window or an acknowledgement, and
  at the moment refuses it if the running configuration changed meanwhile; an action more than 10
  minutes late is dropped. **A box before 0.159.0 ignores `at`, an unknown field there, and would
  commit or reboot at once**: prisma-web reads the release first and answers 501 without sending
  anything. It keeps the user's comment in its own change log (`config.commit_scheduled`,
  `router.system.reboot_scheduled`). The medium's kernel moves to 6.1.195-1.
- 0.160.0 (contract unchanged, #121), a Y release: `show running-config`, `show configuration`
  and the saved file print the box in labelled sectors (#663): `! cgnat`, `! interfaces`,
  `! system`, `! services`, `! access`, `! snmp` and `! routing`, none for an empty one. They
  are comments: every reader of configuration text in prisma-web skips a line that starts with
  `!` (`config_model::tree` already did; `block_lines`, which gives a masked secret back, and the
  BGP session's configuration lines of #118 skipped only a lone `!`). Inside the box: a worker no
  longer dies on a non-first TCP fragment (#672, about 1,050 subscribers dropped for 8 s on a
  production box), and the API's history reads the live dataplane after a restart (#673): the
  traffic chart no longer reads 0 bps for minutes after a dataplane restart. The main mock prints
  the sectors from 0.160.0; it and the SD-WAN branch mock report 0.160.0.
- 0.160.1 (contract unchanged, #129), a patch inside the box: a `next-hop blackhole` the kernel
  already held (loaded at boot, or installed by zebra before the dataplane's socket existed) is
  now put into the dataplane's FIB too (#667); before, a packet for a pool address with no session
  followed the default route instead of being dropped. Nothing for prisma-web to show; the mocks
  report 0.160.1.
- 0.160.2 (contract unchanged, #132): the console's `show system load` prints, under the headroom,
  a `bench reference` - what the bench measured seven workers forward - with its source (#660).
  It is in the screen's text only, not among `GetSystemLoadResponse`'s fields, so the headroom
  card shows nothing new; the console shows it as printed. The mocks report 0.160.2.
- 0.160.3 (contract unchanged, #134): `show system load`'s reference line gives both the bench's
  figure and what a worker carries inside a production VM (4 to 6 times less), and says which to
  plan with (#697). Text only, as in 0.160.2. The mocks report 0.160.3.
- 0.160.4 (contract unchanged, #137): the dataplane no longer aborts out of memory after about a
  day and a half of traffic: the CGNAT's queue of ports waiting out their hold-down was reset only
  when empty, which a busy box never lets happen, so it grew by 47 to 70 MB of heap an hour (#707,
  seen on the first production box). The console gains `show bpa quarantine`. The mocks report 0.160.4.
- 0.160.5 (contract unchanged, #138): a dataplane restart that systemd's own stop and start
  overlapped logged its second start as unexpected; the box now records it as asked (#708), so the
  events and `GetSystem`'s start cause prisma-web shows read right. The mocks report 0.160.5.
- 0.160.6 (contract unchanged, #139): `TelemetryService.Subscribe` kept one statistics reader for
  the life of the stream, so a stream held open across a dataplane restart read the dead
  dataplane's counters until it ended (#709) - prisma-web's collector holds exactly one, and the
  traffic chart read 0 bps after the first production box's restarts. Fixed on the box; and
  prisma-web takes the stream again whenever `GetSystem.dataplane_started` moves between two
  readings (`registry::dataplane_restarted`), so a box before 0.160.6 is covered too. The mocks
  report 0.160.6.
- 0.161.0 (#140), a Y release, the two things prisma-web asked for: the capture of one subscriber
  (#706: `StartCapture`, `GetCapture`, `ListCaptures`, `StopCapture`, `DeleteCapture`,
  `StreamCapture`, `AnalyzeCapture`, an administrator's, IPv4 on the CGNAT's inside interfaces,
  headers only, one at a time, at most 120 s and 200,000 packets, refused or stopped above 70% busy,
  kept 15 minutes) and traffic by named prefix set (#701: `SetPrefixSets`, `ListPrefixSetCounters`,
  counted before the CGNAT rewrites an address, lost with the dataplane). prisma-web shows the
  capture as the router's Capture page: an inside address, a PPPoE login or a public address and
  port, which it resolves on the box (`ListPppoeSessions`, `LookupTranslation`) since the API takes
  inside addresses only; the progress, the table per port said plainly, the pcap in the packet
  viewer (#136) or as a file. The sets feed the content donut (#141, 0.77.0): an administrator turns
  counting on per router, and prisma-web pushes the catalog and reads the counters every minute. The
  mock answers both, with made-up packets and counters, and loses them on a dataplane restart; it
  and the SD-WAN branch mock report 0.161.0.
- 0.161.1 (contract unchanged, #142): a TCP segment shorter than its 20-byte header is refused
  instead of read past its end (#690, found by AddressSanitizer); its flags could have come from an
  earlier packet and set a session's TCP state. The mocks report 0.161.1.
- 0.161.2 (contract unchanged, #143): Prisma's own build only (`make -j test` on a clean tree, #691);
  nothing a running box does. The mocks report 0.161.2.
- 0.161.3 (contract unchanged, #144): Prisma's repository and medium no longer carry a customer's
  identifying values (#710); nothing a running box does. prisma-web's files, history and issues name
  no customer either. The mocks report 0.161.3.
- 0.161.4 (the coverage map only, #146): the box keeps the last `SetPrefixSets` and puts it back,
  with an event, after a dataplane restart or a reboot (#713). prisma-web takes sets the box holds -
  the same names and prefix counts - as loaded with a new baseline instead of pushing them again, so
  a box that just came back is not loaded twice. The mocks report 0.161.4 and keep the sets across a
  restart from it.
- 0.161.5 (no contract change, #147): the tuner can set the RX ring of the dataplane card
  (`PRISMA_RX_DESC` in `tune.env`, #714), which the API does not reach. The mocks report 0.161.5.
- 0.161.6 (no contract change, #148): only the router project's README and CONTRIBUTING change
  (#715). The mocks report 0.161.6.
- 0.161.7 (no contract change, #149): only a wiki tool of the router project changes (#716).
  The mocks report 0.161.7.
- 0.161.8 (no contract change, #150): only the router project's wiki changes (#717). The mocks
  report 0.161.8.
- 0.161.9 (no contract change, #151): only the router project's wiki and its tests change
  (complete configuration scenarios). The mocks report 0.161.9.
- 0.161.10 (no contract change, #152): only the router project's wiki and its tests change
  (six more scenarios). The mocks report 0.161.10.
- 0.161.11 (no contract change, #153): the tuner can set the TX ring of the dataplane card
  (`PRISMA_TX_DESC` in `tune.env`, #722), which the API does not reach; the wiki is split in three
  languages. The mocks report 0.161.11.
- 0.161.12 (the coverage map only, #154): the RX and TX rings of the dataplane card are set
  with `rx-ring <n>` and `tx-ring <n>` under `system > hardware` (#712); a figure the installed card
  does not take is refused where it is typed, with what it takes, and `show system hardware`
  (`SystemInfo.hardware_text`) lists the cards, their limits and the rings configured. prisma-web's
  grammar offers the four statements; the Interfaces page has a "Card rings" card that reads the
  configured figures from the running configuration, shows the router's hardware text and stages
  the rings for review and commit (they take effect at the next boot). The mocks report 0.161.12 and
  take the rings with an ixgbe card's rule (64 to 8192 in steps of 8).
- 0.161.13 (no contract change, #155): a commit under `system hardware` prints only what it
  changed (#724), and a commit of a ring, `cpu` or `memory` warns that what is committed and not
  saved is lost at a boot, since the boot replays the saved file (#725) - how the first production
  box lost a ring. prisma-web marks the rings and the third-party SFP+ setting `saveForBoot`: after
  their commit it asks to save for boot (the router's `save`), never saving without the click, and
  their warnings say "once saved for boot". The mocks report 0.161.13.
- 0.161.14 (no contract change, #156): the router project is licensed under the GPL, version 3
  or later (#726). The mocks report 0.161.14.
- 0.161.15 (no contract change, #157): only two entries of the router project's CHANGELOG are
  cleaned. The mocks report 0.161.15.
- 0.161.16 (no contract change, #158): a `system cpu` or `system memory` commit on a router
  whose dataplane runs no longer hands the management card to DPDK (#712); before it, the tuner run
  live could name that card in startup.conf. prisma-web's commit review reads the running and the
  candidate configuration under `system > cpu` and `system > memory` on a router before 0.161.16
  (or of unknown release); when either changes it says the change can cost the router its
  management and keeps Apply disabled until the risk is acknowledged. The mocks report 0.161.16.
- 0.161.17 (no contract change, #159): only the router project's lab, tests and tools change; a
  bench measures what one `vppctl` command costs the traffic (#728). The mocks report 0.161.17.
- 0.161.18 (no contract change, #160): the router's SNMP agent stops running `vppctl show
  hardware-interfaces` on every poll (it stopped every dataplane worker) and reads the interfaces
  over the binary API (#728); prisma-web does not use that agent. The mocks report 0.161.18.
- 0.161.19 to 0.161.21 (#163): MPLS (prismarouting #731). `InterfaceConfig.mpls` (field 26,
  `mpls` in an interface, #733) lets labelled packets in on it, in the dataplane and on its
  Linux pair; the Interfaces form offers it from 0.161.19 (`MPLS_FROM`), as a typed field or as
  the line `mpls`/`no mpls`. `mpls ldp` (a block) and `address-family ipv4|ipv6 labeled-unicast`
  (0.161.20) are new statements of the coverage map, so the structured editor offers them with
  no code of its own. `VersionInfo` gains `license`, `source_url` and `donate_url` (`show
  license`, #735): the overview's uptime card shows the license linked to the source, and the
  donation link, each only when it is an http(s) address. 0.161.21 changes no contract: IPv6
  labels, and the limits (no 6PE or VPNv6 over an IPv4 core, no IPv6 labeled-unicast origin)
  written down on prismarouting #737; prisma-web offers none of them. The mocks report 0.161.21.
- 0.162.0 to 0.162.2 (#164): RSVP-TE (a service of the router's own, 0.162.0, configured by a
  file there; no contract change), then in the VTY (0.162.1): `mpls traffic-eng router-id` and
  `mpls traffic-eng tunnel <name>` are blocks of the coverage map, so the structured editor offers
  them, and `OperationalService.ListRsvpTunnels` (#740) lists the LSPs the router is the head,
  a transit or the tail of. 0.162.2 adds `OperationalService.GetMpls` (#741): `show mpls ldp
  neighbor|binding|discovery` and `show mpls table` as rows, with `ldp_unreadable` and
  `labels_unreadable` telling a silent daemon from an empty answer. prisma-web reads both as
  screens (`/routers/{id}/screens/mpls` and `/screens/rsvp-tunnels`) and shows them on
  Routing > MPLS: a silent ldpd is said as LDP not configured, label 3 as "pop", and a router
  without the calls gets a note that MPLS needs 0.162.1. The mock draws the rows from its
  configuration (`mpls ldp`, `mpls traffic-eng tunnel` with a `destination`). The mocks report
  0.162.2.
- 0.162.3 to 0.162.5 (#165): 0.162.3 is documentation only (VPNv6 and 6PE measured against a
  real FRR PE). 0.162.4 adds `OperationalService.ListFlowspecRules` (#730 stage 1, `show
  flowspec`): each rule bgpd holds with its peer, family, components, action, a `state` and what
  the dataplane can do with it (`enforceable`, or `unsupported: <what>`), with `unreadable` for a
  silent bgpd. 0.162.5 (stage 2) enforces: `flowspec interface <interface>`, `flowspec peer
  <address>` and `flowspec maximum-rules <1-10000>` (off by default) make the box drop the drop
  rules of the accepted peers on those interfaces' input, and `state` becomes `enforced` (read
  back from the dataplane), `pending` or `refused`; the proto is the same as 0.162.4's. prisma-web
  reads the call as the screen `/routers/{id}/screens/flowspec` and shows it on Routing >
  FlowSpec, with the counts by state, a note when every rule is only received, and a note on a
  router before 0.162.4; the structured editor offers the three statements from the coverage
  map. The mock takes them as top-level statements and draws three rules per accepted peer (two
  enforceable drops, one rate-limit it cannot say), received until an interface is set, then
  enforced or refused. The mocks report 0.162.5.
- 0.162.6 to 0.162.8 (#168): no contract file changes; FlowSpec enforces more. 0.162.6 (#730
  stage 3a) enforces drop rules by packet length, DSCP, fragment and ranges with VPP's input
  classifier (IPv4, no VLAN tag; a rule needing more than 64 sessions is refused by name).
  0.162.7 (stage 3b) enforces one rate limit or one DSCP marking with a VPP policer, applies a
  changed classifier rule (#744), and protects the box's own addresses; redirect and flow label
  stay refused, and classifier, rate and marking rules are refused on a sub-interface, a tunnel
  or a loopback. 0.162.8 fixes `traffic-steering`'s classifier tables (#745) and says at the
  commit when `flowspec` already holds an interface's input classifier. Routing > FlowSpec says
  the dataplane drops, rate-limits or marks, and that a redirect is not enforced; the mock
  enforces the rate rule with a packet length from 0.162.7 (only the rate refused on 0.162.6)
  and keeps a redirect rule refused. The mocks report 0.162.8.
- 0.162.9 and 0.162.10 (#169): FlowSpec is validated, redirected and counted. 0.162.9 (#730,
  #748) enforces a rule only when RFC 8955 section 6 and RFC 9117 allow its peer to make it (the
  peer routes the destination, or the rule was made inside this network, and no more specific
  route comes from another AS), unless `flowspec peer <address> validation off`, which also
  accepts the peer; it fixes two accepted peers announcing the same rule, and makes IPv6 L3VPN
  work both ways over an IPv6 core (#749). 0.162.10 enforces `redirect VRF <rt>` in the one VRF
  with `rt redirect import <rt>` under `router bgp <AS> vrf <name>` (IPv4, never counted), and
  `FlowspecRule` gains `counted`, `packets`, `bytes` and `dropped` (at most 10 seconds old) for
  each enforced rule. Routing > FlowSpec shows what each rule matched and dropped, says "not
  counted" for a redirect, and names validation and the redirect in its description. The mock
  draws a fifth rule per peer, for a destination the peer does not route, refused until
  `validation off`; the redirect is refused by name until a VRF imports its route target; an
  enforced rule says `enforced on the dataplane` and carries fixed counters. The mocks report
  0.162.10.
- 0.162.11 and 0.162.12 (#171): no contract file changes. 0.162.11 changes nothing in the product
  (prismarouting's own check for a customer's values, and a rewrite of its history: the tags
  v0.155.19 to v0.162.10 were rewritten, the contract files fetched by tag kept their hashes).
  0.162.12 (#730, #751) brings back the classifier and policer rules after a dataplane restart,
  adds `flowspec peer <address> maximum-rules <n>`, one peer's share of the box's limit (the
  first enforced rules in bgpd's order stay, the rest are refused by name, `more than <n> rules
  from <peer>`), and `show log kind flowspec`, each rule enforced, refused or removed. The box
  log's kind filter offers FlowSpec, and the kinds the box has watched since (IPsec, DHCP, path
  quality, steering, PPPoE client); the FlowSpec page names the per-peer limit and the record.
  The mock takes the statement, refuses past the limit, and records two FlowSpec events. The
  mocks report 0.162.12.
- 0.162.13 (#172, prismarouting #752): the proto only. A subscriber's block of 512 ports is now
  512 of TCP and 512 of UDP (ICMP and PPTP take from neither), and `TopSubscriber` gains
  `ports_tcp` and `ports_udp`. `ports_used`, the pools' ports in use, the fill alarm and the SNMP
  objects are now the fuller protocol's count and not the sum, so a graph may drop after the
  upgrade while the traffic stays the same. The change is in the dataplane and takes effect
  when the dataplane restarts. The CGNAT top-ports card and the `show cgnat top` screen show TCP
  and UDP apart when the box reports them (both 0 before 0.162.13: the split is then hidden).
  The mock ranks by the fuller protocol, with the third subscriber fuller in UDP. The mocks
  report 0.162.13.
- 0.163.0 and 0.163.1 (#177, prismarouting #753 to #757): no contract file changes. A card DPDK
  has no driver for (an HP DL360 Gen9's onboard BCM5719, `tg3`), or one DPDK cannot start, now
  forwards through Linux's driver. It is slower: the processor copies every packet. Such a card
  is both in `Hardware.dataplane_holds` and in `nics`, with `dpdk_driver` false. Before 0.163.0 a
  card the dataplane held was never Linux's. `show hardware` warns `NOT LOADED BY DPDK` or `NOT IN
  THE DATAPLANE (VPP)` on a line that starts with `WARNING:`. A tunnel's `linux_name` carries one
  name, not the TAP beside it. 0.163.1 also stops an idle box with no card on DPDK spinning every
  worker at 100%. It also fixes two FlowSpec matches that dropped more than asked (`is-fragment`
  on the first fragment, and a port, TCP-flag or ICMP rule with no protocol). The Hardware card
  shows the box's warnings and marks such a card "without DPDK". From 0.163.0 the mock adds
  `eno1` on `tg3`, held by the dataplane, and its warning. The mocks report 0.163.1.
- 0.163.2 to 0.163.4 (#178, prismarouting #730, #731, #758 to #760): 0.163.3 adds layer-2
  segments over VXLAN (`segment <name>` with `vni`, `source`, `remote`, `interface` and
  `mac-limit`), read by `OperationalService.ListSegments` (`show segment`) and `ListSegmentMacs`
  (`show segment <name> mac`). `in_dataplane` is read from the dataplane, never assumed;
  `unreadable` means it did not answer, not "no segment"; a far end's packets count from when
  its tunnel was made. prisma-web serves them as `GET /api/routers/{id}/screens/segments` and
  `GET /api/routers/{id}/segments/{name}/macs` (404 when `found` is false), and Routing >
  Segments shows each segment, its ports and far ends, what is configured and not in the
  dataplane, and the MAC addresses heard with what each is behind. A box before 0.163.3 gets a
  note. From 0.163.3 the mock draws the segments from its `segment` blocks: a port is held when
  the interface exists, a far end when the segment has a source. 0.163.2 enforces IPv6 FlowSpec
  rules on length, DSCP, flow label, fragments and ranges, with a rate or a marking, and 0.163.4
  makes a FlowSpec rate exact with more than one worker (it let 9.07 Gb/s through a 1 Gb/s limit
  on two workers): neither changes the contract, and the FlowSpec page shows what they enforce.
  A box limiting a rate by FlowSpec with several workers should take 0.163.4. The mocks report
  0.163.4.
- On 0.151.5 (seen 2026-10-05 on 192.0.2.166, #92) GetSchema states the static route's
  `<next-hop>` as kind `address` with `source: next_hops`, though its help says "an address, an
  interface, blackhole, Null0 or reject" and the box's own configuration holds
  `203.0.113.128/28 next-hop blackhole description pool-cgnat-publico`: the contract's "every
  line of a running box's configuration matches a statement" does not hold for it. prisma-web
  reads an `address` completed from `next_hops` as a next hop (`next_hop`: one word, any of
  those), so the line matches and the form takes it; any other `address` stays an address. For
  the Prisma side to fix in its schema; prisma-web does not write to prismarouting. The same run
  showed that the schema states one VTY level as several modes with the same `path` ("router
  bgp" and "bgp neighbor" at `router bgp <asn>`; "address-family" and "address-family neighbor"
  below it): prisma-web had kept the last one only, so `bgp router-id` and `network` matched no
  statement. Modes with the same path are now one mode, each of the box's modes a group in it.
- The lab box was on 0.149.13 from 2026-10-02 (upgraded from 0.149.4 with a reboot). The read-only
  checks (`scripts/e2e.py --lab`) pass there, the history included: after the reboot it only holds
  samples since then, as `clients.md` says for 0.149.2.
