//! The rest of `show cgnat` as typed screens (Prisma 0.150.3, #63), as the mock
//! answers them: plausible fields from its pools, with a screen in `text`.

use prisma_proto::v1::*;
use tonic::Status;

use crate::state::State;

pub fn translation(st: &State, req: &LookupTranslationRequest) -> Result<Translation, Status> {
    let a: std::net::Ipv4Addr = req.public_address.parse().map_err(|_| Status::invalid_argument(format!("% '{}' is not an address", req.public_address)))?;
    if req.port == 0 || req.port > 65535 {
        return Err(Status::invalid_argument(format!("% {} is not a port", req.port)));
    }
    // The seed pool's outside prefix is 203.0.113.64/27.
    let o = a.octets();
    if !(o[0] == 203 && o[1] == 0 && o[2] == 113 && (64..96).contains(&o[3])) {
        return Err(Status::not_found(format!("% {} is not an outside address of any pool", req.public_address)));
    }
    let pool = st.running.pool_names().first().cloned().unwrap_or_else(|| "RFC6598".into());
    let block = (req.port.saturating_sub(1024)) / 512;
    let subscriber = format!("100.64.{}.{}", block % 250, u32::from(o[3]) - 63);
    let text = format!(
        "Translation {}:{}\n  subscriber {subscriber}\n  pool       {pool}\n  block      {block}\n  source     bpa\n",
        req.public_address, req.port
    );
    Ok(Translation {
        public_address: req.public_address.clone(),
        port: req.port,
        subscriber,
        pool,
        block,
        source: translation::Source::Bpa as i32,
        nat64: false,
        now_only: true,
        text,
        ..Default::default()
    })
}

/// 0.162.13 (#752, prisma-web #172): a block's ports are TCP's and UDP's each, so `show cgnat top`
/// says them apart and `ports_used` is the fuller protocol's, not their sum.
pub fn per_protocol() -> bool {
    cfg!(test) || crate::operational::release_at_least((0, 162, 13))
}

pub fn top(count: u32) -> ListTopResponse {
    let n = if count == 0 { 10 } else { count.min(50) };
    let split = per_protocol();
    let mut subscribers: Vec<TopSubscriber> = (0..n)
        .map(|i| {
            let tcp = 1900 - i * 37;
            // UDP fills a block more slowly than TCP, except for the third subscriber (a game console, say).
            let udp = if i == 2 { tcp + 60 } else { tcp / 3 };
            let used = if split { tcp.max(udp) } else { tcp };
            TopSubscriber {
                subscriber: format!("100.64.0.{}", i + 1),
                pool: "RFC6598".into(),
                ports_used: used,
                ports_total: 2048,
                percent_full: used * 100 / 2048,
                blocks: 4,
                refusals: if i == 0 { 12 } else { 0 },
                ports_tcp: if split { tcp } else { 0 },
                ports_udp: if split { udp } else { 0 },
                ..Default::default()
            }
        })
        .collect();
    // The box ranks by the ports in use, the most first.
    subscribers.sort_by(|a, b| b.ports_used.cmp(&a.ports_used));
    let mut text = if split {
        String::from("Subscriber      Pool     Used/Total  Full   TCP   UDP  Blocks  Refusals\n")
    } else {
        String::from("Subscriber      Pool     Used/Total  Full  Blocks  Refusals\n")
    };
    for s in &subscribers {
        if split {
            text += &format!("{:<15} {:<8} {:>4}/{:<5}  {:>3}%  {:>4}  {:>4}  {:>6}  {:>8}\n", s.subscriber, s.pool, s.ports_used, s.ports_total, s.percent_full, s.ports_tcp, s.ports_udp, s.blocks, s.refusals);
        } else {
            text += &format!("{:<15} {:<8} {:>4}/{:<5}  {:>3}%  {:>6}  {:>8}\n", s.subscriber, s.pool, s.ports_used, s.ports_total, s.percent_full, s.blocks, s.refusals);
        }
    }
    ListTopResponse { holding_blocks: 4_812, subscribers, text, ..Default::default() }
}

pub fn drops() -> DropsReport {
    let c = |reason: &str, count: u64, dropped: bool| DropCounter { reason: reason.into(), count, dropped, ..Default::default() };
    let nodes = vec![
        DropNode { node: "cgnat-in2out".into(), counters: vec![c("no free port", 12, true), c("session limit", 3, true), c("translated", 98_112_004, false)], ..Default::default() },
        DropNode { node: "cgnat-out2in".into(), counters: vec![c("no session", 4_211, true), c("translated", 97_550_120, false)], ..Default::default() },
    ];
    let mut text = String::new();
    for n in &nodes {
        text += &format!("{}\n", n.node);
        for k in &n.counters {
            text += &format!("  {:>12}  {}{}\n", k.count, k.reason, if k.dropped { " (dropped)" } else { "" });
        }
    }
    DropsReport { nodes, text, ..Default::default() }
}

pub fn memory(st: &State) -> CgnatMemory {
    let sessions = st.subscribers as u64 * 12;
    CgnatMemory {
        heap_bytes: 4 << 30,
        heap_used_bytes: 1_300 << 20,
        sessions,
        sessions_known: true,
        sessions_fit: 4_000_000,
        refused_no_memory: 0,
        given_gb: 4,
        given: true,
        given_in_effect: true,
        text: format!("CGNAT heap 4096 MiB, 1300 MiB used\nsessions {sessions} of 4000000 that fit\nmemory 4 GB (in effect)\n"),
        ..Default::default()
    }
}

pub fn blocks() -> ListBlocksResponse {
    // Worker 3 is nearly out, with 64 of its blocks lent to worker 1 (#114): 84 of 2048 free.
    let counts = |in_use: u64, refusals: u64| BlockCounts { in_use, blocks: 2_048, allocations: 51_000, extensions: 900, releases: 49_800, refusals, pinned: 0, ..Default::default() };
    let workers: Vec<WorkerBlocks> = [(1, 1_200, 0, 0), (2, 1_300, 0, 0), (3, 1_900, 64, 2), (4, 1_250, 0, 0)]
        .into_iter()
        .map(|(t, in_use, lent, refusals)| WorkerBlocks { thread: t, counts: Some(counts(in_use, refusals)), lent, ..Default::default() })
        .collect();
    let mut total = BlockCounts::default();
    for c in workers.iter().filter_map(|w| w.counts) {
        total.in_use += c.in_use;
        total.blocks += c.blocks;
        total.allocations += c.allocations;
        total.extensions += c.extensions;
        total.releases += c.releases;
        total.refusals += c.refusals;
    }
    let pool = PoolBlocks { pool: "RFC6598".into(), holddown_seconds: 60, workers, total: Some(total), stride: 1, ..Default::default() };
    let mut text = String::from("Pool RFC6598 (holddown 60 s)\n  thread  in use  blocks  free  allocations  releases  refusals\n");
    for w in &pool.workers {
        let c = w.counts.unwrap_or_default();
        let free = c.blocks.saturating_sub(c.in_use).saturating_sub(u64::from(w.lent));
        text += &format!("  {:>6}  {:>6}  {:>6}  {:>4}  {:>11}  {:>8}  {:>8}\n", w.thread, c.in_use, c.blocks, free, c.allocations, c.releases, c.refusals);
    }
    ListBlocksResponse { pools: vec![pool], text, ..Default::default() }
}

pub fn identity() -> IdentityState {
    IdentityState { loaded: false, text: "identity: none loaded, RADIUS off\n".into(), ..Default::default() }
}

pub fn history() -> HistoryVerification {
    HistoryVerification {
        path: "/var/lib/prisma/history.log".into(),
        verdict: history_verification::Verdict::Intact as i32,
        checked: 128,
        head_seq: 128,
        head_sha256: "9f2c…".into(),
        text: "history /var/lib/prisma/history.log: intact, 128 entries checked\n".into(),
        ..Default::default()
    }
}

pub fn algs(st: &State) -> ListAlgsResponse {
    let names = ["ftp", "rtsp", "pptp", "esp", "sip"];
    let pools: Vec<PoolAlgs> = st
        .running
        .pool_names()
        .into_iter()
        .map(|p| PoolAlgs {
            algs: names
                .iter()
                .map(|a| AlgState { alg: (*a).into(), on: *a != "sip", description: format!("{} application gateway", a.to_uppercase()), ..Default::default() })
                .collect(),
            pool: p,
            ..Default::default()
        })
        .collect();
    let mut text = String::new();
    for p in &pools {
        text += &format!("{}: {}\n", p.pool, p.algs.iter().map(|a| format!("{} {}", a.alg, if a.on { "on" } else { "off" })).collect::<Vec<_>>().join(", "));
    }
    ListAlgsResponse { pools, text, ..Default::default() }
}

pub fn forwards(pool: &str) -> ListForwardsResponse {
    let all = vec![Forward {
        pool: "RFC6598".into(),
        protocol: "tcp".into(),
        public_address: "203.0.113.70".into(),
        public_port: 8443,
        private_address: "100.64.3.9".into(),
        private_port: 443,
        ..Default::default()
    }];
    let forwards: Vec<Forward> = all.into_iter().filter(|f| pool.is_empty() || f.pool == pool).collect();
    let text = forwards.iter().map(|f| format!("{} {} {}:{} -> {}:{}\n", f.pool, f.protocol, f.public_address, f.public_port, f.private_address, f.private_port)).collect();
    ListForwardsResponse { forwards, text, ..Default::default() }
}

/// `show cgnat ha peer <file>` (0.152.11, #95): a path that reads, one that is not a regular file,
/// and any other one that holds no peer configuration; the default copy is not configured.
pub const HA_PEER_COPY: &str = "/var/lib/prisma-routing/ha-peer.conf";

pub fn ha_at(peer_path: &str) -> Result<HaStatus, tonic::Status> {
    let mut h = ha();
    if peer_path.is_empty() || !crate::operational::release_at_least((0, 152, 11)) {
        return Ok(h);
    }
    if !peer_path.starts_with('/') || peer_path.len() > 4096 || peer_path.contains('\0') {
        return Err(tonic::Status::invalid_argument(format!("show cgnat ha peer: {peer_path} is not an absolute path")));
    }
    h.peer_path = peer_path.into();
    match peer_path {
        HA_PEER_COPY => {
            h.peer_read = true;
            h.peer_unread = String::new();
            h.peer_fingerprint = h.fingerprint.clone();
            h.peer_pools = h.pools.clone();
            h.agree = true;
            h.text = format!("HA: dataplane up, fingerprint a41c9e\n  vrrp lan0 vrid 10 master (200)\n  peer {peer_path}: fingerprint a41c9e, agree\n");
        }
        "/dev/zero" => h.peer_unread = "/dev/zero is not a regular file".into(),
        p => h.peer_unread = format!("there is no peer configuration at {p}"),
    }
    if !h.peer_read {
        h.text = format!("HA: dataplane up, fingerprint a41c9e\n  vrrp lan0 vrid 10 master (200)\n  peer {peer_path}: not read: {}\n", h.peer_unread);
    }
    Ok(h)
}

/// `vrrp 10` on lan0. From 0.153.1 (#96) its IPv6 addresses are a second router, one per family;
/// an older box leaves `family` 0.
fn ha_routers() -> Vec<HaRouter> {
    let v6 = crate::operational::release_at_least((0, 153, 1));
    let vr = |family, addresses: &[&str], virtual_mac: &str| HaRouter {
        interface: "lan0".into(),
        vr_id: 10,
        state: "master".into(),
        addresses: addresses.iter().map(|a| a.to_string()).collect(),
        virtual_mac: virtual_mac.into(),
        priority_configured: 200,
        priority_advertised: 200,
        family: if v6 { family } else { 0 },
    };
    let mut routers = vec![vr(4, &["192.168.10.254"], "00:00:5e:00:01:0a")];
    if v6 {
        routers.push(vr(6, &["fe80::10", "2001:db8:200:10::fe"], "00:00:5e:00:02:0a"));
    }
    routers
}

pub fn ha() -> HaStatus {
    HaStatus {
        dataplane: true,
        fingerprint: "a41c9e".into(),
        pools: vec!["RFC6598".into()],
        routers: ha_routers(),
        peer_read: false,
        peer_unread: "no peer copy configured".into(),
        agree: false,
        text: "HA: dataplane up, fingerprint a41c9e\n  vrrp lan0 vrid 10 master (200)\n  peer: no copy configured\n".into(),
        ..Default::default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn top_says_tcp_and_udp_apart_and_counts_the_fuller() {
        let r = top(10);
        assert_eq!(r.subscribers.len(), 10);
        for s in &r.subscribers {
            assert_eq!(s.ports_used, s.ports_tcp.max(s.ports_udp), "{s:?}");
        }
        // The third subscriber is fuller in UDP and climbs to second.
        assert_eq!(r.subscribers[1].subscriber, "100.64.0.3");
        assert!(r.subscribers[1].ports_udp > r.subscribers[1].ports_tcp);
        let used: Vec<u32> = r.subscribers.iter().map(|s| s.ports_used).collect();
        assert!(used.windows(2).all(|w| w[0] >= w[1]), "{used:?}");
        assert!(r.text.contains("TCP") && r.text.contains("UDP"));
    }
}
