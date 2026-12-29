//! The capture of one subscriber (Prisma 0.161.0, #706) and traffic by named prefix set (#701), as
//! the box answers them, with made-up packets and counters (#140). Documentation addresses only.
//!
//! A capture takes 40 packets a second of five flows of the subscriber's - a TLS connection, a
//! game's UDP both ways, a UDP port first reached from outside, one only reached from outside, and
//! DNS - kept to `snaplen` bytes; the analysis reads the same packets. One capture at a time, an
//! administrator's, kept 15 minutes after it ends; a dataplane restart loses captures and sets.

use std::collections::{BTreeMap, BTreeSet};
use std::net::Ipv4Addr;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use prisma_proto::v1::*;
use tonic::Status;

const RATE: f64 = 40.0;
const KEEP: Duration = Duration::from_secs(15 * 60);

struct Capture {
    info: CaptureInfo,
    since: Instant,
    /// When it stopped or ended.
    over: Option<Instant>,
}

struct Sets {
    sets: Vec<PrefixSet>,
    loaded_at: i64,
    since: Instant,
}

static CAPTURES: Mutex<Vec<Capture>> = Mutex::new(Vec::new());
static NEXT: Mutex<u32> = Mutex::new(1);
static SETS: Mutex<Option<Sets>> = Mutex::new(None);
static REFUSE_SETS: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// `mock prefix-sets refuse|accept` (#145).
pub fn refuse_sets(on: bool) {
    REFUSE_SETS.store(on, std::sync::atomic::Ordering::SeqCst);
}

pub fn enabled() -> Result<(), Status> {
    if crate::operational::release_at_least((0, 161, 0)) {
        Ok(())
    } else {
        Err(Status::unimplemented("not implemented on this release"))
    }
}

pub fn admin(account: &str) -> Result<(), Status> {
    if crate::session::identity(account).can_configure {
        Ok(())
    } else {
        Err(Status::permission_denied(format!("account {account} is not an administrator: a capture is an access to a customer")))
    }
}

/// A dataplane restart loses every capture, as on the box; the sets too before 0.161.4, which keeps
/// the last push and puts it back (#713, #146), with a new loaded_at and counters from zero.
pub fn dataplane_restarted() {
    CAPTURES.lock().unwrap().clear();
    let mut sets = SETS.lock().unwrap();
    if crate::operational::release_at_least((0, 161, 4)) {
        if let Some(s) = sets.as_mut() {
            s.loaded_at = now_unix();
            s.since = Instant::now();
        }
    } else {
        *sets = None;
    }
}

fn now_unix() -> i64 {
    chrono::Utc::now().timestamp()
}

/// Brings a capture's packets and state up to now.
fn tick(c: &mut Capture) {
    if c.info.state != "running" {
        return;
    }
    let elapsed = c.since.elapsed();
    let taken = ((elapsed.as_secs_f64() * RATE) as u32).min(c.info.max_packets);
    c.info.packets = taken;
    if taken >= c.info.max_packets {
        c.info.state = "ended".into();
        c.info.why = format!("its {} packets were taken", c.info.max_packets);
    } else if elapsed.as_secs() >= u64::from(c.info.seconds) {
        c.info.state = "ended".into();
        c.info.why = format!("its {} seconds ran out", c.info.seconds);
    }
    if c.info.state != "running" {
        c.info.ended = now_unix();
        c.over = Some(Instant::now());
    }
}

fn sweep(all: &mut Vec<Capture>) {
    for c in all.iter_mut() {
        tick(c);
    }
    all.retain(|c| c.over.is_none_or(|o| o.elapsed() < KEEP));
}

pub fn start(account: &str, r: StartCaptureRequest) -> Result<CaptureInfo, Status> {
    if r.addresses.is_empty() {
        return Err(Status::invalid_argument("capture: an inside address is needed"));
    }
    if r.addresses.len() > 16 {
        return Err(Status::invalid_argument("capture: at most 16 addresses"));
    }
    for a in &r.addresses {
        if a.contains('/') {
            return Err(Status::invalid_argument(format!("capture: {a} is a prefix; a capture is of hosts")));
        }
        if a.parse::<Ipv4Addr>().is_err() {
            return Err(Status::invalid_argument(format!("capture: {a} is not an IPv4 address (IPv6 is forwarded, not translated)")));
        }
    }
    if r.packets > 200_000 {
        return Err(Status::invalid_argument("capture: at most 200000 packets"));
    }
    if r.seconds > 120 {
        return Err(Status::invalid_argument("capture: at most 120 seconds"));
    }
    if ![0, 1, 6, 17].contains(&r.proto) {
        return Err(Status::invalid_argument("capture: proto is udp, tcp or icmp"));
    }
    let mut all = CAPTURES.lock().unwrap();
    sweep(&mut all);
    if let Some(c) = all.iter().find(|c| c.info.state == "running") {
        return Err(Status::failed_precondition(format!("capture {} is running, started by {}: one at a time", c.info.id, c.info.who)));
    }
    let mut next = NEXT.lock().unwrap();
    let info = CaptureInfo {
        id: *next,
        state: "running".into(),
        why: String::new(),
        who: account.into(),
        addresses: r.addresses,
        proto: r.proto,
        port: r.port,
        packets: 0,
        dropped: 0,
        snaplen: if r.snaplen == 0 { 96 } else { r.snaplen.clamp(64, 256) },
        max_packets: if r.packets == 0 { 20_000 } else { r.packets },
        seconds: if r.seconds == 0 { 30 } else { r.seconds },
        started: now_unix(),
        ended: 0,
    };
    *next += 1;
    all.push(Capture { info: info.clone(), since: Instant::now(), over: None });
    Ok(info)
}

fn find<T>(id: u32, f: impl FnOnce(&mut Capture) -> T) -> Result<T, Status> {
    let mut all = CAPTURES.lock().unwrap();
    sweep(&mut all);
    let c = all.iter_mut().find(|c| c.info.id == id).ok_or_else(|| Status::not_found(format!("no capture {id}: an ended capture is kept 15 minutes")))?;
    Ok(f(c))
}

pub fn get(id: u32) -> Result<CaptureInfo, Status> {
    find(id, |c| c.info.clone())
}

pub fn list() -> Vec<CaptureInfo> {
    let mut all = CAPTURES.lock().unwrap();
    sweep(&mut all);
    all.iter().map(|c| c.info.clone()).collect()
}

pub fn stop(account: &str, id: u32) -> Result<CaptureInfo, Status> {
    find(id, |c| {
        if c.info.state == "running" {
            c.info.state = "stopped".into();
            c.info.why = format!("stopped by {account}");
            c.info.ended = now_unix();
            c.over = Some(Instant::now());
        }
        c.info.clone()
    })
}

pub fn delete(id: u32) -> Result<(), Status> {
    let mut all = CAPTURES.lock().unwrap();
    let before = all.len();
    all.retain(|c| c.info.id != id);
    if all.len() == before {
        return Err(Status::not_found(format!("no capture {id}")));
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// The made-up packets.

struct Pkt {
    /// Seconds from the capture's start.
    t: f64,
    out: bool,
    proto: u8,
    sub_port: u16,
    remote: [u8; 4],
    remote_port: u16,
    /// TCP flags, or 0.
    flags: u8,
    payload: usize,
}

const FLOWS: [(u8, u16, [u8; 4], u16); 5] = [
    (6, 52344, [203, 0, 113, 80], 443),
    (17, 27005, [198, 51, 100, 20], 27015),
    (17, 3074, [198, 51, 100, 77], 3478),
    (17, 5060, [198, 51, 100, 88], 40000),
    (17, 51000, [192, 0, 2, 53], 53),
];

/// The n-th packet of the capture: the flows in turn, each with its own direction pattern.
fn packet(n: u32) -> Pkt {
    let t = f64::from(n) / RATE;
    let round = n / 5;
    let (proto, sub_port, remote, remote_port) = FLOWS[(n % 5) as usize];
    let (out, flags, payload) = match n % 5 {
        // TLS: SYN, SYN-ACK, ACK, then data both ways.
        0 => match round {
            0 => (true, 0x02, 0),
            1 => (false, 0x12, 0),
            2 => (true, 0x10, 0),
            r => (!r.is_multiple_of(2), 0x18, if !r.is_multiple_of(2) { 517 } else { 1400 }),
        },
        // The game: both ways, the subscriber first.
        1 => (round.is_multiple_of(2), 0, 48),
        // Reached from outside first, then answered.
        2 => (!round.is_multiple_of(2), 0, 64),
        // Only reached from outside.
        3 => (false, 0, 120),
        // DNS: a query, then its answer.
        _ => (round.is_multiple_of(2), 0, if round.is_multiple_of(2) { 33 } else { 49 }),
    };
    Pkt { t, out, proto, sub_port, remote, remote_port, flags, payload }
}

fn keeps(info: &CaptureInfo, p: &Pkt) -> bool {
    (info.proto == 0 || u32::from(p.proto) == info.proto) && (info.port == 0 || u32::from(p.sub_port) == info.port)
}

fn packets(info: &CaptureInfo) -> Vec<Pkt> {
    (0..info.packets.saturating_mul(5)).map(packet).filter(|p| keeps(info, p)).take(info.packets as usize).collect()
}

fn checksum(b: &[u8]) -> u16 {
    let mut s: u32 = b.chunks(2).map(|c| u32::from(u16::from_be_bytes([c[0], *c.get(1).unwrap_or(&0)]))).sum();
    while s > 0xffff {
        s = (s & 0xffff) + (s >> 16);
    }
    !(s as u16)
}

/// The packet as IP, its payload zeros, and its length on the wire.
fn bytes(sub: Ipv4Addr, p: &Pkt) -> Vec<u8> {
    let (src, dst) = if p.out { (sub.octets(), p.remote) } else { (p.remote, sub.octets()) };
    let (sport, dport) = if p.out { (p.sub_port, p.remote_port) } else { (p.remote_port, p.sub_port) };
    let mut l4 = Vec::new();
    l4.extend(sport.to_be_bytes());
    l4.extend(dport.to_be_bytes());
    if p.proto == 6 {
        l4.extend(1000u32.to_be_bytes());
        l4.extend(5000u32.to_be_bytes());
        l4.extend([0x50, p.flags, 0xfa, 0xf0, 0, 0, 0, 0]);
    } else {
        l4.extend(((8 + p.payload) as u16).to_be_bytes());
        l4.extend([0, 0]);
    }
    l4.extend(std::iter::repeat_n(0u8, p.payload));
    let total = (20 + l4.len()) as u16;
    let mut ip = vec![0x45, 0];
    ip.extend(total.to_be_bytes());
    ip.extend([0, 1, 0x40, 0, 64, p.proto, 0, 0]);
    ip.extend(src);
    ip.extend(dst);
    let c = checksum(&ip);
    ip[10..12].copy_from_slice(&c.to_be_bytes());
    ip.extend(l4);
    ip
}

/// The capture as a pcap: LINKTYPE_RAW, microseconds, each packet cut to snaplen.
pub fn pcap(id: u32) -> Result<Vec<u8>, Status> {
    let info = get(id)?;
    let started = find(id, |c| c.info.started)?;
    let sub: Ipv4Addr = info.addresses.first().and_then(|a| a.parse().ok()).unwrap_or(Ipv4Addr::new(100, 64, 0, 10));
    let mut out = Vec::new();
    out.extend(0xa1b2c3d4u32.to_le_bytes());
    out.extend(2u16.to_le_bytes());
    out.extend(4u16.to_le_bytes());
    out.extend([0u8; 8]);
    out.extend(info.snaplen.to_le_bytes());
    out.extend(101u32.to_le_bytes());
    for p in packets(&info) {
        let b = bytes(sub, &p);
        let cap = b.len().min(info.snaplen as usize);
        let us = (p.t * 1e6) as i64;
        out.extend(((started + us / 1_000_000) as u32).to_le_bytes());
        out.extend(((us % 1_000_000) as u32).to_le_bytes());
        out.extend((cap as u32).to_le_bytes());
        out.extend((b.len() as u32).to_le_bytes());
        out.extend(&b[..cap]);
    }
    Ok(out)
}

pub fn analyze(id: u32) -> Result<CaptureAnalysis, Status> {
    let info = get(id)?;
    #[derive(Default)]
    struct Acc {
        out: u64,
        inn: u64,
        bout: u64,
        bin: u64,
        remotes: BTreeSet<[u8; 4]>,
        rports: BTreeSet<u32>,
        first: Option<(bool, f64)>,
        first_out: Option<f64>,
        first_in: Option<f64>,
    }
    let sub: Ipv4Addr = info.addresses.first().and_then(|a| a.parse().ok()).unwrap_or(Ipv4Addr::new(100, 64, 0, 10));
    let mut by: BTreeMap<(u8, u16), Acc> = BTreeMap::new();
    for p in packets(&info) {
        let len = bytes(sub, &p).len() as u64;
        let a = by.entry((p.proto, p.sub_port)).or_default();
        if p.out {
            a.out += 1;
            a.bout += len;
            a.first_out.get_or_insert(p.t);
        } else {
            a.inn += 1;
            a.bin += len;
            a.first_in.get_or_insert(p.t);
        }
        a.remotes.insert(p.remote);
        a.rports.insert(u32::from(p.remote_port));
        a.first.get_or_insert((p.out, p.t));
    }
    let mut ports = Vec::new();
    let mut text = format!("capture {} of {}: {} packets\n  proto  port   out    in  remotes  first  reading\n", info.id, info.addresses.join(", "), info.packets);
    for ((proto, port), a) in by {
        let reading = match (a.out > 0, a.inn > 0, a.first.map(|f| f.0)) {
            (true, true, Some(true)) => "both-ways",
            (true, true, _) => "inbound-first",
            (false, true, _) => "receive-only",
            _ => "send-only",
        };
        let before = match (a.first_in, a.first_out) {
            (Some(i), Some(o)) if i < o => o - i,
            _ => 0.0,
        };
        let first = if a.first.is_some_and(|f| f.0) { "out" } else { "in" };
        text += &format!("  {:<5}  {:<5} {:>5} {:>5}  {:>7}  {:<5}  {reading}\n", match proto { 6 => "tcp", 17 => "udp", _ => "icmp" }, port, a.out, a.inn, a.remotes.len(), first);
        ports.push(CapturePort {
            proto: u32::from(proto),
            port: u32::from(port),
            packets_out: a.out,
            packets_in: a.inn,
            bytes_out: a.bout,
            bytes_in: a.bin,
            remotes: a.remotes.len() as u32,
            remote_ports: a.rports.into_iter().collect(),
            first: first.into(),
            inbound_before_outbound_s: before,
            reading: reading.into(),
        });
    }
    Ok(CaptureAnalysis { capture: Some(info), ports, text })
}

// ---------------------------------------------------------------------------------------------
// Traffic by named prefix set (#701).

fn prefix_ok(p: &str) -> bool {
    let Some((a, l)) = p.split_once('/') else { return false };
    let Ok(len) = l.parse::<u32>() else { return false };
    if let Ok(v4) = a.parse::<Ipv4Addr>() {
        return len <= 32 && (len == 32 || u32::from(v4) & (u32::MAX >> len) == 0);
    }
    if let Ok(v6) = a.parse::<std::net::Ipv6Addr>() {
        return len <= 128 && (len == 128 || u128::from(v6) & (u128::MAX >> len) == 0);
    }
    false
}

pub fn set_sets(r: SetPrefixSetsRequest) -> Result<SetPrefixSetsResponse, Status> {
    if REFUSE_SETS.load(std::sync::atomic::Ordering::SeqCst) && !r.sets.is_empty() {
        return Err(Status::unavailable("the dataplane refused the file"));
    }
    let mut seen = BTreeSet::new();
    for s in &r.sets {
        let ok = !s.name.is_empty() && s.name.len() <= 63 && s.name.chars().all(|c| c.is_ascii_alphanumeric() || ".-_".contains(c));
        if !ok || s.name == "other" {
            return Err(Status::invalid_argument(format!("set {:?}: a name is 1 to 63 letters, digits, '.', '-' or '_', and not \"other\"", s.name)));
        }
        if !seen.insert(s.name.clone()) {
            return Err(Status::invalid_argument(format!("set {}: named twice", s.name)));
        }
        if let Some(p) = s.prefixes.iter().find(|p| !prefix_ok(p)) {
            return Err(Status::invalid_argument(format!("set {}: {p} is not a prefix, or has bits beyond its length", s.name)));
        }
    }
    let prefixes = r.sets.iter().map(|s| s.prefixes.len() as u32).sum();
    let sets = r.sets.len() as u32;
    *SETS.lock().unwrap() = if r.sets.is_empty() { None } else { Some(Sets { sets: r.sets, loaded_at: now_unix(), since: Instant::now() }) };
    Ok(SetPrefixSetsResponse { sets, prefixes })
}

/// Bytes a second a set takes: its name's hash picks a weight, so a set reads the same each time.
/// At least 5 (prisma-web #173): with a weight of 1 or 2 a new content of a 14-content catalog
/// fell under the donut's 1% and into "smaller contents", one UI run in twenty.
fn weight(name: &str) -> u64 {
    let h = name.bytes().fold(5381u64, |h, b| h.wrapping_mul(33) ^ u64::from(b));
    5 + h % 36
}

pub fn counters() -> ListPrefixSetCountersResponse {
    let scope = "the interfaces the CGNAT runs on, before it rewrites an address".to_string();
    let guard = SETS.lock().unwrap();
    let Some(s) = guard.as_ref() else {
        return ListPrefixSetCountersResponse { loaded: false, scope, text: "traffic by set: no set is loaded\n".into(), ..Default::default() };
    };
    let secs = s.since.elapsed().as_secs_f64();
    let row = |name: &str, prefixes: u32, w: u64| {
        let bin = (secs * (w * 1_250_000) as f64) as u64;
        let bout = bin / 12;
        PrefixSetCounters { name: name.into(), prefixes, bytes_in: bin, bytes_out: bout, packets_in: bin / 1200, packets_out: bout / 200 }
    };
    let sets: Vec<PrefixSetCounters> = s.sets.iter().map(|x| row(&x.name, x.prefixes.len() as u32, weight(&x.name))).collect();
    let other = row("other", 0, 25);
    let total: u64 = sets.iter().map(|x| x.bytes_in).sum::<u64>() + other.bytes_in;
    let mut text = String::from("  set                 prefixes        down    share\n");
    for x in sets.iter().chain(std::iter::once(&other)) {
        text += &format!("  {:<18} {:>9} {:>11} {:>7.1}%\n", x.name, x.prefixes, x.bytes_in, x.bytes_in as f64 * 100.0 / total.max(1) as f64);
    }
    ListPrefixSetCountersResponse { sets, other: Some(other), loaded_at: s.loaded_at, scope, loaded: true, text }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_capture_reads_its_flows_and_the_ports() {
        let info = CaptureInfo { addresses: vec!["100.64.0.10".into()], packets: 200, snaplen: 96, max_packets: 200, ..Default::default() };
        let ps = packets(&info);
        assert_eq!(ps.len(), 200);
        assert!(ps.iter().any(|p| p.out) && ps.iter().any(|p| !p.out));
        let udp = CaptureInfo { proto: 17, port: 3074, ..info.clone() };
        assert!(packets(&udp).iter().all(|p| p.proto == 17 && p.sub_port == 3074));
        assert!(prefix_ok("192.0.2.0/24") && !prefix_ok("192.0.2.1/24") && prefix_ok("2001:db8::/32") && !prefix_ok("2001:db8::1/32"));
        assert_eq!(weight("google"), weight("google"));
        assert!((0..500).map(|i| weight(&format!("c-{i:032x}"))).all(|w| (5..=40).contains(&w)));
    }
}
