//! A branch's WAN (Prisma 0.156.14, #631; prisma-web #104): `ipv4 address dhcp` and `dhcp
//! default-route distance` on a dataplane interface, the lease the dataplane's client holds
//! (`Interface.dhcp`), and what `commit check` refuses of them. A PPPoE client is refused
//! (`ipv4 address pppoe`, docs/sdwan.md 2.3).
//!
//! BGP listen ranges (0.156.13, #629): `bgp listen range <prefix> peer-group <group>` and `bgp
//! listen limit <n>` in `router bgp`, the sessions a range accepts (`BgpNeighbor.dynamic`), and
//! their refusals.
//!
//! 0.156.10 to 0.156.14 list each PPPoE session's interface in the running configuration
//! (#634, fixed in 0.156.15): the mock does too, for the web to drop them.

use std::net::IpAddr;

use prisma_proto::v1::*;

use crate::config::{Config, Iface};

/// `ipv4 address dhcp`, `dhcp default-route distance` and `tunnel source <interface>` from 0.156.14.
pub fn dhcp() -> bool {
    cfg!(test) || crate::operational::release_at_least((0, 156, 14))
}

/// `bgp listen range` and `bgp listen limit` from 0.156.13.
pub fn listen() -> bool {
    cfg!(test) || crate::operational::release_at_least((0, 156, 13))
}

/// 0.156.10 to 0.156.14 put `interface pppoe_session<n>` in the running configuration.
pub fn sessions_leak() -> bool {
    !cfg!(test) && crate::operational::release_at_least((0, 156, 10)) && !crate::operational::release_at_least((0, 156, 15))
}

/// The session interfaces 0.156.10 to 0.156.14 list while the BNG serves: the plugin's clamp
/// on each, kept for the next session.
pub fn leaked_sessions(c: &Config) -> Vec<(String, u32)> {
    let serving = c.block(&["pppoe"]).is_some_and(|b| b.lines.iter().any(|l| l.starts_with("interface ")));
    if !sessions_leak() || !serving {
        return vec![];
    }
    vec![("pppoe_session0".into(), 1452), ("pppoe_session1".into(), 1452)]
}

pub fn is_dhcp(i: &Iface) -> bool {
    i.extra.iter().any(|l| l == "ipv4 address dhcp")
}

/// `dhcp default-route distance <n>`, 0 when not stated.
pub fn distance(i: &Iface) -> u32 {
    i.extra.iter().find_map(|l| l.strip_prefix("dhcp default-route distance ")).and_then(|v| v.parse().ok()).unwrap_or(0)
}

/// The lease of a DHCP interface: bound at once on a port that is up, from documentation
/// addresses, one /26 per interface; asking (`discover`, no address) while it is shut down.
pub fn lease(c: &Config, i: &Iface, uptime: u64) -> Option<DhcpLease> {
    if !is_dhcp(i) {
        return None;
    }
    let dhcps: Vec<&Iface> = c.interfaces.iter().filter(|x| is_dhcp(x)).collect();
    let k = dhcps.iter().position(|x| x.name == i.name).unwrap_or(0) as u32;
    let base = 64 + 64 * (k % 3);
    let effective = |x: &Iface| if distance(x) == 0 { 254 } else { distance(x) };
    // The lowest distance among the leases held wins the default route; the first on a tie.
    let preferred = dhcps.iter().filter(|x| !x.shutdown).min_by_key(|x| effective(x)).is_some_and(|x| x.name == i.name);
    let followed_by = c
        .interfaces
        .iter()
        .filter(|t| crate::tunnels::is_tunnel(&t.name) && crate::tunnels::source_interface(t) == Some(i.name.as_str()))
        .map(|t| t.name.clone())
        .collect();
    if i.shutdown {
        return Some(DhcpLease { state: "discover".into(), distance: effective(i), followed_by, ..Default::default() });
    }
    let (lease, renewal) = (86_400u32, 43_200u32);
    Some(DhcpLease {
        state: "bound".into(),
        address: format!("198.51.100.{}/26", base + 6 + k),
        router: format!("198.51.100.{}", base + 1),
        server: format!("198.51.100.{}", base + 1),
        dns: vec![format!("198.51.100.{}", base + 1)],
        lease_seconds: lease,
        renewal_seconds: renewal,
        expires_in_seconds: lease - (uptime % u64::from(renewal)) as u32,
        distance: effective(i),
        preferred,
        followed_by,
    })
}

/// The address a lease gives, as `a.b.c.d/m`; None while it asks.
pub fn leased(c: &Config, i: &Iface) -> Option<String> {
    lease(c, i, 0).map(|l| l.address).filter(|a| !a.is_empty())
}

/// What `commit check` refuses of the WAN statements and the listen ranges, as (path, line,
/// message).
pub fn refusals(c: &Config) -> Vec<(Vec<String>, String, String)> {
    let mut out = vec![];
    for i in &c.interfaces {
        let path = vec![format!("interface {}", i.name)];
        let mut say = |line: &str, m: String| out.push((path.clone(), line.to_string(), format!("error: interface {}: {m}", i.name)));
        if i.extra.iter().any(|l| l == "ipv4 address pppoe") {
            say(
                "ipv4 address pppoe",
                "a PPPoE client is not supported: the dataplane's pppoe plugin, which the PPPoE server needs, keeps its discovery from leaving the box (docs/sdwan.md 2.3)".into(),
            );
        }
        if is_dhcp(i) {
            if i.name == "lo" || crate::tunnels::is_tunnel(&i.name) {
                say("ipv4 address dhcp", "DHCP is a dataplane port's: not on a loopback or a tunnel".into());
            } else if let Some(a) = i.v4.first() {
                say("ipv4 address dhcp", format!("ipv4 address dhcp beside ipv4 address {a}: an IPv4 address is leased or typed, not both"));
            }
        }
        if distance(i) != 0 && !is_dhcp(i) {
            say(&format!("dhcp default-route distance {}", distance(i)), "dhcp default-route distance without ipv4 address dhcp".into());
        }
    }
    // The tag the box gives the routes a lease hands to FRR.
    if let Some(b) = c.block(&["router static"]) {
        for l in b.lines.iter().filter(|l| l.split_whitespace().collect::<Vec<_>>().windows(2).any(|w| w == ["tag", "3631631631"])) {
            out.push((vec!["router static".into()], l.clone(), "error: router static: tag 3631631631 is the box's own, for the routes a DHCP lease gives".into()));
        }
    }
    for b in c.blocks.iter().filter(|b| b.path.len() == 1 && b.path[0].starts_with("router bgp ")) {
        let head = &b.path[0];
        let mut seen: Vec<String> = vec![];
        for (p, g) in ranges(&b.lines) {
            let line = format!("bgp listen range {p} peer-group {g}");
            let mut say = |m: String| out.push((b.path.clone(), line.clone(), format!("error: {head}: {line}: {m}")));
            if !b.lines.iter().any(|l| *l == format!("neighbor {g} peer-group")) {
                say(format!("peer-group {g} is not declared (neighbor {g} peer-group)"));
            } else if remote_as(&b.lines, &g).is_none() {
                say(format!("peer-group {g} has no remote-as: a session from the range would have no AS"));
            }
            match crate::config::network(&p) {
                Some(n) if n != p => say(format!("{p} has host bits: FRR keeps it as {n}; type {n}")),
                _ => {}
            }
            if let Some(o) = seen.iter().find(|o| overlap(o, &p)) {
                say(format!("{p} overlaps bgp listen range {o}"));
            }
            seen.push(p);
        }
    }
    out
}

/// The `bgp listen range` lines of a `router bgp` block, as (prefix, group).
pub fn ranges(lines: &[String]) -> Vec<(String, String)> {
    lines
        .iter()
        .filter_map(|l| match l.split_whitespace().collect::<Vec<_>>().as_slice() {
            ["bgp", "listen", "range", p, "peer-group", g] => Some((p.to_string(), g.to_string())),
            _ => None,
        })
        .collect()
}

/// `bgp listen limit <n>`, 0 when not stated.
pub fn limit(lines: &[String]) -> u32 {
    lines.iter().find_map(|l| l.strip_prefix("bgp listen limit ")).and_then(|v| v.trim().parse().ok()).unwrap_or(0)
}

fn remote_as(lines: &[String], group: &str) -> Option<String> {
    lines.iter().find_map(|l| l.strip_prefix(&format!("neighbor {group} remote-as ")).map(|v| v.trim().to_string()))
}

/// The prefix as (address bits, prefix length, IPv6).
fn bits(p: &str) -> Option<(u128, u32, bool)> {
    let (a, l) = p.split_once('/')?;
    let len: u32 = l.parse().ok()?;
    match a.parse::<IpAddr>().ok()? {
        IpAddr::V4(v) => Some((u128::from(u32::from(v)), len, false)),
        IpAddr::V6(v) => Some((u128::from(v), len, true)),
    }
}

fn overlap(a: &str, b: &str) -> bool {
    let (Some((x, lx, vx)), Some((y, ly, vy))) = (bits(a), bits(b)) else { return false };
    if vx != vy {
        return false;
    }
    let width = if vx { 128 } else { 32 };
    let shift = width - lx.min(ly);
    shift >= 128 || x >> shift == y >> shift
}

/// The address `n` after a prefix's network address.
fn host(p: &str, n: u128) -> Option<String> {
    let (x, _, v6) = bits(&crate::config::network(p)?)?;
    Some(if v6 { std::net::Ipv6Addr::from(x + n).to_string() } else { std::net::Ipv4Addr::from((x + n) as u32).to_string() })
}

/// The sessions the listen ranges of the default `router bgp` accepted: two branches a range
/// whose group is complete, up to the limit (FRR's 100 when not stated).
pub fn dynamic_sessions(c: &Config) -> Vec<(String, u32)> {
    if !listen() {
        return vec![];
    }
    let Some(b) = c.block(&crate::config::BGP_PATH) else { return vec![] };
    let max = match limit(&b.lines) {
        0 => 100,
        n => n,
    } as usize;
    let mut out = vec![];
    for (p, g) in ranges(&b.lines) {
        if !b.lines.iter().any(|l| *l == format!("neighbor {g} peer-group")) {
            continue;
        }
        let Some(asn) = remote_as(&b.lines, &g) else { continue };
        for n in [2u128, 6] {
            if let Some(a) = host(&p, n) {
                out.push((a, asn.parse().unwrap_or(0)));
            }
        }
    }
    out.truncate(max);
    out
}

/// A `bgp listen` line as the VTY checks it, Err with its refusal. `no neighbor <group>` is
/// refused while a range names the group.
pub fn check_bgp_line(lines: &[String], line: &str) -> Result<(), String> {
    let (no, body) = match line.strip_prefix("no ") {
        Some(b) => (true, b.trim()),
        None => (false, line.trim()),
    };
    let w: Vec<&str> = body.split_whitespace().collect();
    match w.as_slice() {
        ["bgp", "listen", ..] if !listen() => Err(format!("unknown command: {line}")),
        ["bgp", "listen", "range", p, "peer-group", _] if !crate::config::valid_cidr(p, p.contains(':')) => Err(format!("invalid prefix: {p}")),
        ["bgp", "listen", "range", _, "peer-group", _] => Ok(()),
        ["bgp", "listen", "limit"] if no => Ok(()),
        ["bgp", "listen", "limit", n] if n.parse::<u32>().is_ok_and(|n| (1..=65535).contains(&n)) => Ok(()),
        ["bgp", "listen", ..] => Err(format!("invalid value: {line}")),
        ["neighbor", g, ..] if no && (w.len() == 2 || w.get(2) == Some(&"peer-group") && w.len() == 3) => match ranges(lines).iter().find(|(_, x)| x == g) {
            Some((p, _)) => Err(format!("peer-group {g} is named by bgp listen range {p}: remove the range first")),
            None => Ok(()),
        },
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn a_wan_by_dhcp_holds_a_lease_and_is_refused_beside_an_address() {
        let mut c = Config::seed("x");
        assert!(c.edit(&p(&["interface wan1"]), &p(&["ipv4 address dhcp"])).is_err(), "a port must exist");
        c.edit(&p(&["interface lan0.20"]), &p(&["ipv4 address dhcp", "dhcp default-route distance 200"])).ok().unwrap();
        let i = c.iface("lan0.20").unwrap().clone();
        let l = lease(&c, &i, 100).unwrap();
        assert_eq!((l.state.as_str(), l.distance, l.preferred), ("bound", 200, true));
        assert!(l.address.starts_with("198.51.100.") && l.address.ends_with("/26"), "{}", l.address);
        assert!(refusals(&c).iter().any(|r| r.2 == "error: interface lan0.20: ipv4 address dhcp beside ipv4 address 192.168.20.1/24: an IPv4 address is leased or typed, not both"));
        c.edit(&p(&["interface lan0.20"]), &p(&["no ipv4 address 192.168.20.1/24"])).ok().unwrap();
        assert!(refusals(&c).is_empty(), "{:?}", refusals(&c));
        c.edit(&p(&["interface lo"]), &p(&["ipv4 address dhcp"])).ok().unwrap();
        c.edit(&p(&["interface lan0"]), &p(&["dhcp default-route distance 10", "ipv4 address pppoe"])).ok().unwrap();
        let said: Vec<String> = refusals(&c).into_iter().map(|r| r.2).collect();
        assert!(said.contains(&"error: interface lo: DHCP is a dataplane port's: not on a loopback or a tunnel".to_string()), "{said:?}");
        assert!(said.contains(&"error: interface lan0: dhcp default-route distance without ipv4 address dhcp".to_string()), "{said:?}");
        assert!(said.iter().any(|m| m.starts_with("error: interface lan0: a PPPoE client is not supported")), "{said:?}");
        assert!(c.edit(&p(&["interface lan0"]), &p(&["dhcp default-route distance 256"])).is_err());
        c.edit(&p(&["interface lan0.20"]), &p(&["shutdown"])).ok().unwrap();
        let i = c.iface("lan0.20").unwrap().clone();
        assert_eq!(lease(&c, &i, 0).map(|l| (l.state, l.address)), Some(("discover".into(), String::new())), "a port that is down asks");
    }

    #[test]
    fn a_listen_range_accepts_sessions_and_is_refused_as_frr_would() {
        let mut c = Config::seed("x");
        let bgp = p(&["router bgp 65000"]);
        c.edit(&bgp, &p(&["neighbor BRANCHES peer-group", "neighbor BRANCHES remote-as external", "bgp listen range 10.255.0.0/16 peer-group BRANCHES", "bgp listen limit 1"])).ok().unwrap();
        assert!(refusals(&c).is_empty(), "{:?}", refusals(&c));
        assert_eq!(dynamic_sessions(&c), vec![("10.255.0.2".to_string(), 0)], "the limit holds them");
        assert!(c.edit(&bgp, &p(&["no neighbor BRANCHES"])).is_err(), "a group a range names stays");
        assert!(c.edit(&bgp, &p(&["bgp listen limit 0"])).is_err());
        c.edit(&bgp, &p(&["bgp listen range 10.255.1.1/24 peer-group BRANCHES", "bgp listen range 2001:db8:ff::/48 peer-group NOBODY"])).ok().unwrap();
        let said: Vec<String> = refusals(&c).into_iter().map(|r| r.2).collect();
        assert!(said.contains(&"error: router bgp 65000: bgp listen range 10.255.1.1/24 peer-group BRANCHES: 10.255.1.1/24 has host bits: FRR keeps it as 10.255.1.0/24; type 10.255.1.0/24".to_string()), "{said:?}");
        assert!(said.contains(&"error: router bgp 65000: bgp listen range 10.255.1.1/24 peer-group BRANCHES: 10.255.1.1/24 overlaps bgp listen range 10.255.0.0/16".to_string()), "{said:?}");
        assert!(said.contains(&"error: router bgp 65000: bgp listen range 2001:db8:ff::/48 peer-group NOBODY: peer-group NOBODY is not declared (neighbor NOBODY peer-group)".to_string()), "{said:?}");
        let t = crate::typed::read(&c, &p(&["bgp"])).ok().unwrap();
        let b = t.bgp.iter().find(|b| b.vrf.is_empty()).unwrap();
        assert_eq!((b.listen_ranges.len(), b.listen_limit, b.listen_ranges[0].peer_group.as_str()), (3, 1, "BRANCHES"));
        assert!(!b.other.iter().any(|l| l.starts_with("bgp listen")), "typed, not other");
    }
}
