//! `show flowspec` (ListFlowspecRules, 0.162.4, prismarouting #730 stage 1) and the enforcement of
//! stage 2 (0.162.5): `flowspec peer <address>` accepts a peer's rules and `flowspec interface
//! <interface>` applies the drop rules on that interface's input (#165). Drawn from the mock's
//! configuration; documentation addresses only. From 0.162.6 the classifier enforces packet
//! length, DSCP, fragment and ranges, from 0.162.7 a policer one rate or one marking (#168).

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

pub fn list(c: &Config) -> ListFlowspecRulesResponse {
    let applied = enforcing() && !heads(c, "flowspec interface ").is_empty();
    let mut rules = Vec::new();
    for peer in heads(c, "flowspec peer ") {
        let rule = |family: &str, rule: &str, action: &str, unsupported: &str| {
            let state = match (applied, unsupported.is_empty()) {
                (false, _) => "received",
                (true, true) => "enforced",
                (true, false) => "refused",
            };
            FlowspecRule {
                peer: peer.to_string(),
                family: family.into(),
                rule: rule.into(),
                action: action.into(),
                state: state.into(),
                dataplane: if unsupported.is_empty() { "enforceable".into() } else { format!("unsupported: {unsupported}") },
            }
        };
        rules.push(rule("ipv4", "dst 203.0.113.10/32, proto =17, dport =53", "drop", ""));
        rules.push(rule("ipv4", "dst 203.0.113.0/24, proto =6, pktlen >1000", "rate 9600 B/s", length_and_rate()));
        rules.push(rule("ipv6", "dst 2001:db8:10::/48, proto =58", "drop", ""));
        // A redirect stays refused by name (0.162.7 enforces rate and marking only).
        rules.push(rule("ipv4", "dst 203.0.113.20/32, proto =6, dport =443", "redirect-vrf RT:64496:10", "redirect"));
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
        assert_eq!(r.len(), 4);
        assert!(r.iter().all(|x| x.state == "received" && x.peer == "192.0.2.2"));
        // From 0.162.7 the rate and the packet length are enforced; a redirect is not.
        assert_eq!(r[1].dataplane, "enforceable");
        assert_eq!(r[3].dataplane, "unsupported: redirect");
        c.edit(&[], &p(&["flowspec interface wan0"])).ok().unwrap();
        let r = list(&c).rules;
        assert_eq!((r[0].state.as_str(), r[1].state.as_str(), r[3].state.as_str()), ("enforced", "enforced", "refused"));
        c.edit(&[], &p(&["no flowspec peer 192.0.2.2"])).ok().unwrap();
        assert!(list(&c).rules.is_empty());
    }
}
