//! `show flowspec` (ListFlowspecRules, 0.162.4, prismarouting #730 stage 1) and the enforcement of
//! stage 2 (0.162.5): `flowspec peer <address>` accepts a peer's rules and `flowspec interface
//! <interface>` applies the drop rules on that interface's input (#165). Drawn from the mock's
//! configuration; documentation addresses only. From 0.162.6 the classifier enforces packet
//! length, DSCP, fragment and ranges, from 0.162.7 a policer one rate or one marking (#168). From
//! 0.162.9 a rule is held to RFC 8955 section 6 unless its peer has `validation off`, and from
//! 0.162.10 a redirect to a VRF is enforced and each enforced rule says what it matched (#169).

use prisma_proto::v1::{FlowspecRule, ListFlowspecRulesResponse};

use crate::config::Config;

pub fn enabled() -> bool {
    cfg!(test) || crate::operational::release_at_least((0, 162, 4))
}

/// Stage 2: the dataplane enforces; before it every rule is only `received`.
fn enforcing() -> bool {
    configurable()
}

/// 0.162.6 (#730 stage 3a): the input classifier enforces packet length, DSCP, fragment and ranges.
fn classifier() -> bool {
    cfg!(test) || crate::operational::release_at_least((0, 162, 6))
}

/// 0.162.7 (#730 stage 3b): a VPP policer enforces one rate or one DSCP marking.
fn policer() -> bool {
    cfg!(test) || crate::operational::release_at_least((0, 162, 7))
}

/// 0.162.9 (#730, #748): a rule is enforced only when its peer routes the destination (RFC 8955
/// section 6); `flowspec peer <address> validation off` takes the peer at its word.
fn validating() -> bool {
    cfg!(test) || crate::operational::release_at_least((0, 162, 9))
}

/// 0.162.10 (#730): a `redirect VRF` is enforced in the VRF with `rt redirect import`, and the
/// enforced rules carry their counters.
fn counting() -> bool {
    cfg!(test) || crate::operational::release_at_least((0, 162, 10))
}

/// 0.162.12 (#730): `flowspec peer <address> maximum-rules <n>`, one peer's share of the box's limit.
pub fn per_peer() -> bool {
    cfg!(test) || crate::operational::release_at_least((0, 162, 12))
}

/// What the dataplane cannot say of a rule with a packet length and a rate, by release.
fn length_and_rate() -> &'static str {
    match (classifier(), policer()) {
        (_, true) => "",
        (true, false) => "rate",
        _ => "packet length, rate",
    }
}

/// `flowspec interface`, `flowspec peer` and `flowspec maximum-rules` from 0.162.5.
pub fn configurable() -> bool {
    cfg!(test) || crate::operational::release_at_least((0, 162, 5))
}

/// `Some(Err)` for a malformed `flowspec` statement, `Some(Ok)` never, `None` when the line is
/// well formed or is not a `flowspec` statement at all.
pub fn check_statement(line: &str) -> Option<Result<(), String>> {
    let w: Vec<&str> = line.split_whitespace().collect();
    match w.as_slice() {
        ["flowspec", "interface", _] => None,
        ["flowspec", "peer", a] if a.parse::<std::net::IpAddr>().is_ok() => None,
        ["flowspec", "peer", a, "validation", "off"] if validating() && a.parse::<std::net::IpAddr>().is_ok() => None,
        ["flowspec", "peer", a, "maximum-rules", n] if per_peer() && a.parse::<std::net::IpAddr>().is_ok() => {
            if n.parse::<u32>().is_ok_and(|n| (1..=10000).contains(&n)) {
                None
            } else {
                Some(Err("maximum-rules <1-10000>".into()))
            }
        }
        ["flowspec", "peer", _, "validation", ..] if validating() => Some(Err("peer <address> validation off; 'no' puts it back".into())),
        ["flowspec", "peer", ..] => Some(Err("flowspec peer takes an address".into())),
        ["flowspec", "maximum-rules", n] if n.parse::<u32>().is_ok_and(|n| (1..=10000).contains(&n)) => None,
        ["flowspec", "maximum-rules", ..] => Some(Err("maximum-rules must be between 1 and 10000".into())),
        ["flowspec", ..] => Some(Err(format!("unknown command: {line}"))),
        _ => None,
    }
}

fn heads<'a>(c: &'a Config, head: &str) -> Vec<&'a str> {
    c.blocks_starting(head).into_iter().filter_map(|b| b.path[0].strip_prefix(head)).map(str::trim).collect()
}

/// The accepted peers, and whether each has `validation off`; a peer's `maximum-rules` is not one.
fn peers(c: &Config) -> Vec<(&str, bool)> {
    heads(c, "flowspec peer ")
        .into_iter()
        .filter(|h| !h.contains(" maximum-rules "))
        .map(|h| match h.split_once(' ') {
            Some((a, rest)) => (a, rest.trim() == "validation off"),
            None => (h, false),
        })
        .collect()
}

/// A peer's own limit (0.162.12), `flowspec peer <address> maximum-rules <n>`.
fn peer_limit(c: &Config, peer: &str) -> Option<usize> {
    heads(c, "flowspec peer ").into_iter().find_map(|h| h.strip_prefix(peer)?.trim().strip_prefix("maximum-rules ")?.trim().parse().ok())
}

/// The VRFs with `rt redirect import <rt>` under `router bgp <AS> vrf <name>`.
fn redirect_vrfs<'a>(c: &'a Config, rt: &str) -> Vec<&'a str> {
    let want = format!("rt redirect import {rt}");
    c.blocks_starting("router bgp ")
        .into_iter()
        .filter(|b| b.lines.iter().any(|l| l.trim() == want))
        .filter_map(|b| b.path[0].split_once(" vrf ").map(|(_, v)| v.trim()))
        .collect()
}

pub fn list(c: &Config) -> ListFlowspecRulesResponse {
    let applied = enforcing() && !heads(c, "flowspec interface ").is_empty();
    let mut rules = Vec::new();
    for (peer, unvalidated) in peers(c) {
        // `refused`: why the box would not enforce an enforceable rule; `count`: (packets, bytes, dropped).
        let rule = |family: &str, rule: &str, action: &str, unsupported: &str, refused: String, count: Option<(u64, u64, u64)>| {
            let (state, dataplane) = match (applied, unsupported.is_empty(), refused.is_empty()) {
                (false, true, _) => ("received", "enforceable".to_string()),
                (false, false, _) => ("received", format!("unsupported: {unsupported}")),
                (true, false, _) => ("refused", format!("unsupported: {unsupported}")),
                (true, true, false) => ("refused", refused),
                (true, true, true) => ("enforced", "enforced on the dataplane".to_string()),
            };
            let counted = counting() && state == "enforced" && count.is_some();
            let (packets, bytes, dropped) = if counted { count.unwrap_or_default() } else { (0, 0, 0) };
            FlowspecRule {
                peer: peer.to_string(),
                family: family.into(),
                rule: rule.into(),
                action: action.into(),
                state: state.into(),
                dataplane,
                counted,
                packets,
                bytes,
                dropped,
            }
        };
        rules.push(rule("ipv4", "dst 203.0.113.10/32, proto =17, dport =53", "drop", "", String::new(), Some((5, 360, 5))));
        rules.push(rule("ipv4", "dst 203.0.113.0/24, proto =6, pktlen >1000", "rate 9600 B/s", length_and_rate(), String::new(), Some((40, 48000, 12))));
        rules.push(rule("ipv6", "dst 2001:db8:10::/48, proto =58", "drop", "", String::new(), Some((3, 312, 3))));
        // A redirect: refused by name until 0.162.10, then looked up in the VRF that imports it,
        // and never counted.
        let (unsupported, refused) = if !counting() {
            ("redirect", String::new())
        } else {
            match redirect_vrfs(c, "64496:10").as_slice() {
                [] => ("", "no VRF has 'rt redirect import 64496:10'".to_string()),
                [_] => ("", String::new()),
                many => ("", format!("64496:10 redirects to {}", many.join(" and "))),
            }
        };
        rules.push(rule("ipv4", "dst 203.0.113.20/32, proto =6, dport =443", "redirect-vrf RT:64496:10", unsupported, refused, None));
        // A destination the peer does not route (RFC 8955 section 6): refused from 0.162.9 unless
        // the peer has `validation off`.
        let invalid = if validating() && !unvalidated { "no unicast route covers its destination".to_string() } else { String::new() };
        rules.push(rule("ipv4", "dst 198.51.100.0/24, proto =17", "drop", "", invalid, Some((0, 0, 0))));
        // A peer's limit (0.162.12): the first enforced ones in bgpd's order stay, the rest are refused by name.
        if let Some(n) = peer_limit(c, peer).filter(|_| per_peer()) {
            let mut taken = 0;
            for r in rules.iter_mut().filter(|r| r.peer == peer && r.state == "enforced") {
                taken += 1;
                if taken > n {
                    r.state = "refused".into();
                    r.dataplane = format!("more than {n} rules from {peer}");
                    (r.counted, r.packets, r.bytes, r.dropped) = (false, 0, 0, 0);
                }
            }
        }
    }
    ListFlowspecRulesResponse { rules, unreadable: false }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn a_peer_s_rules_are_received_until_an_interface_enforces_them() {
        let mut c = Config::seed("x");
        assert!(list(&c).rules.is_empty());
        c.edit(&[], &p(&["flowspec peer 192.0.2.2", "flowspec maximum-rules 100"])).ok().unwrap();
        assert!(c.edit(&[], &p(&["flowspec maximum-rules 0"])).is_err());
        assert!(c.edit(&[], &p(&["flowspec peer nope"])).is_err());
        let r = list(&c).rules;
        assert_eq!(r.len(), 5);
        assert!(r.iter().all(|x| x.state == "received" && x.peer == "192.0.2.2"));
        // From 0.162.7 the rate and the packet length are enforced, from 0.162.10 a redirect.
        assert_eq!(r[1].dataplane, "enforceable");
        assert_eq!(r[3].dataplane, "enforceable");
        assert!(r.iter().all(|x| !x.counted));
        c.edit(&[], &p(&["flowspec interface wan0"])).ok().unwrap();
        let r = list(&c).rules;
        let st: Vec<&str> = r.iter().map(|x| x.state.as_str()).collect();
        assert_eq!(st, ["enforced", "enforced", "enforced", "refused", "refused"]);
        assert!(r[0].counted && r[0].packets == 5 && r[0].dropped == 5 && r[1].dropped == 12);
        assert_eq!(r[3].dataplane, "no VRF has 'rt redirect import 64496:10'");
        assert_eq!(r[4].dataplane, "no unicast route covers its destination");
        // The VRF that imports the route target takes the redirect; it is never counted.
        c.edit(&p(&["router bgp 64496 vrf scrub"]), &p(&["rt redirect import 64496:10"])).ok().unwrap();
        let r = list(&c).rules;
        assert!(r[3].state == "enforced" && !r[3].counted);
        // `validation off` takes the peer at its word.
        assert!(c.edit(&[], &p(&["flowspec peer 192.0.2.2 validation on"])).is_err());
        c.edit(&[], &p(&["flowspec peer 192.0.2.2 validation off"])).ok().unwrap();
        let r = list(&c).rules;
        assert_eq!(r.len(), 5);
        assert!(r[4].state == "enforced" && r[4].counted && r[4].packets == 0);
        c.edit(&[], &p(&["no flowspec peer 192.0.2.2 validation off"])).ok().unwrap();
        assert_eq!(list(&c).rules[4].state, "refused");
        // A peer's own limit (0.162.12): two enforced, the third refused by name.
        assert!(c.edit(&[], &p(&["flowspec peer 192.0.2.2 maximum-rules 0"])).is_err());
        c.edit(&[], &p(&["flowspec peer 192.0.2.2 maximum-rules 2"])).ok().unwrap();
        let r = list(&c).rules;
        assert_eq!(r.len(), 5);
        let st: Vec<&str> = r.iter().map(|x| x.state.as_str()).collect();
        assert_eq!(st, ["enforced", "enforced", "refused", "refused", "refused"]);
        assert_eq!(r[2].dataplane, "more than 2 rules from 192.0.2.2");
        c.edit(&[], &p(&["flowspec peer 192.0.2.2 maximum-rules 3"])).ok().unwrap();
        assert_eq!(list(&c).rules[2].state, "enforced");
        c.edit(&[], &p(&["no flowspec peer 192.0.2.2 maximum-rules"])).ok().unwrap();
        assert!(list(&c).rules.iter().filter(|x| x.state == "enforced").count() == 4);
        c.edit(&[], &p(&["no flowspec peer 192.0.2.2"])).ok().unwrap();
        assert!(list(&c).rules.is_empty());
    }
}
