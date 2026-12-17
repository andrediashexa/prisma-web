//! `show interface drops` through the API (Prisma 0.158.10, prismarouting #670, #115): each
//! interface that dropped a packet, the reasons that account for its own counter, and what no
//! counter explains. The mock splits each interface's dataplane drops into fixed shares.

use prisma_proto::v1::{InterfaceDropReason, InterfaceDrops, InterfaceDropsReport};

use crate::state::IfaceSim;

/// GetInterfaceDrops exists from 0.158.10.
pub fn enabled() -> bool {
    crate::operational::release_at_least((0, 158, 10))
}

/// The drops each interface starts with, as if the box had been up for 3 days.
pub fn seed(name: &str) -> u64 {
    match name {
        "wan0" => 1_250,
        "lan0" => 12,
        "lan0.20" => 40,
        _ => 0,
    }
}

fn reason(node: &str, label: &str, count: u64, verdict: &str) -> InterfaceDropReason {
    InterfaceDropReason { node: node.into(), label: label.into(), count, verdict: verdict.into() }
}

/// What accounts for an interface's own drops: wan0 leaves a tenth unexplained.
fn reasons(name: &str, own: u64) -> Vec<InterfaceDropReason> {
    let mut r = match name {
        "wan0" => vec![
            reason("bpa-out2in", "aimed at a block nobody holds", own * 7 / 10, "expected"),
            reason("ethernet-input", "unknown ethernet type", own * 2 / 10, "look"),
        ],
        "lan0.20" => vec![reason("ip4-input", "no route to the destination", own, "look")],
        _ => vec![reason("ip4-input", "time to live expired", own, "expected")],
    };
    r.retain(|x| x.count > 0);
    r.sort_by(|a, b| b.count.cmp(&a.count));
    r
}

pub fn report(sims: &[IfaceSim]) -> InterfaceDropsReport {
    let mut interfaces = vec![];
    for s in sims {
        let subs: u64 = sims.iter().filter(|x| x.name.starts_with(&format!("{}.", s.name))).map(|x| x.dp_drops).sum();
        let drops = s.dp_drops + subs;
        if drops == 0 {
            continue;
        }
        let own = s.dp_drops;
        let reasons = reasons(&s.name, own);
        let explained: u64 = reasons.iter().map(|r| r.count).sum();
        interfaces.push(InterfaceDrops {
            name: s.name.clone(),
            received: s.counters.rx_packets,
            drops,
            own_drops: own,
            reasons,
            explained,
            unexplained: own.saturating_sub(explained),
            over: explained.saturating_sub(own),
        });
    }
    let elsewhere = vec![reason("ip6-input", "multicast nobody listens to", 7, "expected")];
    let mut text = String::from("Interface drops since the dataplane started\n");
    for i in &interfaces {
        text += &format!("{}: {} dropped of {} received ({} its own)\n", i.name, i.drops, i.received, i.own_drops);
        for r in &i.reasons {
            text += &format!("  {:>10}  {}  {} [{}]\n", r.count, r.node, r.label, r.verdict);
        }
        if i.unexplained > 0 {
            text += &format!("  {:>10}  no counter explains these\n", i.unexplained);
        }
    }
    text += "Not one interface's:\n";
    for r in &elsewhere {
        text += &format!("  {:>10}  {}  {} [{}]\n", r.count, r.node, r.label, r.verdict);
    }
    InterfaceDropsReport { interfaces, elsewhere, text }
}

#[cfg(test)]
mod tests {
    use super::*;
    use prisma_proto::v1::InterfaceCounters;

    fn sim(name: &str, dp_drops: u64) -> IfaceSim {
        IfaceSim { name: name.into(), mac: None, peak_bps: 0.0, drift: (1.0, 1.0), counters: InterfaceCounters { rx_packets: 1_000_000, ..Default::default() }, dp_drops }
    }

    #[test]
    fn each_interface_reconciles_its_own_drops() {
        let r = report(&[sim("wan0", 1_250), sim("lan0", 12), sim("lan0.20", 40), sim("wg0", 0)]);
        let names: Vec<&str> = r.interfaces.iter().map(|i| i.name.as_str()).collect();
        assert_eq!(names, ["wan0", "lan0", "lan0.20"], "only interfaces that dropped");
        let wan = &r.interfaces[0];
        assert_eq!((wan.explained, wan.unexplained, wan.over), (1_125, 125, 0));
        assert_eq!(wan.reasons[0].count, 875, "largest first");
        let lan = &r.interfaces[1];
        assert_eq!((lan.drops, lan.own_drops), (52, 12), "a parent's drops include its sub-interfaces'");
        for i in &r.interfaces {
            assert_eq!(i.explained + i.unexplained, i.own_drops);
        }
    }
}
