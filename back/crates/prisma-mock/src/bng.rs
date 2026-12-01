//! The BNG's PPPoE sessions as Prisma 0.155.7 answers them (#98): three sessions on lan0, one
//! still authenticating; RADIUS with a server in its dead-time; and a session trail in which
//! 100.64.0.10 was dave's before it was alice's.

use chrono::{DateTime, Duration, Utc};
use prisma_proto::v1::*;
use tonic::Status;

use crate::state::timestamp;

pub fn since_bng() -> Result<(), Status> {
    if crate::operational::release_at_least((0, 155, 7)) {
        Ok(())
    } else {
        Err(Status::unimplemented("unknown method for service prisma.v1.OperationalService"))
    }
}

struct Held {
    session: PppoeSession,
    started: Duration,
}

fn held() -> Vec<Held> {
    let s = |id: &str, user: &str, address: &str, n: u8, state: &str, up: i64, rx: u64, tx: u64, rate: (u32, u32), v6: (&str, &str)| Held {
        session: PppoeSession {
            session_id: id.into(),
            user: user.into(),
            address: address.into(),
            mac: format!("02:00:5e:10:00:{n:02x}"),
            interface: format!("ppp{n}"),
            state: state.into(),
            uptime_seconds: up as u64,
            rx_bytes: rx,
            tx_bytes: tx,
            rate_limit_down_kbit: rate.0,
            rate_limit_up_kbit: rate.1,
            ipv6_prefix: v6.0.into(),
            ipv6_delegated_prefix: v6.1.into(),
        },
        started: Duration::seconds(up),
    };
    vec![
        s("0a1b2c3d4e5f6071", "alice", "100.64.0.10", 1, "active", 3600, 1_250_000_000, 9_800_000_000, (300_000, 150_000), ("2001:db8:100::/64", "2001:db8:200::/56")),
        s("0a1b2c3d4e5f6072", "bob", "100.64.0.11", 2, "active", 1800, 85_000_000, 640_000_000, (100_000, 50_000), ("", "")),
        s("0a1b2c3d4e5f6073", "", "", 3, "starting", 0, 0, 0, (0, 0), ("", "")),
    ]
}

fn screen(sessions: &[PppoeSession]) -> String {
    let mut t = String::from("session id        user   address       mac                state     uptime   rate (down/up)\n");
    for s in sessions {
        t += &format!("{} {:<6} {:<13} {} {:<9} {:>6}s {}/{} kbit/s\n", s.session_id, s.user, s.address, s.mac, s.state, s.uptime_seconds, s.rate_limit_down_kbit, s.rate_limit_up_kbit);
    }
    t
}

pub fn sessions() -> PppoeSessions {
    let sessions: Vec<PppoeSession> = held().into_iter().map(|h| h.session).collect();
    PppoeSessions { running: true, text: screen(&sessions), sessions }
}

pub fn session(id: &str) -> Result<PppoeSessionDetail, Status> {
    if id.len() != 16 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(Status::invalid_argument(format!("% '{id}' is not a session id: 16 hexadecimal digits")));
    }
    let Some(h) = held().into_iter().find(|h| h.session.session_id == id) else {
        return Err(Status::not_found(format!("% no PPPoE session {id}")));
    };
    let s = h.session;
    let mut d = PppoeSessionDetail { text: screen(std::slice::from_ref(&s)), ..Default::default() };
    if s.state == "active" {
        d.sw_if_index = 40 + s.interface.trim_start_matches("ppp").parse::<u32>().unwrap_or(0);
        // The download shaped and the upload policed: the default since 0.155.15.
        d.shapers.push(PppoeShaper {
            direction: "down".into(),
            rate_kbit: s.rate_limit_down_kbit,
            queue_ms: 100,
            queued_packets: 12,
            queued_bytes: 17_400,
            queued_ms: 1,
            queued_bytes_max: 1_480_000,
            passed_packets: s.tx_bytes / 1400,
            delayed_packets: s.tx_bytes / 14_000,
            dropped_queue_packets: 210,
            dropped_codel_packets: 1_180,
            dropped_box_packets: 0,
            bytes: s.tx_bytes,
            delay_avg_us: 4_200,
            delay_max_us: 98_000,
        });
        d.policers.push(PppoePolicer { direction: "up".into(), conform_packets: s.rx_bytes / 900, dropped_packets: 37 });
    }
    d.session = Some(s);
    Ok(d)
}

pub fn summary() -> PppoeSummary {
    let all = held();
    let count = |st: &str| all.iter().filter(|h| h.session.state == st).count() as u32;
    let server = |address: &str, priority, state: &str| PppoeRadiusServerState { address: address.into(), role: "both".into(), priority, state: state.into() };
    PppoeSummary {
        configured: true,
        control_plane: "running".into(),
        sessions_active: count("active"),
        sessions_starting: count("starting"),
        sessions_finishing: count("finishing"),
        trail_known: true,
        trail_written: 42,
        trail_failed: 0,
        trail_seq: 1_042,
        refusals_known: true,
        refused_not_access: 3,
        refused_mac_held: 1,
        access_interfaces: vec!["lan0".into()],
        radius: true,
        local_users: 0,
        radius_mode: "failover".into(),
        radius_servers: vec![server("192.0.2.10", 1, "active"), server("192.0.2.11", 2, "failed")],
        accounting: true,
        dynamic_authorization_listen: "192.168.20.1".into(),
        dynamic_authorization_port: 3799,
        dynamic_authorization_clients: 1,
        address_pools: vec!["100.64.0.0/22".into()],
        gateway: "100.64.0.1".into(),
        session_limit: 16_000,
        rate_limit_default_down_kbit: 50_000,
        rate_limit_default_up_kbit: 25_000,
        ipv6: true,
        ipv6_prefix_pools: vec!["2001:db8:100::/40".into()],
        ipv6_delegated_pools: vec![PppoeDelegatedPool { prefix: "2001:db8:200::/40".into(), length: 56 }],
        rate_limit_download: "shaper".into(),
        rate_limit_upload: "policer".into(),
        text: "PPPoE: running, 2 active, 1 starting, 0 finishing (limit 16000)\n  RADIUS failover: 192.0.2.10 active, 192.0.2.11 failed\n  session trail: 42 written, 0 failed, seq 1042\n".into(),
    }
}

/// `show log`'s time syntax, as far as the mock reads it: "30m", "2d", or an RFC 3339 time.
fn instant(t: &str, now: DateTime<Utc>) -> Result<DateTime<Utc>, Status> {
    let bad = || Status::invalid_argument(format!("% '{t}' is not a time: 30m, 2d, or an ISO date or time"));
    if let Some((n, unit)) = t.find(|c: char| !c.is_ascii_digit()).map(|i| t.split_at(i)) {
        if let Ok(n) = n.parse::<i64>() {
            let d = match unit {
                "s" => Duration::seconds(n),
                "m" => Duration::minutes(n),
                "h" => Duration::hours(n),
                "d" => Duration::days(n),
                _ => return Err(bad()),
            };
            return Ok(now - d);
        }
    }
    DateTime::parse_from_rfc3339(t).map(|d| d.with_timezone(&Utc)).map_err(|_| bad())
}

/// An IPv6 address held by a prefix ("2001:db8:100::/64"), by its leading bits.
fn in_prefix(address: &std::net::Ipv6Addr, prefix: &str) -> bool {
    let Some((net, len)) = prefix.split_once('/') else { return false };
    let (Ok(net), Ok(len)) = (net.parse::<std::net::Ipv6Addr>(), len.parse::<u32>()) else { return false };
    let mask = if len == 0 { 0 } else { u128::MAX << (128 - len) };
    u128::from(*address) & mask == u128::from(net) & mask
}

pub fn history(q: &ListPppoeHistoryRequest) -> Result<PppoeHistory, Status> {
    let now = Utc::now();
    let mut trail: Vec<(PppoeHistorySession, DateTime<Utc>, Option<DateTime<Utc>>, Option<DateTime<Utc>>)> = vec![];
    let dave_start = now - Duration::days(3);
    let dave_stop = now - Duration::days(2);
    trail.push((
        PppoeHistorySession {
            user: "dave".into(),
            address: "100.64.0.10".into(),
            session_id: "0a1b2c3d4e5f6060".into(),
            mac: "02:00:5e:10:00:09".into(),
            interface: "lan0".into(),
            held: false,
            cause: "User-Request".into(),
            ..Default::default()
        },
        dave_start,
        Some(dave_stop),
        None,
    ));
    for h in held().into_iter().filter(|h| !h.session.address.is_empty()) {
        let s = h.session;
        let start = now - h.started;
        let delegated = (!s.ipv6_delegated_prefix.is_empty()).then(|| start + Duration::seconds(5));
        trail.push((
            PppoeHistorySession {
                user: s.user,
                address: s.address,
                session_id: s.session_id,
                mac: s.mac,
                interface: "lan0".into(),
                held: true,
                ipv6_prefix: s.ipv6_prefix,
                ipv6_delegated_prefix: s.ipv6_delegated_prefix,
                ..Default::default()
            },
            start,
            None,
            delegated,
        ));
    }
    trail.sort_by_key(|t| t.1);
    if !q.at.is_empty() && !q.since.is_empty() {
        return Err(Status::invalid_argument("% at or since, not both"));
    }
    let at = (!q.at.is_empty()).then(|| instant(&q.at, now)).transpose()?;
    let since = (!q.since.is_empty()).then(|| instant(&q.since, now)).transpose()?;
    let v6 = q.address.parse::<std::net::Ipv6Addr>().ok();
    let matches = |(s, start, stop, delegated): &(PppoeHistorySession, DateTime<Utc>, Option<DateTime<Utc>>, Option<DateTime<Utc>>)| {
        let address = q.address.is_empty()
            || s.address == q.address
            || v6.is_some_and(|a| in_prefix(&a, &s.ipv6_prefix) || (in_prefix(&a, &s.ipv6_delegated_prefix) && delegated.is_some_and(|d| at.is_none_or(|t| t >= d))));
        (q.user.is_empty() || s.user == q.user)
            && (q.session_id.is_empty() || s.session_id == q.session_id)
            && address
            && at.is_none_or(|t| *start <= t && stop.is_none_or(|e| t < e))
            && since.is_none_or(|t| stop.is_none_or(|e| e >= t))
    };
    let mut found: Vec<_> = trail.into_iter().filter(matches).collect();
    let last = if q.last > 0 { q.last as usize } else if at.is_some() { usize::MAX } else { 50 };
    let more = found.len().saturating_sub(last) as u64;
    found.drain(..more as usize);
    let sessions: Vec<PppoeHistorySession> = found
        .into_iter()
        .map(|(mut s, start, stop, delegated)| {
            s.start = Some(timestamp(start));
            s.stop = stop.map(timestamp);
            s.delegated = delegated.map(timestamp);
            s
        })
        .collect();
    let mut text = String::from("user   address       session id        from                 to\n");
    for s in &sessions {
        text += &format!("{:<6} {:<13} {} {}\n", s.user, s.address, s.session_id, if s.held { "held" } else { s.cause.as_str() });
    }
    Ok(PppoeHistory { sessions, more, text })
}

pub fn verify() -> PppoeHistoryVerification {
    PppoeHistoryVerification {
        path: "/var/lib/prisma-routing/bng/pppoe-sessions.log".into(),
        verdict: pppoe_history_verification::Verdict::Intact as i32,
        files: 1,
        checked: 1_042,
        first_seq: 1,
        head_seq: 1_042,
        head_sha256: "5f2b0c1e9a7d4e83b6a1f0c2d9e8b7a6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0".into(),
        text: "session trail /var/lib/prisma-routing/bng/pppoe-sessions.log: intact, 1042 entries checked\n  head 1042 5f2b0c1e9a7d4e83b6a1f0c2d9e8b7a6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0\n".into(),
        ..Default::default()
    }
}

/// `clear pppoe session ...` (0.155.7): the command, or why there is nothing to clear.
pub fn clear(target: clear_request::Target, name: &str) -> Result<String, String> {
    use clear_request::Target;
    let up: Vec<PppoeSession> = held().into_iter().map(|h| h.session).collect();
    let (hit, command) = match target {
        Target::PppoeSession => (up.iter().any(|s| s.session_id == name), format!("clear pppoe session {name}")),
        Target::PppoeUser => (up.iter().any(|s| s.user == name), format!("clear pppoe session user {name}")),
        Target::PppoeAddress => (up.iter().any(|s| s.address == name), format!("clear pppoe session address {name}")),
        _ => (!up.is_empty(), "clear pppoe session all".to_string()),
    };
    if hit {
        Ok(command)
    } else {
        Err(format!("% no PPPoE session matches: {command}"))
    }
}
