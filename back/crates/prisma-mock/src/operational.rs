//! `OperationalService`: typed operational data and `Show` with output
//! in the VTY/FRR format.

use std::net::{IpAddr, Ipv4Addr};

use prisma_proto::v1::diagnostic::Severity;
use prisma_proto::v1::operational_service_server::OperationalService;
use prisma_proto::v1::*;
use prisma_proto::with_diagnostics;
use rand::Rng;
use tonic::{Request, Response, Status};

use crate::config::{self, diag};
use crate::state::{SharedRef, State};

pub struct OperationalSvc {
    pub shared: SharedRef,
    pub hostname: String,
}

type R<T> = Result<Response<T>, Status>;

const RELEASE: &str = "0.149.0-mock";

/// `MOCK_RELEASE` overrides the release the mock reports (#51: prisma-mock-2 is a 0.149.26
/// box whose account has no `operator`).
/// Management in a VRF of its own, configured and in effect (0.152.4, #82): the mock applies it
/// at the commit, so the two agree.
fn management_state(st: &crate::state::State) -> prisma_proto::v1::ManagementState {
    let (vrf, table) = st.running.management_vrf();
    let in_vrf = !vrf.is_empty();
    prisma_proto::v1::ManagementState {
        interfaces: if in_vrf { vec!["eno1".into()] } else { vec![] },
        known: true,
        listeners_answer_on_vrf: in_vrf,
        listeners_bind_vrf_address: in_vrf,
        ipv6_addresses_kept: true,
        ipv4_table: table,
        ipv6_table: table,
        in_effect: true,
        vrf,
        table,
    }
}

fn management_text(st: &crate::state::State) -> String {
    match st.running.management_vrf() {
        (v, _) if v.is_empty() => "management: the main table\n".into(),
        (v, t) => format!("management: vrf {v} (table {t})\n  interfaces: eno1\n"),
    }
}

/// Each remote syslog destination and the watcher's word on it (0.152.2, #79).
fn log_states(st: &crate::state::State) -> Vec<prisma_proto::v1::LoggingDestinationState> {
    let sent = st.box_log.len() as u64;
    st.running
        .log_destinations()
        .into_iter()
        .map(|d| {
            let tcp = d.protocol == "tcp";
            prisma_proto::v1::LoggingDestinationState {
                known: true,
                state: if tcp { "not reached".into() } else { "sending".into() },
                error: if tcp { format!("connection refused ({}:{})", d.address, d.port) } else { String::new() },
                sent: if tcp { 0 } else { sent },
                last_sent: if tcp { None } else { Some(crate::state::timestamp(chrono::Utc::now())) },
                destination: Some(d),
            }
        })
        .collect()
}

/// Whether the release the mock reports is `min` or newer.
pub fn release_at_least(min: (u32, u32, u32)) -> bool {
    let r = release();
    let mut it = r.split(['.', '-']).map(|n| n.parse::<u32>().ok());
    matches!((it.next().flatten(), it.next().flatten(), it.next().flatten()), (Some(a), Some(b), Some(c)) if (a, b, c) >= min)
}

fn release() -> String {
    std::env::var("MOCK_RELEASE").ok().filter(|v| !v.is_empty()).unwrap_or_else(|| RELEASE.into())
}

fn workers_floor(capacity: u64) -> u64 {
    // Guaranteed per worker (5 workers), like the floor in #210.
    capacity / 5 * 5 * 9 / 10
}

/// One pool of the running configuration; the simulated subscribers are on
/// the seed's pool, the others are empty (#41).
fn pool(st: &State, name: &str) -> Pool {
    let c = &st.running;
    let block_size = c.pool_block_size(name).max(1);
    let capacity = c.pool_outside_addresses(name) * u64::from(64_512 / block_size);
    let subscribers = if name == config::SEED_POOL { (st.subscribers as u64).min(capacity) } else { 0 };
    Pool {
        name: name.into(),
        mode: c.pool_line(name, "mode ", "bpa"),
        level: "cgnat".into(),
        policy: c.pool_line(name, "policy ", "interleaved"),
        block_size,
        // What the dataplane maps: typed, or what a list resolves to (0.151.12, #73).
        prefixes_inside: c.pool_side(name, "inside").0,
        prefixes_outside: c.pool_side(name, "outside").0,
        prefix_list_inside: c.pool_list(name, "inside"),
        prefix_list_outside: c.pool_list(name, "outside"),
        untranslated: c.pool_side(name, "inside").1,
        outside_excluded: c.pool_side(name, "outside").1,
        capacity,
        guaranteed: workers_floor(capacity),
        subscribers,
        ports_in_use: subscribers * 180,
        refusals: if name == config::SEED_POOL { st.refusals } else { 0 },
        sessions: subscribers * 35,
        ..Default::default()
    }
}

fn interfaces(st: &State, names: &[String]) -> Vec<Interface> {
    let mut out: Vec<Interface> = st
        .running
        .interfaces
        .iter()
        .filter(|i| names.is_empty() || names.contains(&i.name))
        .map(|i| {
            let sim = st.sim(&i.name);
            Interface {
                name: i.name.clone(),
                admin_up: !i.shutdown,
                link_up: i.name == "lo" || !i.shutdown,
                mtu: i.mtu,
                mac_address: sim.and_then(|s| s.mac.clone()).unwrap_or_default(),
                // A leased address is the interface's too (0.156.14, #631).
                addresses: crate::wan::leased(&st.running, i).into_iter().chain(i.v4.iter().cloned()).chain(i.v6.iter().cloned()).collect(),
                dhcp: crate::wan::lease(&st.running, i, st.uptime_seconds()),
                pppoe: crate::wan::session(&st.running, i, st.uptime_seconds()),
                linux_name: if i.name == "lo" { String::new() } else { format!("vpp-{}", i.name) },
                description: i.description.clone().unwrap_or_default(),
                counters: sim.map(|s| s.counters),
                speed_bps: speed_bps(&i.name),
                ..Default::default()
            }
        })
        .collect();
    // Each PPPoE session's own interface, its address a /32 (0.157.5, #643).
    for i in &st.running.interfaces {
        let Some(s) = crate::wan::session(&st.running, i, st.uptime_seconds()) else { continue };
        if !names.is_empty() && !names.contains(&s.session_interface) {
            continue;
        }
        let up = s.state == "up";
        out.push(Interface {
            name: s.session_interface.clone(),
            admin_up: true,
            link_up: up,
            mtu: 1492,
            addresses: if up { vec![format!("{}/32", s.address)] } else { vec![] },
            linux_name: s.session_interface.clone(),
            description: format!("PPPoE session of {}", i.name),
            ..Default::default()
        });
    }
    out
}

/// Physical ports at 10G; the VLAN sub-interface reports VPP's unknown
/// (u32::MAX kbps, 4294967295000 bps, as Prisma 0.149.2 passes it on); the
/// other virtual ones have no speed (0, as 0.149.3 reports it).
fn speed_bps(name: &str) -> u64 {
    match name {
        n if n.starts_with("wan") || n == "lan0" => 10_000_000_000,
        "lan0.20" => u64::from(u32::MAX) * 1000,
        _ => 0,
    }
}

/// Each worker's load, varying with the subscribers and a little noise;
/// the last worker runs near saturation (busy_ratio about 0.5, #25).
fn worker_load(st: &State) -> Vec<WorkerLoad> {
    let mut rng = rand::thread_rng();
    let level = (st.subscribers / 5_500.0).clamp(0.2, 1.5);
    (0..5u32)
        .map(|w| {
            let base = if w == 4 { 0.42 } else { 0.08 + f64::from(w) * 0.04 };
            let busy = (base * level.sqrt() + rng.gen_range(-0.02..0.02)).clamp(0.0, 0.52);
            WorkerLoad {
                worker: w,
                cpu: 3 + w,
                vectors_per_call: (1.0 + busy / 0.5 * 200.0 * rng.gen_range(0.95..1.05)).min(256.0),
                busy_ratio: (busy * 1000.0).round() / 1000.0,
                loops_per_second: (42_000.0 - busy * 60_000.0) * rng.gen_range(0.98..1.02),
                busy_window_ms: 5000,
                ..Default::default()
            }
        })
        .collect()
}

fn hms(secs: u64) -> String {
    let (d, h, m) = (secs / 86_400, secs % 86_400 / 3600, secs % 3600 / 60);
    if d > 0 { format!("{d}d{h:02}h{m:02}m") } else { format!("{h:02}:{m:02}:{:02}", secs % 60) }
}

/// The line-only mock stands for a box before 0.150.3 (and 0.150.6) too (#63, #64).
/// `show bgp neighbor <peer>` in FRR 10's layout (#118), from the session the mock simulates.
fn bgp_neighbor_text(n: &BgpNeighbor) -> String {
    let up = n.state == "Established";
    let v6 = n.peer.contains(':');
    let family = if v6 { "IPv6 Unicast" } else { "IPv4 Unicast" };
    let (local, port) = if v6 { ("2001:db8:0:1::1", 179) } else { ("203.0.113.10", 179) };
    let link = if n.remote_as == 65000 { "internal" } else { "external" };
    let state = if up { format!("{}, up for {}", n.state, hms(n.uptime_seconds)) } else { format!("{}, down for 00:05:00", n.state) };
    // At least the KEEPALIVE that answers the OPEN, then one a minute.
    let (opens, updates, keep) = if up { (1, 4_512, n.uptime_seconds / 60 + 1) } else { (0, 0, 0) };
    let mut t = format!("BGP neighbor is {}, remote AS {}, local AS 65000, {link} link\n", n.peer, n.remote_as);
    if !n.description.is_empty() {
        t += &format!(" Description: {}\n", n.description);
    }
    t += &format!("  BGP version 4, remote router ID {}, local router ID 203.0.113.10\n", if up { "198.51.100.1" } else { "0.0.0.0" });
    t += &format!("  BGP state = {state}\n  Last read 00:00:12, Last write 00:00:48\n");
    t += "  Hold time is 180 seconds, keepalive interval is 60 seconds\n  Configured hold time is 180 seconds, keepalive interval is 60 seconds\n";
    if up {
        t += &format!(
            "  Neighbor capabilities:\n    4 Byte AS: advertised and received\n    AddPath:\n      {family}: RX advertised\n    Route refresh: advertised and received\n    Address Family {family}: advertised and received\n    Graceful Restart Capability: advertised and received\n"
        );
        t += "  Graceful restart information:\n    Local GR Mode: Helper*\n    Remote GR Mode: Helper\n";
    }
    t += &format!(
        "  Message statistics:\n    Inq depth is 0\n    Outq depth is 0\n                         Sent       Rcvd\n    Opens:      {opens:>13} {opens:>10}\n    Notifications:  {:>9} {:>10}\n    Updates:    {:>13} {:>10}\n    Keepalives: {keep:>13} {keep:>10}\n    Total:      {:>13} {:>10}\n\n",
        0,
        if up { 0 } else { 1 },
        12,
        updates,
        opens + 12 + keep,
        opens + updates + keep
    );
    t += "  Prefix statistics:\n    Inbound filtered: 0\n    Withdrawn: 37\n\n";
    t += &format!(" For address family: {family}\n  Update group 1, subgroup 1\n  Packet Queue length 0\n  Route map for incoming advertisements is *TRANSIT-IN\n");
    t += &format!("  {} accepted, 12 sent prefixes, 0 received duplicates\n\n", n.prefixes_received);
    t += &format!("  Connections established {}; dropped {}\n", if up { 2 } else { 1 }, 1);
    t += "  Last reset 01:12:40,  Notification received (Cease/Administrative Reset)\n";
    if up {
        t += &format!("Local host: {local}, Local port: {port}\nForeign host: {}, Foreign port: 52114\nNexthop: {local}\n", n.peer);
        t += "BGP connection: shared network\nBGP Connect Retry Timer in Seconds: 120\nEstimated round trip time: 4 ms\n";
    } else {
        t += "BGP Connect Retry Timer in Seconds: 120\nNext connect timer due in 17 seconds\n";
    }
    t
}

fn before_0_150_3() -> Result<(), Status> {
    if crate::typed::disabled() {
        return Err(Status::unimplemented("MOCK_NO_TYPED: a box before 0.150.3"));
    }
    Ok(())
}

impl OperationalSvc {
    fn bgp(&self, st: &State) -> Vec<BgpNeighbor> {
        let branch = self.hostname.contains("branch");
        // The sessions a listen range accepted (0.156.13, #629): branches, up since they came.
        let dynamic = crate::wan::dynamic_sessions(&st.running).into_iter().map(|(peer, asn)| BgpNeighbor {
            vrf: "default".into(),
            peer,
            remote_as: if asn == 0 { 4_200_000_101 } else { asn },
            state: "Established".into(),
            uptime_seconds: st.uptime_seconds().min(420),
            prefixes_received: 3,
            dynamic: true,
            ..Default::default()
        });
        let configured: Vec<BgpNeighbor> = st
            .running
            .bgp_neighbors()
            .into_iter()
            // A peer-group is no session.
            .filter(|(peer, _)| peer.parse::<std::net::IpAddr>().is_ok())
            .map(|(peer, asn)| {
                let v6 = peer.contains(':');
                let down = v6 && branch;
                // `neighbor <peer> shutdown` holds the session down, as FRR shows it (#42).
                let admin_down = st.running.bgp_neighbor_shutdown(&peer);
                let up = !down && !admin_down;
                BgpNeighbor {
                    vrf: "default".into(),
                    remote_as: asn,
                    state: if admin_down { "Idle (Admin)".into() } else if down { "Active".into() } else { "Established".into() },
                    uptime_seconds: match (up, st.bgp_reset.get(&peer)) {
                        (false, _) => 0,
                        (true, Some(at)) => st.uptime_seconds().saturating_sub(*at),
                        (true, None) => st.uptime_seconds().saturating_sub(600),
                    },
                    prefixes_received: if !up { 0 } else if v6 { 201_388 } else { 1_002_117 },
                    description: st
                        .running
                        .bgp_neighbor_description(&peer)
                        .unwrap_or_else(|| if v6 { "IPv6 transit".into() } else { "IPv4 transit".into() }),
                    peer,
                    ..Default::default()
                }
            })
            .collect();
        configured.into_iter().chain(dynamic).collect()
    }

    fn show(&self, st: &State, command: &str) -> Result<String, Status> {
        let words: Vec<&str> = command.split_whitespace().collect();
        let refuse = |msg: String| {
            let d = diag(Severity::Error, msg.clone(), &[], command);
            with_diagnostics(Status::invalid_argument(msg.clone()), &Diagnostics { items: vec![d], output: msg, ..Default::default() })
        };
        let Some(first) = words.first() else { return Err(refuse("% Empty command".into())) };
        if matches!(*first, "configure" | "set" | "delete" | "commit" | "rollback" | "save" | "shell" | "start" | "edit") {
            return Err(refuse(format!("not an operational command: {command}")));
        }
        match words.as_slice() {
            ["show", "ip", "route"] => Ok(self.routes(st, false)),
            ["show", "ipv6", "route"] => Ok(self.routes(st, true)),
            ["show", "bgp", "summary"] => Ok(self.bgp_summary(st)),
            // FRR's per-neighbor detail, which the Prisma gives as text (#118).
            ["show", "bgp", "neighbor" | "neighbors", peer] => self
                .bgp(st)
                .into_iter()
                .find(|n| n.peer == *peer)
                .map(|n| bgp_neighbor_text(&n))
                .ok_or_else(|| refuse("% No such neighbor or address family".into())),
            ["show", "version"] => Ok(format!(
                "Prisma {} ({})\nplugin 0.149.0-mock+g1a2b3c (current)\nvpp 25.06\nfrr 10.3\nuptime {}\n",
                release(),
                self.hostname,
                hms(st.uptime_seconds())
            )),
            ["show", "interfaces"] => {
                let mut out = format!("{:<10} {:<6} {:<6} {:>6} {:>18} {:>18}\n", "Interface", "Admin", "Link", "MTU", "RX bytes", "TX bytes");
                for i in interfaces(st, &[]) {
                    let c = i.counters.unwrap_or_default();
                    out += &format!(
                        "{:<10} {:<6} {:<6} {:>6} {:>18} {:>18}\n",
                        i.name,
                        if i.admin_up { "up" } else { "down" },
                        if i.link_up { "up" } else { "down" },
                        i.mtu,
                        c.rx_bytes,
                        c.tx_bytes
                    );
                }
                Ok(out)
            }
            ["ping", target, ..] => {
                let addr: IpAddr = target.parse().map_err(|_| refuse(format!("% Invalid address: {target}")))?;
                let mut out = format!("PING {addr} ({addr}): 56 data bytes\n");
                let base = if addr.is_ipv4() { 3.1 } else { 3.4 };
                let mut rtts = Vec::new();
                for seq in 0..4 {
                    let rtt = base + f64::from(seq % 3) * 0.17;
                    rtts.push(rtt);
                    out += &format!("64 bytes from {addr}: icmp_seq={seq} ttl=58 time={rtt:.3} ms\n");
                }
                let avg = rtts.iter().sum::<f64>() / rtts.len() as f64;
                out += &format!(
                    "\n--- {addr} ping statistics ---\n4 packets transmitted, 4 packets received, 0.0% packet loss\nround-trip min/avg/max = {:.3}/{avg:.3}/{:.3} ms\n",
                    rtts.iter().cloned().fold(f64::MAX, f64::min),
                    rtts.iter().cloned().fold(0.0, f64::max)
                );
                Ok(out)
            }
            _ => Err(refuse(format!("% Unknown command: {command}"))),
        }
    }

    fn routes(&self, st: &State, v6: bool) -> String {
        let up = |n: &str| st.running.iface(n).is_some_and(|i| !i.shutdown);
        let age = hms(st.uptime_seconds());
        let mut out = String::from(
            "Codes: K - kernel route, C - connected, L - local, S - static,\n       O - OSPF, I - IS-IS, B - BGP,\n       > - selected route, * - FIB route\n\n",
        );
        if up("wan0") {
            let (dst, via) = if v6 { ("::/0", "fe80::1") } else { ("0.0.0.0/0", "203.0.113.9") };
            out += &format!("B>* {dst} [20/0] via {via}, wan0, weight 1, {age}\n");
        }
        for i in &st.running.interfaces {
            if i.shutdown || i.name == "lo" {
                continue;
            }
            for a in if v6 { &i.v6 } else { &i.v4 } {
                if let Some(net) = config::network(a) {
                    out += &format!("C>* {net} is directly connected, {}, {age}\n", i.name);
                }
                let host = a.split('/').next().unwrap_or_default();
                out += &format!("L>* {host}/{} is directly connected, {}, {age}\n", if v6 { 128 } else { 32 }, i.name);
            }
        }
        if !v6 && up("wg0") {
            out += &format!("S>* 172.16.0.0/16 [1/0] via 10.8.0.2, wg0, weight 1, {age}\n");
        }
        let learned = self.bgp(st).iter().filter(|n| n.peer.contains(':') == v6).map(|n| n.prefixes_received).sum::<u64>();
        if learned > 0 && up("wan0") {
            out += &format!("\n{learned} BGP routes not shown (use \"show {} route bgp\")\n", if v6 { "ipv6" } else { "ip" });
        }
        out
    }

    fn bgp_summary(&self, st: &State) -> String {
        let mut out = format!(
            "BGP router identifier 203.0.113.10, local AS number 65000 vrf-id 0\n\n{:<26} {:>2} {:>8} {:>10} {:<12} {:>10}\n",
            "Neighbor", "V", "AS", "Up/Down", "State", "PfxRcd"
        );
        for n in self.bgp(st) {
            let updown = if n.uptime_seconds == 0 { "never".to_string() } else { hms(n.uptime_seconds) };
            // `*`: a session a listen range accepted, as FRR marks it.
            let peer = if n.dynamic { format!("*{}", n.peer) } else { n.peer.clone() };
            out += &format!("{:<26} {:>2} {:>10} {:>10} {:<12} {:>10}\n", peer, 4, n.remote_as, updown, n.state, n.prefixes_received);
        }
        out
    }
}

#[tonic::async_trait]
impl OperationalService for OperationalSvc {
    async fn get_version(&self, _: Request<GetVersionRequest>) -> R<VersionInfo> {
        let _turno = self.shared.ops.lock().await;
        Ok(Response::new(VersionInfo {
            release: release(),
            plugin_build: "0.149.0-mock+g1a2b3c".into(),
            dataplane_current: true,
            vpp_version: "25.06".into(),
            frr_version: "10.3".into(),
            hostname: self.hostname.clone(),
            api_transport: "vpp_papi".into(),
            // `show license` from 0.161.19 (prismarouting #735).
            license: if release_at_least((0, 161, 19)) { "GPL-3.0-or-later".into() } else { String::new() },
            source_url: if release_at_least((0, 161, 19)) { "https://github.com/andrediashexa/prismarouting".into() } else { String::new() },
            donate_url: if release_at_least((0, 161, 19)) { "https://example.com/donate".into() } else { String::new() },
            ..Default::default()
        }))
    }

    async fn get_system(&self, _: Request<GetSystemRequest>) -> R<SystemInfo> {
        let _turno = self.shared.ops.lock().await;
        let st = self.shared.state.lock().unwrap();
        let mib = st.mem_used >> 20;
        let cpu_text = "\
CPU  Role           Thread      Vectors/call  Loops/s
0    control-plane  -           -             -
1    control-plane  -           -             -
2    main           vpp_main    1.02          41233
3    worker         vpp_wk_0    18.71         38211
4    worker         vpp_wk_1    17.93         38490
5    worker         vpp_wk_2    19.40         37902
6    worker         vpp_wk_3    18.05         38377
7    worker         vpp_wk_4    16.88         39011
"
        .to_string();
        let memory_text = format!(
            "\
              Total      Used      Free
System      32768 MiB {:>6} MiB {:>6} MiB
Hugepages   16384 MiB  16384 MiB      0 MiB  (16 x 1G)
VPP heap     4096 MiB {:>6} MiB {:>6} MiB
",
            mib,
            32_768 - mib,
            1_200 + mib % 700,
            4_096 - 1_200 - mib % 700
        );
        // Uptime breakdown of Prisma 0.148.7 (#20). MOCK_DATAPLANE_RESTARTED=1
        // makes the dataplane look like it restarted by itself 15 minutes ago.
        let now = chrono::Utc::now();
        let boot = now - chrono::Duration::seconds(st.uptime_seconds() as i64);
        let restarted = std::env::var("MOCK_DATAPLANE_RESTARTED").is_ok_and(|v| v == "1");
        // MOCK_NO_LOAD_NUMBERS=1 answers like a box before 0.149.2: memory and
        // worker load only as text.
        let legacy = std::env::var("MOCK_NO_LOAD_NUMBERS").is_ok_and(|v| v == "1");
        let dataplane = if restarted { now - chrono::Duration::minutes(15) } else { boot + chrono::Duration::seconds(40) };
        // Why each last started (0.151.14, #75): as recorded; "" before it, or a start not recorded.
        let (dataplane, dataplane_cause) = match &st.dataplane_start {
            Some((at, cause)) => (*at, cause.clone()),
            None => (dataplane, if restarted { "unexpected".to_string() } else { "boot".to_string() }),
        };
        let restarted = restarted || st.dataplane_start.is_some();
        let recorded = crate::box_log::recorded();
        let ts = |t: chrono::DateTime<chrono::Utc>| Some(prost_types::Timestamp { seconds: t.timestamp(), nanos: 0 });
        // Third-party SFP+ modules (0.151.2, #69): configured, and as the mock last "booted".
        let sfp_configured = st.running.unsupported_sfp_allowed();
        let sfp_booted = st.unsupported_sfp_booted;
        Ok(Response::new(SystemInfo {
            unsupported_sfp_configured: sfp_configured,
            unsupported_sfp_booted: sfp_booted,
            unsupported_sfp_booted_known: true,
            hardware_text: hardware_text(&st, sfp_configured, sfp_booted),
            boot_time: ts(boot),
            dataplane_started: ts(dataplane),
            control_plane_started: ts(boot + chrono::Duration::seconds(50)),
            vty_started: ts(boot + chrono::Duration::seconds(55)),
            last_boot_reason: "system reboot by admin".into(),
            release_installed_at: ts(boot - chrono::Duration::hours(2)),
            dataplane_restarted: restarted,
            // Remote syslog of the box's record and how it goes (0.152.2, #79): UDP sends, TCP is
            // refused (the mock's collectors do not listen).
            logging: if crate::box_log::standing() { log_states(&st) } else { vec![] },
            logging_text: if crate::box_log::standing() { log_states(&st).iter().map(|s| format!("{} {} {}", s.destination.as_ref().map(|d| d.address.clone()).unwrap_or_default(), s.state, s.error)).collect::<Vec<_>>().join("\n") } else { String::new() },
            // Where the box's management lives (0.152.4, #82).
            management: crate::operational::release_at_least((0, 152, 4)).then(|| management_state(&st)),
            management_text: if crate::operational::release_at_least((0, 152, 4)) { management_text(&st) } else { String::new() },
            // Each CPU's place and load (0.152.9, #87); none before it.
            cpu_topology: crate::cpus::reported().then(crate::cpus::topology),
            cpu_usage: if crate::cpus::reported() { crate::cpus::usage(now) } else { vec![] },
            cpu_cores_text: if crate::cpus::reported() { crate::cpus::text() } else { String::new() },
            cpu_usage_at: crate::cpus::reported().then(|| prost_types::Timestamp { seconds: now.timestamp() / 60 * 60, nanos: 0 }),
            dataplane_start_cause: if recorded { dataplane_cause } else { String::new() },
            control_plane_start_cause: if recorded { "boot".into() } else { String::new() },
            // Memory and worker load in numbers (Prisma 0.149.2). busy_ratio is
            // VPP's share of node clocks: a saturated worker reads about 0.5.
            memory_total_bytes: if legacy { 0 } else { 32 << 30 },
            // MemTotal less MemAvailable: the reserved hugepages count as used.
            memory_used_bytes: if legacy { 0 } else { (16 << 30) + st.mem_used },
            memory_hugepages_bytes: if legacy { 0 } else { 16 << 30 },
            worker_load: if legacy { Vec::new() } else { worker_load(&st) },
            hostname: self.hostname.clone(),
            uptime_seconds: st.uptime_seconds(),
            control_plane_cpus: "0-1".into(),
            main_thread_cpu: "2".into(),
            worker_cpus: "3-7".into(),
            workers: 5,
            hugepages: 16,
            cpu_text,
            memory_text,
            ..Default::default()
        }))
    }

    async fn list_interfaces(&self, req: Request<ListInterfacesRequest>) -> R<ListInterfacesResponse> {
        let _turno = self.shared.ops.lock().await;
        let names = req.into_inner().names;
        let st = self.shared.state.lock().unwrap();
        Ok(Response::new(ListInterfacesResponse { interfaces: interfaces(&st, &names), ..Default::default() }))
    }

    async fn list_pools(&self, _: Request<ListPoolsRequest>) -> R<ListPoolsResponse> {
        let _turno = self.shared.ops.lock().await;
        let st = self.shared.state.lock().unwrap();
        let mut pools: Vec<Pool> = st.running.pool_names().iter().map(|n| pool(&st, n)).collect();
        // NAT64 pools (`nat > nat64`, 0.151.0, #68), their `level` saying so.
        for n in st.running.nat64_pool_names() {
            let p = crate::typed::nat64_pool(&st.running, &n);
            pools.push(Pool {
                name: n,
                mode: if p.mode.is_empty() { "bpa".into() } else { p.mode },
                policy: if p.policy.is_empty() { "interleaved".into() } else { p.policy },
                block_size: p.block_size.max(512),
                prefixes_inside: p.prefix_inside,
                prefixes_outside: p.prefix_outside,
                level: "nat64".into(),
                ..Default::default()
            });
        }
        Ok(Response::new(ListPoolsResponse { pools, ..Default::default() }))
    }

    // The rest of `show cgnat`, typed (0.150.3, #63); a box before it (the line-only mock) has none.
    async fn lookup_translation(&self, req: Request<LookupTranslationRequest>) -> R<Translation> {
        before_0_150_3()?;
        let st = self.shared.state.lock().unwrap();
        crate::cgnat_screens::translation(&st, req.get_ref()).map(Response::new)
    }
    // Traffic by named prefix set and the capture of one subscriber (Prisma 0.161.0, #140).
    async fn set_prefix_sets(&self, req: Request<SetPrefixSetsRequest>) -> R<SetPrefixSetsResponse> {
        crate::capture::enabled()?;
        crate::capture::admin(&crate::session::account_of(&req))?;
        Ok(Response::new(crate::capture::set_sets(req.into_inner())?))
    }
    async fn list_prefix_set_counters(&self, _: Request<ListPrefixSetCountersRequest>) -> R<ListPrefixSetCountersResponse> {
        crate::capture::enabled()?;
        Ok(Response::new(crate::capture::counters()))
    }
    async fn start_capture(&self, req: Request<StartCaptureRequest>) -> R<CaptureInfo> {
        crate::capture::enabled()?;
        let who = crate::session::account_of(&req);
        crate::capture::admin(&who)?;
        let info = crate::capture::start(&who, req.into_inner())?;
        self.shared.state.lock().unwrap().record("info", "capture", "start", format!("capture {} of {} started", info.id, info.addresses.join(", ")), &who, "the API", None);
        Ok(Response::new(info))
    }
    async fn get_capture(&self, req: Request<CaptureRef>) -> R<CaptureInfo> {
        crate::capture::enabled()?;
        crate::capture::admin(&crate::session::account_of(&req))?;
        Ok(Response::new(crate::capture::get(req.get_ref().id)?))
    }
    async fn list_captures(&self, req: Request<ListCapturesRequest>) -> R<ListCapturesResponse> {
        crate::capture::enabled()?;
        crate::capture::admin(&crate::session::account_of(&req))?;
        Ok(Response::new(ListCapturesResponse { captures: crate::capture::list() }))
    }
    async fn stop_capture(&self, req: Request<CaptureRef>) -> R<CaptureInfo> {
        crate::capture::enabled()?;
        let who = crate::session::account_of(&req);
        crate::capture::admin(&who)?;
        Ok(Response::new(crate::capture::stop(&who, req.get_ref().id)?))
    }
    async fn delete_capture(&self, req: Request<CaptureRef>) -> R<DeleteCaptureResponse> {
        crate::capture::enabled()?;
        crate::capture::admin(&crate::session::account_of(&req))?;
        crate::capture::delete(req.get_ref().id)?;
        Ok(Response::new(DeleteCaptureResponse {}))
    }
    async fn stream_capture(&self, req: Request<StreamCaptureRequest>) -> Result<Response<tonic::codegen::BoxStream<CaptureChunk>>, Status> {
        crate::capture::enabled()?;
        crate::capture::admin(&crate::session::account_of(&req))?;
        let r = req.into_inner();
        let data = crate::capture::pcap(r.id)?;
        let size = if r.chunk_bytes == 0 { 64 * 1024 } else { r.chunk_bytes as usize };
        let (tx, rx) = tokio::sync::mpsc::channel(4);
        tokio::spawn(async move {
            let n = data.len().div_ceil(size).max(1);
            for (i, c) in data.chunks(size).enumerate() {
                let chunk = CaptureChunk { data: c.to_vec(), offset: (i * size) as u64, last: i + 1 == n };
                if tx.send(Ok(chunk)).await.is_err() {
                    return;
                }
            }
        });
        Ok(Response::new(Box::pin(tokio_stream::wrappers::ReceiverStream::new(rx))))
    }
    async fn analyze_capture(&self, req: Request<CaptureRef>) -> R<CaptureAnalysis> {
        crate::capture::enabled()?;
        crate::capture::admin(&crate::session::account_of(&req))?;
        Ok(Response::new(crate::capture::analyze(req.get_ref().id)?))
    }
    async fn list_top(&self, req: Request<ListTopRequest>) -> R<ListTopResponse> {
        before_0_150_3()?;
        Ok(Response::new(crate::cgnat_screens::top(req.get_ref().count)))
    }
    async fn get_drops(&self, _: Request<GetDropsRequest>) -> R<DropsReport> {
        before_0_150_3()?;
        Ok(Response::new(crate::cgnat_screens::drops()))
    }
    async fn get_schedule(&self, _: Request<GetScheduleRequest>) -> R<Schedule> {
        crate::schedule::since()?;
        Ok(Response::new(crate::schedule::get()))
    }
    async fn get_system_load(&self, req: Request<GetSystemLoadRequest>) -> R<SystemLoad> {
        if !crate::system_load::enabled() {
            return Err(Status::unimplemented("GetSystemLoad is not implemented"));
        }
        let seconds = crate::system_load::window(req.into_inner().seconds).map_err(Status::invalid_argument)?;
        // It takes the window to answer, in the account's operational process, as the box does.
        let _turno = self.shared.ops.lock().await;
        tokio::time::sleep(std::time::Duration::from_secs(u64::from(seconds))).await;
        Ok(Response::new(crate::system_load::measure(chrono::Utc::now(), seconds)))
    }
    // `show mpls ldp ...` and `show mpls table` (0.162.2, prismarouting #741, #164).
    async fn get_mpls(&self, _: Request<GetMplsRequest>) -> R<GetMplsResponse> {
        if !crate::mpls::mpls_enabled() {
            return Err(Status::unimplemented("GetMpls is not implemented"));
        }
        let st = self.shared.state.lock().unwrap();
        Ok(Response::new(crate::mpls::get_mpls(&st.running)))
    }
    // `show mpls traffic-eng tunnel` (0.162.1, prismarouting #740, #164).
    async fn list_rsvp_tunnels(&self, _: Request<ListRsvpTunnelsRequest>) -> R<ListRsvpTunnelsResponse> {
        if !crate::mpls::rsvp_enabled() {
            return Err(Status::unimplemented("ListRsvpTunnels is not implemented"));
        }
        let st = self.shared.state.lock().unwrap();
        Ok(Response::new(crate::mpls::list_rsvp(&st.running)))
    }
    // `show segment` (0.163.3, prismarouting #758, #178).
    async fn list_segments(&self, _: Request<ListSegmentsRequest>) -> R<ListSegmentsResponse> {
        if !crate::segments::enabled() {
            return Err(Status::unimplemented("ListSegments is not implemented"));
        }
        let st = self.shared.state.lock().unwrap();
        Ok(Response::new(crate::segments::list(&st.running)))
    }
    // `show segment <name> mac` (0.163.3, prismarouting #758, #178).
    async fn list_segment_macs(&self, req: Request<ListSegmentMacsRequest>) -> R<ListSegmentMacsResponse> {
        if !crate::segments::enabled() {
            return Err(Status::unimplemented("ListSegmentMacs is not implemented"));
        }
        let name = req.into_inner().name;
        let st = self.shared.state.lock().unwrap();
        Ok(Response::new(crate::segments::macs(&st.running, &name)))
    }
    // `show flowspec` (0.162.4 and 0.162.5, prismarouting #730, #165).
    async fn list_flowspec_rules(&self, _: Request<ListFlowspecRulesRequest>) -> R<ListFlowspecRulesResponse> {
        if !crate::flowspec::enabled() {
            return Err(Status::unimplemented("ListFlowspecRules is not implemented"));
        }
        let st = self.shared.state.lock().unwrap();
        Ok(Response::new(crate::flowspec::list(&st.running)))
    }
    async fn get_interface_drops(&self, _: Request<GetInterfaceDropsRequest>) -> R<InterfaceDropsReport> {
        if !crate::interface_drops::enabled() {
            return Err(Status::unimplemented("GetInterfaceDrops is not implemented"));
        }
        let _turno = self.shared.ops.lock().await;
        let st = self.shared.state.lock().unwrap();
        Ok(Response::new(crate::interface_drops::report(&st.sims)))
    }
    async fn get_cgnat_memory(&self, _: Request<GetCgnatMemoryRequest>) -> R<CgnatMemory> {
        before_0_150_3()?;
        Ok(Response::new(crate::cgnat_screens::memory(&self.shared.state.lock().unwrap())))
    }
    async fn list_blocks(&self, _: Request<ListBlocksRequest>) -> R<ListBlocksResponse> {
        before_0_150_3()?;
        Ok(Response::new(crate::cgnat_screens::blocks()))
    }
    async fn get_identity(&self, _: Request<GetIdentityRequest>) -> R<IdentityState> {
        before_0_150_3()?;
        Ok(Response::new(crate::cgnat_screens::identity()))
    }
    async fn verify_history(&self, _: Request<VerifyHistoryRequest>) -> R<HistoryVerification> {
        before_0_150_3()?;
        Ok(Response::new(crate::cgnat_screens::history()))
    }
    async fn list_algs(&self, _: Request<ListAlgsRequest>) -> R<ListAlgsResponse> {
        before_0_150_3()?;
        Ok(Response::new(crate::cgnat_screens::algs(&self.shared.state.lock().unwrap())))
    }
    async fn list_forwards(&self, req: Request<ListForwardsRequest>) -> R<ListForwardsResponse> {
        before_0_150_3()?;
        Ok(Response::new(crate::cgnat_screens::forwards(&req.get_ref().pool)))
    }
    // The BNG's PPPoE sessions (0.155.7, #98).
    async fn list_pppoe_sessions(&self, _: Request<ListPppoeSessionsRequest>) -> R<PppoeSessions> {
        crate::bng::since_bng()?;
        Ok(Response::new(crate::bng::sessions()))
    }
    async fn get_pppoe_session(&self, req: Request<GetPppoeSessionRequest>) -> R<PppoeSessionDetail> {
        crate::bng::since_bng()?;
        crate::bng::session(&req.get_ref().session_id).map(Response::new)
    }
    async fn get_pppoe_summary(&self, _: Request<GetPppoeSummaryRequest>) -> R<PppoeSummary> {
        crate::bng::since_bng()?;
        Ok(Response::new(crate::bng::summary()))
    }
    async fn list_pppoe_history(&self, req: Request<ListPppoeHistoryRequest>) -> R<PppoeHistory> {
        crate::bng::since_bng()?;
        crate::bng::history(req.get_ref()).map(Response::new)
    }
    async fn verify_pppoe_history(&self, _: Request<VerifyPppoeHistoryRequest>) -> R<PppoeHistoryVerification> {
        crate::bng::since_bng()?;
        Ok(Response::new(crate::bng::verify()))
    }
    async fn get_ha_status(&self, req: Request<GetHaStatusRequest>) -> R<HaStatus> {
        before_0_150_3()?;
        crate::cgnat_screens::ha_at(&req.get_ref().peer_path).map(Response::new)
    }

    // The rest of the screens and the probes (0.150.6, #64); the line-only mock has none.
    async fn list_ospf_interfaces(&self, _: Request<ListOspfInterfacesRequest>) -> R<OspfInterfaces> {
        before_0_150_3()?;
        Ok(Response::new(crate::screens::ospf_interfaces()))
    }
    async fn list_isis_interfaces(&self, _: Request<ListIsisInterfacesRequest>) -> R<IsisInterfaces> {
        before_0_150_3()?;
        Ok(Response::new(crate::screens::isis_interfaces()))
    }
    async fn get_hardware(&self, _: Request<GetHardwareRequest>) -> R<Hardware> {
        before_0_150_3()?;
        Ok(Response::new(crate::screens::hardware()))
    }
    async fn get_routing_logging(&self, _: Request<GetRoutingLoggingRequest>) -> R<RoutingLogging> {
        before_0_150_3()?;
        Ok(Response::new(crate::screens::routing_logging()))
    }
    async fn get_snmp_file(&self, req: Request<GetSnmpFileRequest>) -> R<SnmpFile> {
        before_0_150_3()?;
        crate::screens::snmp_file(req.get_ref().kind).map(Response::new)
    }
    async fn ping(&self, req: Request<ProbeRequest>) -> Result<Response<tonic::codegen::BoxStream<ProbeEvent>>, Status> {
        before_0_150_3()?;
        crate::screens::probe("ping", req.into_inner()).map(Response::new)
    }
    async fn traceroute(&self, req: Request<ProbeRequest>) -> Result<Response<tonic::codegen::BoxStream<ProbeEvent>>, Status> {
        before_0_150_3()?;
        crate::screens::probe("traceroute", req.into_inner()).map(Response::new)
    }
    async fn mtr(&self, req: Request<ProbeRequest>) -> Result<Response<tonic::codegen::BoxStream<ProbeEvent>>, Status> {
        before_0_150_3()?;
        crate::screens::probe("mtr", req.into_inner()).map(Response::new)
    }

    // What the boot left out (0.151.5, #70).
    // `monitor log` (0.152.2, #79): what `last` or `since` asks first, then each event as it is
    // written, with the same filters, until the call is cancelled.
    async fn watch_events(&self, req: Request<ListEventsRequest>) -> Result<Response<tonic::codegen::BoxStream<BoxEvent>>, Status> {
        if !crate::box_log::standing() {
            return Err(Status::unimplemented("WatchEvents is not in this release"));
        }
        let req = req.into_inner();
        let now = chrono::Utc::now();
        let (first, mut seen) = {
            let mut st = self.shared.state.lock().unwrap();
            st.seed_log();
            // The filters as `show log` takes them, refused the same way.
            crate::box_log::list(&st.box_log, &ListEventsRequest { last: u32::MAX, since: String::new(), ..req.clone() }, now)?;
            let first = if req.last == 0 && req.since.is_empty() { vec![] } else { crate::box_log::list(&st.box_log, &req, now)?.events };
            (first, st.box_log.len())
        };
        let shared = self.shared.clone();
        let (tx, rx) = tokio::sync::mpsc::channel(64);
        tokio::spawn(async move {
            for e in first {
                if tx.send(Ok(e)).await.is_err() {
                    return;
                }
            }
            let only = ListEventsRequest { last: u32::MAX, since: String::new(), ..req };
            loop {
                tokio::select! {
                    _ = tokio::time::sleep(std::time::Duration::from_millis(300)) => {}
                    _ = tx.closed() => return,
                }
                let new: Vec<BoxEvent> = {
                    let st = shared.state.lock().unwrap();
                    let fresh = st.box_log.get(seen..).unwrap_or_default().to_vec();
                    seen = st.box_log.len();
                    crate::box_log::list(&fresh, &only, chrono::Utc::now()).map(|r| r.events).unwrap_or_default()
                };
                for e in new {
                    if tx.send(Ok(e)).await.is_err() {
                        return;
                    }
                }
            }
        });
        Ok(Response::new(Box::pin(tokio_stream::wrappers::ReceiverStream::new(rx))))
    }

    // `show interface transceiver` (0.151.15, #76); a box before it has no such call.
    async fn list_transceivers(&self, req: Request<ListTransceiversRequest>) -> R<Transceivers> {
        if !crate::transceivers::answered() {
            return Err(Status::unimplemented("ListTransceivers is not in this release"));
        }
        let st = self.shared.state.lock().unwrap();
        if st.old_plugin {
            return Ok(Response::new(crate::transceivers::old_plugin()));
        }
        Ok(Response::new(crate::transceivers::list(&req.get_ref().names, st.wan0_rx_mw)))
    }

    // `show log` (0.151.14, #75); a box before it has no such call.
    async fn list_events(&self, req: Request<ListEventsRequest>) -> R<ListEventsResponse> {
        if !crate::box_log::recorded() {
            return Err(Status::unimplemented("ListEvents is not in this release"));
        }
        let mut st = self.shared.state.lock().unwrap();
        st.seed_log();
        crate::box_log::list(&st.box_log, req.get_ref(), chrono::Utc::now()).map(Response::new)
    }

    async fn get_pending_configuration(&self, _: Request<GetPendingConfigurationRequest>) -> R<PendingConfiguration> {
        before_0_150_3()?;
        Ok(Response::new(self.shared.state.lock().unwrap().boot_pending.clone().unwrap_or_default()))
    }

    // BFD (0.150.10, #66).
    async fn list_bfd_sessions(&self, req: Request<ListBfdSessionsRequest>) -> R<BfdSessions> {
        before_0_150_3()?;
        let peer = req.into_inner().peer;
        if !peer.is_empty() && peer.parse::<IpAddr>().is_err() {
            return Err(Status::invalid_argument(format!("% '{peer}' is not an address")));
        }
        let st = self.shared.state.lock().unwrap();
        let sessions: Vec<_> = crate::screens::bfd_sessions(&st).into_iter().filter(|s| peer.is_empty() || s.peer == peer).collect();
        let text = crate::screens::bfd_text(&sessions);
        Ok(Response::new(BfdSessions { answered: true, sessions, text }))
    }

    async fn watch_bfd(&self, req: Request<WatchBfdRequest>) -> Result<Response<tonic::codegen::BoxStream<BfdEvent>>, Status> {
        use prisma_proto::v1::bfd_event::Kind;
        before_0_150_3()?;
        let every = match req.into_inner().interval_seconds {
            0 => 2,
            n => n.clamp(1, 60),
        };
        let shared = self.shared.clone();
        let (tx, rx) = tokio::sync::mpsc::channel(32);
        tokio::spawn(async move {
            let now = || Some(crate::state::timestamp(chrono::Utc::now()));
            let mut last = crate::screens::bfd_sessions(&shared.state.lock().unwrap());
            for s in &last {
                if tx.send(Ok(BfdEvent { kind: Kind::Initial as i32, at: now(), session: Some(s.clone()), ..Default::default() })).await.is_err() {
                    return;
                }
            }
            loop {
                tokio::select! {
                    _ = tokio::time::sleep(std::time::Duration::from_secs(every.into())) => {}
                    _ = tx.closed() => return,
                }
                let cur = crate::screens::bfd_sessions(&shared.state.lock().unwrap());
                let mut out = vec![];
                for s in &cur {
                    match last.iter().find(|x| x.peer == s.peer) {
                        None => out.push(BfdEvent { kind: Kind::Appeared as i32, at: now(), session: Some(s.clone()), ..Default::default() }),
                        Some(x) if x.state != s.state => out.push(BfdEvent { kind: Kind::Changed as i32, at: now(), session: Some(s.clone()), previous_state: x.state }),
                        _ => {}
                    }
                }
                for x in last.iter().filter(|x| !cur.iter().any(|s| s.peer == x.peer)) {
                    out.push(BfdEvent { kind: Kind::Gone as i32, at: now(), session: Some(x.clone()), previous_state: x.state });
                }
                last = cur;
                for e in out {
                    if tx.send(Ok(e)).await.is_err() {
                        return;
                    }
                }
            }
        });
        Ok(Response::new(Box::pin(tokio_stream::wrappers::ReceiverStream::new(rx))))
    }

    async fn get_subscriber(&self, req: Request<GetSubscriberRequest>) -> R<Subscriber> {
        let _turno = self.shared.ops.lock().await;
        let address = req.into_inner().address;
        let inside = address
            .parse::<Ipv4Addr>()
            .ok()
            .filter(|a| u32::from(*a) & 0xffc0_0000 == u32::from(Ipv4Addr::new(100, 64, 0, 0)));
        let Some(addr) = inside else {
            return Err(Status::not_found(format!("no subscriber {address}")));
        };
        let st = self.shared.state.lock().unwrap();
        let p = pool(&st, config::SEED_POOL);
        let h = u32::from(addr);
        let block_size = p.block_size.max(1);
        let block = |n: u32| {
            let public = Ipv4Addr::new(203, 0, 113, 64 + ((h + n) % 32) as u8);
            let first = 1024 + ((h / 32 + n) % (64_512 / block_size)) * block_size;
            PortBlock { public_address: public.to_string(), first_port: first, last_port: first + block_size - 1, ..Default::default() }
        };
        let blocks: Vec<PortBlock> = if h % 3 == 0 { vec![block(0), block(1)] } else { vec![block(0)] };
        let sessions = u64::from(h % 120) + 4;
        let mut text = format!("Subscriber {address}\n  pool       RFC6598 ({})\n  sessions   {sessions}\n  blocks\n", p.mode);
        for b in &blocks {
            text += &format!("    {}:{}-{}\n", b.public_address, b.first_port, b.last_port);
        }
        Ok(Response::new(Subscriber { address, pool: p.name, blocks, sessions, text, ..Default::default() }))
    }

    async fn get_sessions_summary(&self, _: Request<GetSessionsSummaryRequest>) -> R<SessionsSummary> {
        let _turno = self.shared.ops.lock().await;
        let st = self.shared.state.lock().unwrap();
        let p = pool(&st, config::SEED_POOL);
        Ok(Response::new(SessionsSummary {
            sessions: p.sessions,
            sessions_fit: 4_000_000,
            subscribers: p.subscribers,
            ports_in_use: p.ports_in_use,
            ..Default::default()
        }))
    }

    /// The VTY's `clear` lines (0.149.25, #48), as the box answers them.
    async fn clear(&self, req: Request<ClearRequest>) -> R<ClearResponse> {
        use clear_request::{BgpMode, Target};
        if crate::typed::disabled() {
            return Err(Status::unimplemented("Clear (MOCK_NO_TYPED: a box before 0.149.25)"));
        }
        let req = req.into_inner();
        let name = req.name.as_str();
        if name.split_whitespace().count() > 1 {
            let d = Diagnostics { reason: diagnostics::Reason::Usage as i32, output: format!("'{name}' is not one word"), ..Default::default() };
            return Err(with_diagnostics(Status::invalid_argument(d.output.clone()), &d));
        }
        let _turno = self.shared.ops.lock().await;
        let mut st = self.shared.state.lock().unwrap();
        let precondition = |m: String| Err(Status::failed_precondition(m));
        let command = match req.target() {
            Target::InterfaceCounters => {
                if !name.is_empty() && st.sim(name).is_none() {
                    return precondition(format!("% Unknown interface {name}"));
                }
                for s in st.sims.iter_mut().filter(|s| name.is_empty() || s.name == name) {
                    s.counters = InterfaceCounters::default();
                }
                if name.is_empty() { "clear interface counters".to_string() } else { format!("clear interface counters {name}") }
            }
            Target::CgnatSubscriber => {
                if name.parse::<std::net::IpAddr>().is_err() {
                    let d = Diagnostics { reason: diagnostics::Reason::Usage as i32, output: format!("'{name}' is not an address"), ..Default::default() };
                    return Err(with_diagnostics(Status::invalid_argument(d.output.clone()), &d));
                }
                format!("clear cgnat subscriber {name}")
            }
            Target::Bgp => {
                let peers: Vec<String> = st.running.bgp_neighbors().into_iter().map(|(p, _)| p).filter(|p| name.is_empty() || name == "*" || p == name).collect();
                if peers.is_empty() {
                    return precondition(format!("% BGP: Unknown neighbor - \"{name}\""));
                }
                let mode = match req.bgp() {
                    BgpMode::BgpHard => "",
                    BgpMode::BgpSoft => " soft",
                    BgpMode::BgpSoftIn => " soft in",
                    BgpMode::BgpSoftOut => " soft out",
                };
                if mode.is_empty() {
                    let now = st.uptime_seconds();
                    for p in peers {
                        st.bgp_reset.insert(p, now);
                    }
                }
                format!("clear ip bgp {}{mode}", if name.is_empty() { "*" } else { name })
            }
            Target::OspfProcess => "clear ip ospf process".to_string(),
            Target::OspfNeighbor => if name.is_empty() { "clear ip ospf neighbor".to_string() } else { format!("clear ip ospf neighbor {name}") },
            Target::IsisAdjacency => if name.is_empty() { "clear isis neighbor".to_string() } else { format!("clear isis neighbor {name}") },
            // 0.155.7 (#98): the control plane ends them and each CPE redials, so the mock's stay.
            Target::PppoeSession | Target::PppoeUser | Target::PppoeAddress | Target::PppoeAll => {
                crate::bng::since_bng()?;
                let target = req.target();
                crate::bng::clear(target, name).map_err(|m| Status::failed_precondition(m))?
            }
            // 0.159.0 (#117): cancel what the box was told to do by itself.
            Target::ScheduleCommit | Target::ScheduleReboot | Target::ScheduleAll => {
                crate::schedule::since()?;
                let t = req.target();
                let output = crate::schedule::clear(t != Target::ScheduleReboot, t != Target::ScheduleCommit);
                let command = match t {
                    Target::ScheduleCommit => "clear schedule commit",
                    Target::ScheduleReboot => "clear schedule reboot",
                    _ => "clear schedule",
                };
                return Ok(Response::new(ClearResponse { output, command: command.into() }));
            }
            Target::ConfigurationPending => {
                let had = st.boot_pending.take().is_some();
                // The state's lock is held here: the health follows on its own task.
                let shared = self.shared.clone();
                tokio::spawn(async move { shared.set_pending(None).await });
                return Ok(Response::new(ClearResponse {
                    output: if had { "the statements the boot left out are given up".into() } else { "nothing is pending".into() },
                    command: "clear configuration pending".into(),
                }));
            }
            Target::Unspecified => {
                let d = Diagnostics { reason: diagnostics::Reason::Usage as i32, output: "a target is required".into(), ..Default::default() };
                return Err(with_diagnostics(Status::invalid_argument(d.output.clone()), &d));
            }
        };
        Ok(Response::new(ClearResponse { output: String::new(), command, ..Default::default() }))
    }

    async fn list_bgp_neighbors(&self, _: Request<ListBgpNeighborsRequest>) -> R<ListBgpNeighborsResponse> {
        let _turno = self.shared.ops.lock().await;
        let st = self.shared.state.lock().unwrap();
        Ok(Response::new(ListBgpNeighborsResponse { neighbors: self.bgp(&st), ..Default::default() }))
    }

    async fn list_ospf_neighbors(&self, _: Request<ListOspfNeighborsRequest>) -> R<ListOspfNeighborsResponse> {
        let _turno = self.shared.ops.lock().await;
        Ok(Response::new(ListOspfNeighborsResponse {
            neighbors: vec![
                OspfNeighbor {
                    protocol: "ospf".into(),
                    router_id: "192.168.10.2".into(),
                    address: "192.168.10.2".into(),
                    interface: "lan0".into(),
                    state: "Full/DR".into(),
                    ..Default::default()
                },
                OspfNeighbor {
                    protocol: "ospf6".into(),
                    router_id: "192.168.10.2".into(),
                    address: "fe80::5054:ff:fea1:10".into(),
                    interface: "lan0".into(),
                    state: "Full/DR".into(),
                    ..Default::default()
                },
            ],
            ..Default::default()
        }))
    }

    async fn list_isis_adjacencies(&self, _: Request<ListIsisAdjacenciesRequest>) -> R<ListIsisAdjacenciesResponse> {
        let _turno = self.shared.ops.lock().await;
        Ok(Response::new(ListIsisAdjacenciesResponse {
            adjacencies: vec![IsisAdjacency {
                system_id: "0000.0000.0002".into(),
                interface: "lan0".into(),
                state: "Up".into(),
                level: "L2".into(),
                ..Default::default()
            }],
            ..Default::default()
        }))
    }

    async fn list_vrrp(&self, _: Request<ListVrrpRequest>) -> R<ListVrrpResponse> {
        let _turno = self.shared.ops.lock().await;
        let vr = |family, addresses: &[&str]| VrrpRouter {
            interface: "lan0".into(),
            vr_id: 10,
            family,
            state: "master".into(),
            priority: 200,
            addresses: addresses.iter().map(|a| a.to_string()).collect(),
            ..Default::default()
        };
        // From 0.153.1 (#96) the IPv6 router leads with its link-local, as `vrrp 10 address` takes it.
        let v6: &[&str] = if release_at_least((0, 153, 1)) { &["fe80::10", "2001:db8:200:10::fe"] } else { &["2001:db8:200:10::fe"] };
        Ok(Response::new(ListVrrpResponse { routers: vec![vr(4, &["192.168.10.254"]), vr(6, v6)], ..Default::default() }))
    }

    async fn list_bundles(&self, _: Request<ListBundlesRequest>) -> R<ListBundlesResponse> {
        let _turno = self.shared.ops.lock().await;
        let members = vec!["TenGig0".to_string(), "TenGig1".to_string()];
        let mut bundles = vec![Bundle { name: "BondEthernet0".into(), mode: "lacp".into(), active_members: members.clone(), members, ..Default::default() }];
        // The bundles configured through `interface bond<n>` (#40); a member is active while it is up.
        let st = self.shared.state.lock().unwrap();
        for (b, members) in st.running.bundles() {
            let up = |m: &String| !b.shutdown && st.running.iface(m).is_some_and(|i| !i.shutdown);
            let active_members = members.iter().filter(|m| up(m)).cloned().collect();
            bundles.push(Bundle { name: b.name.clone(), mode: "lacp".into(), members, active_members, ..Default::default() });
        }
        Ok(Response::new(ListBundlesResponse { bundles, ..Default::default() }))
    }

    /// `show tunnel` (0.156.10, #101): the running configuration's complete tunnels.
    async fn list_steering_rules(&self, _: Request<ListSteeringRulesRequest>) -> R<ListSteeringRulesResponse> {
        let _turno = self.shared.ops.lock().await;
        if !crate::steering::enabled() {
            return Err(Status::unimplemented("ListSteeringRules is not implemented"));
        }
        let st = self.shared.state.lock().unwrap();
        let mut tunnels = crate::tunnels::list(&st.running, "", st.uptime_seconds());
        if crate::quality::enabled() {
            crate::quality::measure(&st.running, &mut tunnels, st.uptime_seconds());
        }
        Ok(Response::new(crate::steering::list(&st.running, &tunnels, st.uptime_seconds())))
    }

    async fn list_tunnels(&self, req: Request<ListTunnelsRequest>) -> R<ListTunnelsResponse> {
        let _turno = self.shared.ops.lock().await;
        if !crate::tunnels::typed() {
            return Err(Status::unimplemented("ListTunnels is not implemented"));
        }
        let st = self.shared.state.lock().unwrap();
        let name = req.into_inner().name;
        // The demoted paths are ranked among all of them, whichever one is asked for.
        let mut tunnels = crate::tunnels::list(&st.running, "", st.uptime_seconds());
        if crate::quality::enabled() {
            crate::quality::measure(&st.running, &mut tunnels, st.uptime_seconds());
        }
        tunnels.retain(|t| name.is_empty() || t.name == name);
        Ok(Response::new(ListTunnelsResponse { tunnels, ..Default::default() }))
    }

    /// `show ipsec pki` (0.156.12, #102): every account reads it; never a key.
    async fn list_ipsec_pki(&self, _: Request<ListIpsecPkiRequest>) -> R<ListIpsecPkiResponse> {
        let _turno = self.shared.ops.lock().await;
        if !crate::tunnels::ipsec() {
            return Err(Status::unimplemented("ListIpsecPki is not implemented"));
        }
        Ok(Response::new(ListIpsecPkiResponse { items: crate::tunnels::pki_list(), ..Default::default() }))
    }

    /// `ipsec pki import certificate|ca <name>`: an administrator's, like a commit.
    async fn import_ipsec_pki(&self, req: Request<ImportIpsecPkiRequest>) -> R<IpsecPkiResponse> {
        let _turno = self.shared.ops.lock().await;
        if !crate::tunnels::ipsec() {
            return Err(Status::unimplemented("ImportIpsecPki is not implemented"));
        }
        if !crate::session::identity(&crate::session::account_of(&req)).can_configure {
            return Err(Status::permission_denied("importing a certificate is an administrator's"));
        }
        let r = req.into_inner();
        let item = crate::tunnels::pki_import(&r.kind, &r.name, &r.pem).map_err(Status::invalid_argument)?;
        Ok(Response::new(IpsecPkiResponse { item: Some(item), ..Default::default() }))
    }

    /// `ipsec pki delete <name>`: refused while a running tunnel names it.
    async fn delete_ipsec_pki(&self, req: Request<DeleteIpsecPkiRequest>) -> R<IpsecPkiResponse> {
        let _turno = self.shared.ops.lock().await;
        if !crate::tunnels::ipsec() {
            return Err(Status::unimplemented("DeleteIpsecPki is not implemented"));
        }
        if !crate::session::identity(&crate::session::account_of(&req)).can_configure {
            return Err(Status::permission_denied("removing a certificate is an administrator's"));
        }
        let st = self.shared.state.lock().unwrap();
        match crate::tunnels::pki_delete(&st.running, &req.into_inner().name) {
            Ok(item) => Ok(Response::new(IpsecPkiResponse { item: Some(item), ..Default::default() })),
            Err((true, m)) => Err(Status::not_found(m)),
            Err((false, m)) => Err(Status::invalid_argument(m)),
        }
    }

    async fn list_policies(&self, _: Request<ListPoliciesRequest>) -> R<ListPoliciesResponse> {
        let _turno = self.shared.ops.lock().await;
        Ok(Response::new(ListPoliciesResponse { policies: crate::policy::policies(), ..Default::default() }))
    }

    async fn get_policy_counters(&self, req: Request<GetPolicyCountersRequest>) -> R<GetPolicyCountersResponse> {
        let _turno = self.shared.ops.lock().await;
        let uptime = self.shared.state.lock().unwrap().uptime_seconds();
        let uses = crate::policy::counters(&req.into_inner().policy, uptime)?;
        Ok(Response::new(GetPolicyCountersResponse { uses, ..Default::default() }))
    }

    async fn test_policy(&self, req: Request<TestPolicyRequest>) -> R<TestPolicyResponse> {
        let _turno = self.shared.ops.lock().await;
        Ok(Response::new(crate::policy::test(&req.into_inner())?))
    }

    async fn get_logging(&self, _: Request<GetLoggingRequest>) -> R<LoggingState> {
        let st = self.shared.state.lock().unwrap();
        Ok(Response::new(st.logs.state(chrono::Utc::now(), &st.running.log_collectors())))
    }

    async fn show(&self, req: Request<ShowRequest>) -> R<ShowResponse> {
        let _turno = self.shared.ops.lock().await;
        let command = req.into_inner().command;
        // Test hook of the mock only: what the box reports while the
        // dataplane's statistics segment does not answer (#29).
        if let Some(state) = command.trim().strip_prefix("mock log-export ") {
            let stalled = match state {
                "stall" => true,
                "deliver" => false,
                _ => return Err(Status::invalid_argument("mock log-export stall|deliver")),
            };
            if self.shared.state.lock().unwrap().running.log_collectors().syslog.is_none() {
                return Err(Status::failed_precondition("no syslog collector configured (MOCK_LOG_EXPORT, or logging syslog)"));
            }
            self.shared.set_log_stalled(stalled).await;
            return Ok(Response::new(ShowResponse { text: format!("log export {state}\n"), ..Default::default() }));
        }
        if let Some(state) = command.trim().strip_prefix("mock stats-segment ") {
            let up = match state {
                "up" => true,
                "down" => false,
                _ => return Err(Status::invalid_argument("mock stats-segment up|down")),
            };
            self.shared.set_health(up).await;
            return Ok(Response::new(ShowResponse { text: format!("stats segment {state}\n"), ..Default::default() }));
        }
        // Test hook (#84): the next commit takes this many seconds.
        if let Some(s) = command.trim().strip_prefix("mock commit-delay ") {
            let s: u64 = s.parse().map_err(|_| Status::invalid_argument("mock commit-delay <seconds>"))?;
            self.shared.state.lock().unwrap().commit_delay_secs = s;
            return Ok(Response::new(ShowResponse { text: format!("next commit takes {s} s\n"), ..Default::default() }));
        }
        // Test hook (#77): the dataplane runs the plugin from before the upgrade, or not.
        if let Some(on) = command.trim().strip_prefix("mock transceivers old-plugin ") {
            let on = match on {
                "on" => true,
                "off" => false,
                _ => return Err(Status::invalid_argument("mock transceivers old-plugin on|off")),
            };
            self.shared.state.lock().unwrap().old_plugin = on;
            return Ok(Response::new(ShowResponse { text: format!("old plugin {on}\n"), ..Default::default() }));
        }
        // Test hook (#76): wan0's RX power, in mW (0 is no light).
        if let Some(mw) = command.trim().strip_prefix("mock transceiver wan0 rx ") {
            let mw: f64 = mw.parse().map_err(|_| Status::invalid_argument("mock transceiver wan0 rx <mW>"))?;
            let mut st = self.shared.state.lock().unwrap();
            st.wan0_rx_mw = mw;
            // A module's RX power past a threshold is an event (0.152.0, #78).
            let rx = crate::transceivers::list(&["wan0".into()], mw).transceivers[0].lanes[0].rx_power_mw.clone().unwrap_or_default();
            let level = prisma_proto::v1::transceiver_level::Level::try_from(rx.level).unwrap_or_default().as_str_name().trim_start_matches("LEVEL_").to_lowercase().replace('_', "-");
            if level != "normal" {
                st.saw("warning", "dataplane", "transceiver", "wan0", &format!("rx power {level}"), format!("wan0's module: rx power {level} ({mw} mW)"));
            }
            drop(st);
            return Ok(Response::new(ShowResponse { text: format!("wan0 rx {mw} mW\n"), ..Default::default() }));
        }
        // Test hook (#75): the dataplane starts now for a cause (`none`: a start not recorded).
        if let Some(cause) = command.trim().strip_prefix("mock dataplane-start ") {
            let cause = match cause {
                "boot" | "operator" | "upgrade" | "unexpected" => cause,
                "none" => "",
                _ => return Err(Status::invalid_argument("mock dataplane-start boot|operator|upgrade|unexpected|none (boot: back to the boot's start)")),
            };
            let mut st = self.shared.state.lock().unwrap();
            match cause {
                // Back to the start the boot brought about: no restart.
                "boot" => st.dataplane_start = None,
                "" => st.dataplane_start = Some((chrono::Utc::now(), String::new())),
                _ => st.dataplane_started_now(cause, ""),
            }
            return Ok(Response::new(ShowResponse { text: format!("dataplane started ({cause})\n"), ..Default::default() }));
        }
        // Test hook (#70): the "boot" leaves a card's statements out, or not.
        if let Some(state) = command.trim().strip_prefix("mock pending ") {
            let pending = match state {
                "on" => Some(PendingConfiguration {
                    pending: true,
                    cards: vec!["wan9".into()],
                    left_out: vec!["interface wan9".into(), " ipv4 address 198.51.100.200/30".into(), " cgnat outside".into(), "exit".into()],
                    since: chrono::Utc::now().timestamp(),
                    path: "/etc/prisma/prisma.conf".into(),
                    held_for_a_commit: false,
                }),
                "off" => None,
                _ => return Err(Status::invalid_argument("mock pending on|off")),
            };
            self.shared.set_pending(pending).await;
            return Ok(Response::new(ShowResponse { text: format!("pending {state}\n"), ..Default::default() }));
        }
        // Test hook (#66): a BFD peer goes down or comes back.
        if let Some(rest) = command.trim().strip_prefix("mock bfd ") {
            let (state, peer) = rest.split_once(' ').unwrap_or((rest, ""));
            let mut st = self.shared.state.lock().unwrap();
            match state {
                "down" => st.bfd_down.insert(peer.to_string()),
                "up" => st.bfd_down.remove(peer),
                _ => return Err(Status::invalid_argument("mock bfd down|up <peer>")),
            };
            // What the box sees happen (0.152.0, #78).
            if state == "down" {
                st.saw("warning", "routing", "bfd", peer, "control detection time expired", format!("BFD session with {peer} down: control detection time expired"));
            } else {
                st.saw("notice", "routing", "bfd", peer, "", format!("BFD session with {peer} up"));
            }
            return Ok(Response::new(ShowResponse { text: format!("bfd peer {peer} {state}\n"), ..Default::default() }));
        }
        // Test hook: how the next dataplane restart answers: it drops the connection, as on a box
        // whose management address is on a dataplane interface (#51), or answers apply_failed
        // though it ran, as 0.149.32 can (#57).
        // The prefix sets refused or accepted from now on, to test what prisma-web does with a refusal (#145).
        if let Some(how) = command.trim().strip_prefix("mock prefix-sets ") {
            match how {
                "refuse" => crate::capture::refuse_sets(true),
                "accept" => crate::capture::refuse_sets(false),
                _ => return Err(Status::invalid_argument("mock prefix-sets refuse|accept")),
            }
            return Ok(Response::new(ShowResponse { text: format!("prefix sets: {how}\n"), ..Default::default() }));
        }
        if let Some(state) = command.trim().strip_prefix("mock restart-dataplane ") {
            let answer = match state {
                "drops" | "apply-failed" => Some(state.to_string()),
                "answers" => None,
                _ => return Err(Status::invalid_argument("mock restart-dataplane drops|apply-failed|answers")),
            };
            self.shared.state.lock().unwrap().restart_answer = answer;
            return Ok(Response::new(ShowResponse { text: format!("dataplane restart {state}\n"), ..Default::default() }));
        }
        let text = {
            let st = self.shared.state.lock().unwrap();
            self.show(&st, command.trim())?
        };
        // `ping <target> count N` takes as long as a real one (250 ms per packet,
        // up to 120), holding the account's process as on Prisma 0.148.5.
        let words: Vec<&str> = command.split_whitespace().collect();
        if let ["ping", _, "count", n, ..] = words.as_slice() {
            let n: u64 = n.parse().unwrap_or(4).min(120);
            tokio::time::sleep(std::time::Duration::from_millis(250 * n)).await;
        }
        Ok(Response::new(ShowResponse { text, ..Default::default() }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn speed_reports_known_zero_and_vpp_unknown() {
        assert_eq!(speed_bps("wan0"), 10_000_000_000);
        assert_eq!(speed_bps("lan0.20"), 4_294_967_295_000);
        assert_eq!(speed_bps("wg0"), 0);
    }

    #[test]
    fn worker_load_stays_in_the_dataplane_range() {
        let mut st = State::new("prisma-hq", 1.0);
        // The seeded day of history leaves subscribers wherever the curve was; pin the nominal load.
        st.subscribers = 5_500.0;
        let load = worker_load(&st);
        assert_eq!(load.len(), 5);
        for w in &load {
            // VPP's share of node clocks: a saturated worker reads about 0.5, never 1.
            assert!((0.0..=0.52).contains(&w.busy_ratio), "{w:?}");
            assert!(w.vectors_per_call <= 256.0 && w.loops_per_second > 1_000.0, "{w:?}");
        }
        assert!(load[4].busy_ratio > 0.35, "the last worker runs near saturation: {:?}", load[4]);
    }
}

/// `show system hardware` (0.151.2, #69; the cards and their rings since 0.161.12, #712).
fn hardware_text(st: &crate::state::State, sfp_configured: bool, sfp_booted: bool) -> String {
    let word = |on: bool| if on { "allow" } else { "refuse" };
    let mut t = format!("unsupported-sfp: {} (booted: {})\n", word(sfp_configured), word(sfp_booted));
    if release_at_least((0, 161, 12)) {
        let (driver, lo, hi, step) = crate::config::RING_CARD;
        let ring = |w: &str| st.running.ring(w).map_or("default (1024)".to_string(), |n| n.to_string());
        t.push_str(&format!(
            "\nCards the dataplane claims:\n  0000:03:00.0  8086:10fb  {driver}  rings {lo} to {hi} in steps of {step}\n    rx-ring: {}\n    tx-ring: {}\n",
            ring("rx-ring"),
            ring("tx-ring")
        ));
    }
    t
}
