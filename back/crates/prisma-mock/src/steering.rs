//! Steering by prefix and DSCP (Prisma 0.157.4, #642; prisma-web #109): the `traffic-steering`
//! block - `interface <name>` and `rule <name>` with `match destination`, `match dscp` and `via
//! tun<n>` - written as lines through Edit, read as fields (GetConfig area `steering`), refused by
//! the VTY and `commit check` as the box words them (docs/routing.md, *Steering by prefix and
//! DSCP*), and each rule's state as `show traffic-steering` reads it (`ListSteeringRules`).
//!
//! A rule steers while its tunnel is up and its measured path good; it falls back to the routing
//! table, with the tunnel's reason, while the tunnel is down or demoted (quality.rs).

use prisma_proto::v1::*;

use crate::config::{Block, Config, Iface};

/// `traffic-steering` from 0.157.4.
pub fn enabled() -> bool {
    cfg!(test) || crate::operational::release_at_least((0, 157, 4))
}

pub const TOP: &str = "traffic-steering";

/// A rule's name: 1-32 letters, digits, `.`, `_`, `-`.
fn is_name(n: &str) -> bool {
    (1..=32).contains(&n.len()) && n.bytes().all(|b| b.is_ascii_alphanumeric() || b".-_".contains(&b))
}

/// A DSCP as written, as its number: `ef` 46, `afXY` 8X + 2Y, `csN` 8N, `default` 0, or 0-63.
pub fn dscp_value(v: &str) -> Option<u32> {
    match v {
        "ef" => Some(46),
        "default" => Some(0),
        _ => {
            if let Some(n) = v.strip_prefix("cs").and_then(|n| n.parse::<u32>().ok()).filter(|n| *n <= 7 && v.len() == 3) {
                return Some(8 * n);
            }
            if let [b'a', b'f', x @ b'1'..=b'4', y @ b'1'..=b'3'] = v.as_bytes() {
                return Some(8 * u32::from(x - b'0') + 2 * u32::from(y - b'0'));
            }
            v.parse::<u32>().ok().filter(|n| *n <= 63 && !v.starts_with('+'))
        }
    }
}

/// Whether a prefix is a valid one of either family.
fn is_prefix(p: &str) -> bool {
    crate::config::valid_cidr(p, p.contains(':'))
}

/// A line under `traffic-steering` or one of its rules, as the VTY takes it, written into `c`;
/// Err is its refusal.
pub fn edit(c: &mut Config, path: &[String], line: &str) -> Result<(), String> {
    let unknown = || format!("unknown command: {line}");
    if !enabled() {
        return Err(unknown());
    }
    let w: Vec<&str> = line.split_whitespace().collect();
    let rule = match path {
        [_] => None,
        [_, r] => match r.split_whitespace().collect::<Vec<_>>().as_slice() {
            ["rule", n] if is_name(n) => Some(*n),
            ["rule", n] => return Err(format!("invalid rule name {n}: 1-32 letters, digits, '.', '_', '-'")),
            _ => return Err(unknown()),
        },
        _ => return Err(unknown()),
    };
    // The statement's key, and the line kept (None: taken out).
    let (key, keep): (String, Option<String>) = match (rule, w.as_slice()) {
        (None, ["interface", n]) => (format!("interface {n}"), Some(line.trim().to_string())),
        (None, ["no", "interface", n]) => (format!("interface {n}"), None),
        (None, ["no", "rule", n]) => {
            let child = vec![TOP.to_string(), format!("rule {n}")];
            if !c.blocks.iter().any(|b| b.path == child) {
                return Err(format!("rule {n} is not configured"));
            }
            c.blocks.retain(|b| b.path != child);
            return Ok(());
        }
        (Some(_), ["match", "destination", p]) if is_prefix(p) => ("match destination".into(), Some(format!("match destination {p}"))),
        (Some(_), ["match", "destination", p]) => return Err(format!("invalid prefix: {p}")),
        (Some(_), ["match", "dscp", v]) if dscp_value(v).is_some() => ("match dscp".into(), Some(format!("match dscp {v}"))),
        (Some(_), ["match", "dscp", v]) => return Err(format!("invalid DSCP {v}: 0-63, ef, af11..af43, cs0..cs7 or default")),
        (Some(_), ["via", t]) if crate::tunnels::is_tunnel(t) => ("via".into(), Some(format!("via {t}"))),
        (Some(_), ["via", t]) => return Err(format!("via {t}: a tunnel, tun<n>")),
        (Some(_), ["no", "match", what @ ("destination" | "dscp"), ..]) => (format!("match {what}"), None),
        (Some(_), ["no", "via", ..]) => ("via".into(), None),
        _ => return Err(unknown()),
    };
    let lines = match c.blocks.iter().position(|b| b.path == path) {
        Some(k) => &mut c.blocks[k].lines,
        None if keep.is_none() => return Err(format!("{key} is not configured")),
        None => {
            c.blocks.push(Block { path: path.to_vec(), lines: vec![] });
            &mut c.blocks.last_mut().expect("pushed").lines
        }
    };
    let held = lines.iter().position(|l| *l == key || l.starts_with(&format!("{key} ")));
    match (keep, held) {
        (Some(l), Some(k)) => lines[k] = l,
        (Some(l), None) => lines.push(l),
        (None, Some(k)) => {
            lines.remove(k);
        }
        (None, None) => return Err(format!("{key} is not configured")),
    }
    Ok(())
}

/// The block's interfaces and rules, as GetConfig's area `steering` reads them.
pub fn read(c: &Config) -> SteeringConfig {
    let top = c.block(&[TOP]).map_or(&[][..], |b| &b.lines[..]);
    SteeringConfig {
        interfaces: top.iter().filter_map(|l| l.strip_prefix("interface ")).map(|n| n.trim().to_string()).collect(),
        rules: c
            .blocks
            .iter()
            .filter(|b| b.path.len() == 2 && b.path[0] == TOP)
            .filter_map(|b| {
                let name = b.path[1].strip_prefix("rule ")?.to_string();
                let v = |k: &str| b.lines.iter().find_map(|l| l.strip_prefix(&format!("{k} "))).unwrap_or_default().to_string();
                Some(SteeringRuleConfig { name, destination: v("match destination"), dscp: v("match dscp"), via: v("via") })
            })
            .collect(),
    }
}

/// The address bits of a prefix, its length and whether it is IPv6.
fn bits(p: &str) -> Option<(u128, u32, bool)> {
    let (a, l) = p.split_once('/')?;
    let len: u32 = l.parse().ok()?;
    match a.parse::<std::net::IpAddr>().ok()? {
        std::net::IpAddr::V4(v) => Some((u128::from(u32::from(v)), len, false)),
        std::net::IpAddr::V6(v) => Some((u128::from(v), len, true)),
    }
}

/// Whether `p` lies inside the subnet `net`.
fn inside(p: &str, net: &str) -> bool {
    let (Some((x, lx, vx)), Some((y, ly, vy))) = (bits(p), bits(net)) else { return false };
    let width = if vx { 128 } else { 32 };
    vx == vy && lx >= ly && (width - ly >= 128 || x >> (width - ly) == y >> (width - ly))
}

fn has_family(t: &Iface, v6: bool) -> bool {
    if v6 { !t.v6.is_empty() } else { !t.v4.is_empty() }
}

/// What `commit check` refuses of the block, as (path, line, message).
pub fn refusals(c: &Config) -> Vec<(Vec<String>, String, String)> {
    let mut out = vec![];
    if !enabled() || c.block(&[TOP]).is_none() && !c.blocks.iter().any(|b| b.path.first().map(String::as_str) == Some(TOP)) {
        return out;
    }
    let top = vec![TOP.to_string()];
    let s = read(c);
    let mut say = |path: &[String], line: &str, m: String| out.push((path.to_vec(), line.to_string(), format!("error: {TOP}: {m}")));
    for n in &s.interfaces {
        let line = format!("interface {n}");
        match c.iface(n) {
            None => say(&top, &line, format!("interface {n}: no such interface")),
            Some(_) if n == "lo" || crate::tunnels::is_tunnel(n) || n.contains('.') => {
                say(&top, &line, format!("interface {n}: a tunnel, a loopback or a VLAN sub-interface: the classifier reads the frame at a fixed offset"))
            }
            Some(i) if i.extra.iter().any(|l| l.starts_with("cgnat ")) => say(&top, &line, format!("interface {n}: CGNAT is attached to it; the two were not measured together")),
            _ => {}
        }
    }
    match (s.interfaces.is_empty(), s.rules.is_empty()) {
        (true, false) => say(&top, TOP, "rules and no interface: 'interface <name>' says where the traffic arrives".into()),
        (false, true) => say(&top, TOP, "an interface and no rule: 'rule <name>' gives it one".into()),
        _ => {}
    }
    let connected: Vec<(String, String)> =
        c.interfaces.iter().flat_map(|i| i.v4.iter().chain(&i.v6).filter_map(|a| crate::config::network(a)).map(|n| (i.name.clone(), n)).collect::<Vec<_>>()).collect();
    let mut seen: Vec<(String, (String, Option<u32>))> = vec![];
    for r in &s.rules {
        let path = vec![TOP.to_string(), format!("rule {}", r.name)];
        let head = format!("rule {}", r.name);
        if r.destination.is_empty() && r.dscp.is_empty() {
            say(&path, &head, format!("rule {} matches nothing: 'match destination' or 'match dscp' gives it something", r.name));
        }
        if r.via.is_empty() {
            say(&path, &head, format!("rule {} names no tunnel: 'via tun<n>' gives it one", r.name));
        } else {
            match c.iface(&r.via) {
                None => say(&path, &format!("via {}", r.via), format!("rule {}: via {}: the configuration has no {}", r.name, r.via, r.via)),
                Some(t) if !r.destination.is_empty() && !has_family(t, r.destination.contains(':')) => say(
                    &path,
                    &format!("via {}", r.via),
                    format!("rule {}: {} has no {} address to carry {}", r.name, r.via, if r.destination.contains(':') { "IPv6" } else { "IPv4" }, r.destination),
                ),
                Some(t) if r.destination.is_empty() && t.v4.is_empty() && t.v6.is_empty() => {
                    say(&path, &format!("via {}", r.via), format!("rule {}: {} has no address", r.name, r.via))
                }
                _ => {}
            }
        }
        if let Some(n) = crate::config::network(&r.destination).filter(|n| *n != r.destination) {
            say(&path, &format!("match destination {}", r.destination), format!("rule {}: {} has host bits: type {n}", r.name, r.destination));
        }
        if let Some((i, net)) = connected.iter().find(|(_, net)| !r.destination.is_empty() && inside(&r.destination, net)) {
            say(
                &path,
                &format!("match destination {}", r.destination),
                format!("rule {}: {} is inside {net}, connected on {i}: the box's subnets stay where the routing table sends them", r.name, r.destination),
            );
        }
        let key = (crate::config::network(&r.destination).unwrap_or_default(), dscp_value(&r.dscp).filter(|_| !r.dscp.is_empty()));
        if let Some((other, _)) = seen.iter().find(|(_, k)| *k == key) {
            say(&path, &head, format!("rule {} has rule {other}'s match", r.name));
        }
        seen.push((r.name.clone(), key));
    }
    out
}

/// `show traffic-steering`: each rule steering, or fallen back with the tunnel's reason, given
/// the tunnels as ListTunnels reads them (measured).
pub fn list(c: &Config, tunnels: &[Tunnel], uptime: u64) -> ListSteeringRulesResponse {
    let s = read(c);
    let rules = s
        .rules
        .iter()
        .enumerate()
        .map(|(k, r)| {
            let t = tunnels.iter().find(|t| t.name == r.via);
            let (state, reason) = match t {
                None => ("not applied", format!("{} does not exist", r.via)),
                Some(t) if t.state != "up" => ("fallen back", format!("{} is down", r.via)),
                Some(t) if t.quality_state == "demoted" => ("fallen back", format!("{} demoted: {}", r.via, t.quality_reason)),
                Some(_) => ("steering", String::new()),
            };
            let k = k as i64 + 1;
            SteeringRule {
                name: r.name.clone(),
                destination: r.destination.clone(),
                dscp: r.dscp.clone(),
                via: r.via.clone(),
                state: state.into(),
                reason,
                state_seconds: uptime as i64,
                // What its routes counted: growing while it steers.
                packets: if state == "steering" { 1000 * k + 40 * k * uptime as i64 } else { 1000 * k },
            }
        })
        .collect();
    ListSteeringRulesResponse { rules, interfaces: s.interfaces, unreadable: String::new() }
}

/// The hub's seeded block: a branch's network over the WireGuard tun1, which steers, and voice
/// over tun2, demoted by its quality, so fallen back.
pub fn seed(c: &mut Config) {
    if !enabled() || c.iface("tun1").is_none() || c.iface("tun2").is_none() {
        return;
    }
    let top = vec![TOP.to_string()];
    let lines = |v: &[&str]| v.iter().map(|l| l.to_string()).collect::<Vec<_>>();
    c.edit(&top, &lines(&["interface lan0"])).ok().expect("seed traffic-steering");
    let r1 = vec![TOP.to_string(), "rule BRANCH-NET".to_string()];
    c.edit(&r1, &lines(&["match destination 10.20.0.0/16", "via tun1"])).ok().expect("seed a rule");
    let r2 = vec![TOP.to_string(), "rule VOICE".to_string()];
    c.edit(&r2, &lines(&["match dscp ef", "via tun2"])).ok().expect("seed a rule");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    fn tunnel(c: &mut Config, name: &str, address: &str) {
        let lines = p(&["tunnel mode gre", "tunnel source 203.0.113.10", "tunnel destination 198.51.100.9", &format!("ipv4 address {address}")]);
        c.edit(&p(&[&format!("interface {name}")]), &lines).ok().unwrap();
    }

    #[test]
    fn the_block_is_written_as_lines_and_read_as_fields() {
        let mut c = Config::seed("x");
        let top = p(&[TOP]);
        let rule = p(&[TOP, "rule VOICE"]);
        c.edit(&top, &p(&["interface lan0"])).ok().unwrap();
        c.edit(&rule, &p(&["match dscp ef", "via tun1", "match dscp af41"])).ok().unwrap();
        let s = read(&c);
        assert_eq!(s.interfaces, ["lan0"]);
        assert_eq!(s.rules, [SteeringRuleConfig { name: "VOICE".into(), destination: String::new(), dscp: "af41".into(), via: "tun1".into() }], "a match replaces the one said");
        assert!(c.edit(&rule, &p(&["match dscp 64"])).is_err());
        assert!(c.edit(&rule, &p(&["via wan0"])).is_err());
        assert!(c.edit(&p(&[TOP, "rule has space!"]), &p(&["via tun1"])).is_err());
        c.edit(&rule, &p(&["no match dscp"])).ok().unwrap();
        assert_eq!(read(&c).rules[0].dscp, "");
        assert!(c.render().contains("traffic-steering\n interface lan0\n rule VOICE\n  via tun1\n"), "{}", c.render());
        c.edit(&top, &p(&["no rule VOICE"])).ok().unwrap();
        assert!(read(&c).rules.is_empty());
        assert_eq!((dscp_value("ef"), dscp_value("af41"), dscp_value("cs6"), dscp_value("default"), dscp_value("af44")), (Some(46), Some(34), Some(48), Some(0), None));
    }

    #[test]
    fn the_commit_check_refuses_what_a_rule_cannot_be() {
        let mut c = Config::seed("x");
        tunnel(&mut c, "tun1", "172.16.255.1/30");
        c.edit(&p(&[TOP, "rule A"]), &p(&["via tun1"])).ok().unwrap();
        c.edit(&p(&[TOP, "rule B"]), &p(&["match dscp ef", "via tun9"])).ok().unwrap();
        c.edit(&p(&[TOP, "rule C"]), &p(&["match dscp 46", "via tun1"])).ok().unwrap();
        c.edit(&p(&[TOP, "rule D"]), &p(&["match destination 192.168.10.128/25", "via tun1"])).ok().unwrap();
        c.edit(&p(&[TOP, "rule E"]), &p(&["match destination 2001:db8:99::/48", "via tun1"])).ok().unwrap();
        let said: Vec<String> = refusals(&c).into_iter().map(|r| r.2).collect();
        for m in [
            "error: traffic-steering: rules and no interface: 'interface <name>' says where the traffic arrives",
            "error: traffic-steering: rule A matches nothing: 'match destination' or 'match dscp' gives it something",
            "error: traffic-steering: rule B: via tun9: the configuration has no tun9",
            "error: traffic-steering: rule C has rule B's match",
            "error: traffic-steering: rule D: 192.168.10.128/25 is inside 192.168.10.0/24, connected on lan0: the box's subnets stay where the routing table sends them",
            "error: traffic-steering: rule E: tun1 has no IPv6 address to carry 2001:db8:99::/48",
        ] {
            assert!(said.contains(&m.to_string()), "{m}\n{said:?}");
        }
        c.edit(&p(&[TOP]), &p(&["interface lo"])).ok().unwrap();
        assert!(refusals(&c).iter().any(|r| r.2.contains("interface lo: a tunnel, a loopback or a VLAN sub-interface")));
    }

    #[test]
    fn a_rule_falls_back_with_its_tunnels_reason() {
        let mut c = Config::seed("x");
        tunnel(&mut c, "tun1", "172.16.255.1/30");
        tunnel(&mut c, "tun2", "172.16.255.9/30");
        seed(&mut c);
        assert!(refusals(&c).is_empty(), "{:?}", refusals(&c));
        let up = |name: &str, q: &str, why: &str| Tunnel { name: name.into(), state: "up".into(), quality_state: q.into(), quality_reason: why.into(), ..Default::default() };
        let l = list(&c, &[up("tun1", "good", ""), up("tun2", "demoted", "latency 92.6 ms over 60 ms")], 10);
        assert_eq!(l.interfaces, ["lan0"]);
        assert_eq!((l.rules[0].state.as_str(), l.rules[0].reason.as_str()), ("steering", ""));
        assert_eq!((l.rules[1].state.as_str(), l.rules[1].reason.as_str()), ("fallen back", "tun2 demoted: latency 92.6 ms over 60 ms"));
        let down = Tunnel { name: "tun1".into(), state: "down".into(), ..Default::default() };
        assert_eq!(list(&c, &[down], 10).rules[0].reason, "tun1 is down");
    }
}
