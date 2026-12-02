//! Tunnels (Prisma 0.156.10, #626; WireGuard 0.156.11, #627; prisma-web #101): `interface tun<n>`
//! with its `tunnel` statements, read as fields (GetConfig area `tunnels`), written as lines
//! through Edit, listed as the dataplane has them (`ListTunnels`) and refused by the commit check
//! as the box words it.
//!
//! As on the box: a WireGuard private or preshared key is never read, only whether one is set;
//! `generate` makes one on the box and its public key is read. The rest of a tunnel - addresses,
//! vrf, mtu, tcp-mss, shutdown - is its interface's.

use std::net::IpAddr;

use prisma_proto::v1::*;
use rand::RngCore;

use crate::config::{Config, Iface};

/// `interface tun<n>` and the area `tunnels` exist from 0.156.10.
/// The mock's own tests run as an older release: they see tunnels anyway (none is seeded there).
pub fn typed() -> bool {
    cfg!(test) || crate::operational::release_at_least((0, 156, 10))
}

/// `tunnel mode wireguard` from 0.156.11.
pub fn wireguard() -> bool {
    cfg!(test) || crate::operational::release_at_least((0, 156, 11))
}

/// tun0 to tun1023.
pub fn is_tunnel(name: &str) -> bool {
    name.strip_prefix("tun")
        .filter(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()) && (n.len() == 1 || !n.starts_with('0')))
        .and_then(|n| n.parse::<u32>().ok())
        .is_some_and(|n| n <= 1023)
}

const WG_PORT: u32 = 51820;

/// Two tunnels a box on 0.156.10 starts with: a GRE one to a branch, and from 0.156.11 a
/// WireGuard one. Documentation addresses only.
pub fn seed(c: &mut Config) {
    if !typed() {
        return;
    }
    let gre = ["tunnel mode gre", "tunnel source 203.0.113.10", "tunnel destination 198.51.100.9", "description Branch office", "ipv4 address 172.16.255.1/30", "tcp-mss 1436"];
    edit(c, "tun0", &gre);
    if wireguard() {
        let key = key_of(b"seeded tun1 private key, the lab");
        let peer = public_of(&key_of(b"seeded tun1 peer key, the lab"));
        let wg = [
            "tunnel mode wireguard".to_string(),
            "tunnel source 203.0.113.10".into(),
            "tunnel destination 198.51.100.20".into(),
            format!("tunnel wireguard private-key {key}"),
            format!("tunnel wireguard peer-public-key {peer}"),
            "tunnel wireguard allowed-prefix 10.20.0.0/16".into(),
            "tunnel wireguard keepalive 25".into(),
            "description Remote site".into(),
            "ipv4 address 172.16.255.5/31".into(),
        ];
        edit(c, "tun1", &wg.iter().map(String::as_str).collect::<Vec<_>>());
    }
}

fn edit(c: &mut Config, name: &str, lines: &[&str]) {
    let path = vec![format!("interface {name}")];
    let lines: Vec<String> = lines.iter().map(|l| l.to_string()).collect();
    c.edit(&path, &lines).ok().expect("seed tunnel lines");
}

// --- Keys --------------------------------------------------------------------

fn base64(bytes: &[u8]) -> String {
    const A: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        for i in 0..4 {
            if i <= chunk.len() {
                out.push(A[(n >> (18 - 6 * i) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

/// A key as WireGuard writes one: 32 bytes, 44 characters of base64.
pub fn is_key(k: &str) -> bool {
    k.len() == 44 && k.ends_with('=') && k[..43].bytes().all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/')
}

fn key_of(seed: &[u8]) -> String {
    let mut b = [0u8; 32];
    for (i, x) in seed.iter().enumerate() {
        b[i % 32] = b[i % 32].wrapping_mul(31).wrapping_add(*x);
    }
    base64(&b)
}

/// The mock's stand-in for Curve25519: a public key that follows from the private one.
fn public_of(private: &str) -> String {
    key_of(&private.bytes().rev().chain(*b"public").collect::<Vec<_>>())
}

fn generated() -> String {
    let mut b = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut b);
    base64(&b)
}

// --- Editing -----------------------------------------------------------------

/// The statements with one value each: a new line replaces the old one.
const SINGLE: [&[&str]; 10] = [
    &["mode"],
    &["source"],
    &["destination"],
    &["underlay", "vrf"],
    &["wireguard", "listen-port"],
    &["wireguard", "private-key"],
    &["wireguard", "peer-public-key"],
    &["wireguard", "peer-port"],
    &["wireguard", "keepalive"],
    &["wireguard", "preshared-key"],
];

/// One `tunnel ...` line of `interface tun<n>`, kept in the interface's lines. Err is the VTY's
/// refusal.
pub fn edit_line(i: &mut Iface, line: &str) -> Result<(), String> {
    let (no, body) = match line.strip_prefix("no ") {
        Some(b) => (true, b.trim()),
        None => (false, line.trim()),
    };
    let w: Vec<&str> = body.split_whitespace().collect();
    let unknown = || format!("unknown command: {line}");
    if !is_tunnel(&i.name) || w.first() != Some(&"tunnel") {
        return Err(unknown());
    }
    let rest = &w[1..];
    let multi = rest.starts_with(&["wireguard", "allowed-prefix"]);
    let head: &[&str] = match SINGLE.iter().find(|h| rest.starts_with(h)) {
        Some(h) => h,
        None if multi => &["wireguard", "allowed-prefix"],
        None => return Err(unknown()),
    };
    if head[0] == "wireguard" && !wireguard() {
        return Err(unknown());
    }
    let value = &rest[head.len()..];
    let port = |v: &str| v.parse::<u32>().is_ok_and(|n| (1..=65535).contains(&n));
    if !(no && value.is_empty()) {
        let ok = match (head, value) {
            (["mode"], [m]) => matches!(*m, "gre" | "ipip") || (*m == "wireguard" && wireguard()),
            (["source"] | ["destination"], [a]) => a.parse::<IpAddr>().is_ok(),
            (["underlay", "vrf"], [v]) => v.parse::<u32>().is_ok(),
            (["wireguard", "listen-port" | "peer-port" | "keepalive"], [v]) => port(v),
            (["wireguard", "private-key" | "preshared-key"], [k]) => *k == "generate" || is_key(k),
            (["wireguard", "peer-public-key"], [k]) => is_key(k),
            (["wireguard", "allowed-prefix"], [p]) => crate::config::valid_cidr(p, p.contains(':')),
            _ => false,
        };
        if !ok {
            return Err(format!("invalid value: {line}"));
        }
    }
    let key = |l: &str| l.split_whitespace().skip(1).take(head.len()).eq(head.iter().copied());
    if no {
        let before = i.extra.len();
        // A key is removed whatever it is (`no tunnel wireguard private-key <key>`): the line is
        // read with it blanked.
        let any = value.is_empty() || head[0] == "wireguard" && head[1].ends_with("-key");
        i.extra.retain(|l| !(key(l) && (any || *l == body)));
        if i.extra.len() == before {
            return Err(format!("{body} is not configured on {}", i.name));
        }
        return Ok(());
    }
    let mut body = body.to_string();
    if value == ["generate"] {
        body = format!("tunnel {} {}", head.join(" "), generated());
    }
    if multi {
        if !i.extra.contains(&body) {
            i.extra.push(body);
        }
    } else if let Some(l) = i.extra.iter_mut().find(|l| key(l)) {
        *l = body;
    } else {
        i.extra.push(body);
    }
    Ok(())
}

// --- Reading -----------------------------------------------------------------

fn value<'a>(i: &'a Iface, head: &str) -> Option<&'a str> {
    i.extra.iter().find_map(|l| l.strip_prefix("tunnel ").and_then(|r| r.strip_prefix(head)).and_then(|r| r.strip_prefix(' ')))
}

fn num(v: Option<&str>) -> u32 {
    v.and_then(|v| v.parse().ok()).unwrap_or(0)
}

/// The area `tunnels`: each tunnel's own statements, its keys only as set or not.
pub fn config(i: &Iface) -> TunnelConfig {
    let mode = value(i, "mode").unwrap_or_default().to_string();
    let private = value(i, "wireguard private-key");
    TunnelConfig {
        name: i.name.clone(),
        encrypted: mode == "wireguard",
        mode,
        source: value(i, "source").unwrap_or_default().into(),
        destination: value(i, "destination").unwrap_or_default().into(),
        underlay_vrf: num(value(i, "underlay vrf")),
        listen_port: num(value(i, "wireguard listen-port")),
        peer_public_key: value(i, "wireguard peer-public-key").unwrap_or_default().into(),
        peer_port: num(value(i, "wireguard peer-port")),
        allowed_prefixes: i.extra.iter().filter_map(|l| l.strip_prefix("tunnel wireguard allowed-prefix ")).map(str::to_string).collect(),
        keepalive: num(value(i, "wireguard keepalive")),
        private_key_set: private.is_some(),
        preshared_key_set: value(i, "wireguard preshared-key").is_some(),
        public_key: private.map(public_of).unwrap_or_default(),
        ..Default::default()
    }
}

pub fn read(c: &Config) -> Vec<TunnelConfig> {
    c.interfaces.iter().filter(|i| is_tunnel(&i.name)).map(config).collect()
}

/// What a tunnel adds to every packet on the underlay.
fn overhead(mode: &str, v6: bool) -> u32 {
    match (mode, v6) {
        ("gre", false) => 24,
        ("gre", true) => 44,
        ("ipip", false) => 20,
        ("ipip", true) => 40,
        ("wireguard", false) => 60,
        _ => 80,
    }
}

/// `show tunnel`: the tunnels the dataplane has, the running configuration's complete ones.
pub fn list(c: &Config, name: &str, uptime: u64) -> Vec<Tunnel> {
    c.interfaces
        .iter()
        .filter(|i| is_tunnel(&i.name) && (name.is_empty() || i.name == name) && refusals_of(c, i).is_empty())
        .map(|i| {
            let t = config(i);
            let v6 = t.source.contains(':');
            let over = overhead(&t.mode, v6);
            let wg = t.mode == "wireguard";
            let reached = wg && !t.destination.is_empty() && !i.shutdown;
            let port = if t.peer_port == 0 { WG_PORT } else { t.peer_port };
            let endpoint = match (reached, v6) {
                (false, _) => String::new(),
                (true, false) => format!("{}:{port}", t.destination),
                (true, true) => format!("[{}]:{port}", t.destination),
            };
            let bytes = if reached { uptime * 1_700 } else { 0 };
            Tunnel {
                name: i.name.clone(),
                state: if i.shutdown { "down" } else { "up" }.into(),
                addresses: i.v4.iter().chain(&i.v6).cloned().collect(),
                mtu: if i.mtu == 1500 { 1500 - over } else { i.mtu },
                overhead_bytes: over,
                tcp_mss: num(i.extra.iter().find_map(|l| l.strip_prefix("tcp-mss "))),
                linux_name: i.name.clone(),
                cgnat_translates: !c.pool_names().is_empty(),
                public_key: if wg { t.public_key.clone() } else { String::new() },
                listen_port: match (wg, t.listen_port) {
                    (false, _) => 0,
                    (true, 0) => WG_PORT,
                    (true, p) => p,
                },
                peer_public_key: t.peer_public_key.clone(),
                peer_endpoint: endpoint,
                peer_state: match (wg, reached) {
                    (false, _) => "",
                    (true, true) => "established",
                    (true, false) => "handshaking",
                }
                .into(),
                handshake_age_seconds: if reached { 37 } else { -1 },
                last_received_seconds: if reached { 3 } else { -1 },
                rx_bytes: bytes,
                tx_bytes: bytes / 2,
                rx_packets: bytes / 600,
                tx_packets: bytes / 1_200,
                keepalive: t.keepalive,
                allowed_prefixes: t.allowed_prefixes.clone(),
                mode: t.mode,
                source: t.source,
                destination: t.destination,
                underlay_vrf: t.underlay_vrf,
                encrypted: t.encrypted,
                ..Default::default()
            }
        })
        .collect()
}

// --- The commit check --------------------------------------------------------

fn family(a: &str) -> Option<bool> {
    a.parse::<IpAddr>().ok().map(|a| a.is_ipv6())
}

/// What `commit check` refuses of one tunnel, as (line, message).
fn refusals_of(c: &Config, i: &Iface) -> Vec<(String, String)> {
    let t = config(i);
    let n = &i.name;
    let mut out = vec![];
    let mut say = |line: &str, m: String| out.push((line.to_string(), format!("error: interface {n}: {m}")));
    let wg = t.mode == "wireguard";
    if t.mode.is_empty() {
        say("tunnel mode", "a tunnel needs tunnel mode".into());
    }
    if t.source.is_empty() {
        say("tunnel source", "a tunnel needs tunnel source".into());
    }
    if t.destination.is_empty() && !wg {
        say("tunnel destination", "a tunnel needs tunnel destination".into());
    }
    if !t.source.is_empty() && !t.destination.is_empty() {
        if family(&t.source) != family(&t.destination) {
            say("tunnel destination", "tunnel source and destination are of two families".into());
        } else if t.source == t.destination {
            say("tunnel destination", "one address as both ends".into());
        }
    }
    if wg {
        if !t.private_key_set {
            say("tunnel mode wireguard", "a WireGuard tunnel needs tunnel wireguard private-key".into());
        }
        if t.peer_public_key.is_empty() {
            say("tunnel mode wireguard", "a WireGuard tunnel needs tunnel wireguard peer-public-key".into());
        }
        if t.underlay_vrf != 0 {
            say(&format!("tunnel underlay vrf {}", t.underlay_vrf), "WireGuard does not take tunnel underlay vrf".into());
        }
        for a in i.v4.iter().chain(&i.v6) {
            let len = a.split_once('/').map(|(_, l)| l).unwrap_or_default();
            let ok = if a.contains(':') { matches!(len, "126" | "127") } else { matches!(len, "30" | "31") };
            if !ok {
                say(&format!("ipv4 address {a}"), format!("a WireGuard tunnel's address is a /30, /31, /126 or /127, not {a}"));
            }
        }
    }
    // Another tunnel before this one with the same ends, or WireGuard's port or peer key.
    for o in c.interfaces.iter().take_while(|o| o.name != *n).filter(|o| is_tunnel(&o.name)) {
        let u = config(o);
        if u.mode == t.mode && !wg && !t.mode.is_empty() && (u.source.as_str(), u.destination.as_str(), u.underlay_vrf) == (t.source.as_str(), t.destination.as_str(), t.underlay_vrf) {
            say("tunnel destination", "a tunnel already made".into());
        }
        if wg && u.mode == "wireguard" {
            let port = |p: u32| if p == 0 { WG_PORT } else { p };
            if port(u.listen_port) == port(t.listen_port) {
                say("tunnel wireguard listen-port", format!("listen-port {} is {}'s", port(t.listen_port), o.name));
            }
            if !t.peer_public_key.is_empty() && u.peer_public_key == t.peer_public_key {
                say("tunnel wireguard peer-public-key", format!("the peer's key is {}'s", o.name));
            }
        }
    }
    out
}

/// Every tunnel's refusals, as `Config::list_refusals` gives them: (path, line, message).
pub fn refusals(c: &Config) -> Vec<(Vec<String>, String, String)> {
    c.interfaces
        .iter()
        .filter(|i| is_tunnel(&i.name))
        .flat_map(|i| refusals_of(c, i).into_iter().map(|(l, m)| (vec![format!("interface {}", i.name)], l, m)))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn a_tunnel_is_an_interface_with_its_own_statements() {
        assert!(is_tunnel("tun0") && is_tunnel("tun1023") && !is_tunnel("tun1024") && !is_tunnel("tun01") && !is_tunnel("tun"));
        let mut c = Config::seed("x");
        c.edit(&p(&["interface tun3"]), &p(&["tunnel mode gre", "tunnel source 203.0.113.10", "tunnel destination 198.51.100.3", "ipv4 address 172.16.0.1/30"])).ok().unwrap();
        let t = read(&c).into_iter().find(|t| t.name == "tun3").unwrap();
        assert_eq!((t.mode.as_str(), t.source.as_str(), t.destination.as_str(), t.encrypted), ("gre", "203.0.113.10", "198.51.100.3", false));
        let l = list(&c, "tun3", 100);
        assert_eq!((l[0].overhead_bytes, l[0].mtu, l[0].state.as_str()), (24, 1476, "up"));
        assert!(c.edit(&p(&["interface tun3"]), &p(&["tunnel mode vxlan"])).is_err());
        c.edit(&p(&["interface tun3"]), &p(&["no tunnel destination"])).ok().unwrap();
        assert!(list(&c, "tun3", 100).is_empty(), "the dataplane has only what a commit would take");
        assert!(refusals(&c).iter().any(|r| r.2 == "error: interface tun3: a tunnel needs tunnel destination"));
    }

    #[test]
    fn a_wireguard_key_is_generated_on_the_box_and_never_read() {
        let mut c = Config::seed("x");
        let peer = public_of(&key_of(b"peer"));
        c.edit(
            &p(&["interface tun4"]),
            &p(&["tunnel mode wireguard", "tunnel source 203.0.113.10", "tunnel wireguard private-key generate", &format!("tunnel wireguard peer-public-key {peer}"), "ipv4 address 172.16.0.9/31"]),
        )
        .ok()
        .unwrap();
        let t = read(&c).into_iter().find(|t| t.name == "tun4").unwrap();
        assert!(t.encrypted && t.private_key_set && !t.preshared_key_set && is_key(&t.public_key));
        assert!(!format!("{t:?}").contains("generate"));
        let text = c.render();
        let key = text.lines().find_map(|l| l.trim().strip_prefix("tunnel wireguard private-key ")).unwrap();
        assert!(is_key(key), "the text holds the key the box made");
        assert!(!format!("{t:?}").contains(key), "the typed read never does");
        let l = list(&c, "tun4", 100);
        assert_eq!((l[0].peer_state.as_str(), l[0].handshake_age_seconds, l[0].listen_port), ("handshaking", -1, 51820), "no endpoint: the peer is waited for");
        // As the back end sends it back: the masked line given its key again (#100).
        let key = key.to_string();
        c.edit(&p(&["interface tun4"]), &p(&[&format!("no tunnel wireguard private-key {key}")])).ok().unwrap();
        assert!(refusals(&c).iter().any(|r| r.2.ends_with("needs tunnel wireguard private-key")));
    }

    #[test]
    fn the_commit_check_refuses_what_a_tunnel_cannot_be() {
        let mut c = Config::seed("x");
        let peer = public_of(&key_of(b"peer"));
        let key = key_of(b"mine");
        c.edit(&p(&["interface tun5"]), &p(&["tunnel mode ipip", "tunnel source 203.0.113.10", "tunnel destination 2001:db8::1"])).ok().unwrap();
        c.edit(&p(&["interface tun6"]), &p(&["tunnel mode wireguard", "tunnel source 203.0.113.10", &format!("tunnel wireguard private-key {key}"), &format!("tunnel wireguard peer-public-key {peer}"), "tunnel underlay vrf 5", "ipv4 address 172.16.0.0/24"])).ok().unwrap();
        c.edit(&p(&["interface tun7"]), &p(&["tunnel mode wireguard", "tunnel source 203.0.113.10", &format!("tunnel wireguard private-key {key}"), &format!("tunnel wireguard peer-public-key {peer}")])).ok().unwrap();
        let said: Vec<String> = refusals(&c).into_iter().map(|r| r.2).collect();
        for m in [
            "error: interface tun5: tunnel source and destination are of two families",
            "error: interface tun6: WireGuard does not take tunnel underlay vrf",
            "error: interface tun6: a WireGuard tunnel's address is a /30, /31, /126 or /127, not 172.16.0.0/24",
            "error: interface tun7: listen-port 51820 is tun6's",
            "error: interface tun7: the peer's key is tun6's",
        ] {
            assert!(said.iter().any(|s| s == m), "{m} in {said:?}");
        }
    }
}
