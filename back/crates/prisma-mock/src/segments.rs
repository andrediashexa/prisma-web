//! `show segment` (ListSegments) and `show segment <name> mac` (ListSegmentMacs): layer-2
//! segments over VXLAN (0.163.3, prismarouting #758; #178), drawn from the mock's `segment <name>`
//! blocks. A port is in the dataplane when the interface exists, a far end when the segment has a
//! source: what is configured and not there reads as not in the dataplane, as on the box.
//! Documentation addresses and MACs (RFC 7042's 00-00-5E-00-53-xx) only.

use prisma_proto::v1::{ListSegmentMacsResponse, ListSegmentsResponse, Segment, SegmentMac, SegmentPort, SegmentRemote};

use crate::config::Config;

pub fn enabled() -> bool {
    cfg!(test) || crate::operational::release_at_least((0, 163, 3))
}

const HEAD: &str = "segment ";

/// The MAC addresses a segment learns when `mac-limit` is unsaid.
const MAC_LIMIT: u32 = 4096;

/// A segment's statement the box takes, or why not.
pub fn check_line(line: &str) -> Result<(), String> {
    let w: Vec<&str> = line.split_whitespace().collect();
    let w = if w.first() == Some(&"no") { &w[1..] } else { &w[..] };
    match w {
        ["vni", n] if n.parse::<u32>().is_ok_and(|n| (1..=16_777_214).contains(&n)) => Ok(()),
        ["vni", ..] => Err("vni <1-16777214>".into()),
        ["source" | "remote", a] if a.parse::<std::net::IpAddr>().is_ok() => Ok(()),
        ["source" | "remote", ..] => Err(format!("{} takes an address", w[0])),
        ["interface", _] => Ok(()),
        ["mac-limit", n] if n.parse::<u32>().is_ok_and(|n| (1..=65_536).contains(&n)) => Ok(()),
        ["mac-limit", ..] => Err("mac-limit <1-65536>".into()),
        _ => Err(format!("unknown command: {line}")),
    }
}

fn value<'a>(lines: &'a [String], key: &str) -> Vec<&'a str> {
    lines.iter().filter_map(|l| l.trim().strip_prefix(key)?.strip_prefix(' ')).map(str::trim).collect()
}

/// A counter that stays the same for one far end: the tunnel's packets since it was made.
fn packets(address: &str, salt: u64) -> u64 {
    let h = address.bytes().fold(1469598103934665603u64 ^ salt, |h, b| (h ^ u64::from(b)).wrapping_mul(1099511628211));
    10_000 + h % 900_000
}

pub fn list(c: &Config) -> ListSegmentsResponse {
    let segments = c
        .blocks_starting(HEAD)
        .into_iter()
        .filter_map(|b| {
            let name = b.path[0].strip_prefix(HEAD)?.trim().to_string();
            let vni = value(&b.lines, "vni").first().and_then(|v| v.parse().ok()).unwrap_or(0);
            let source = value(&b.lines, "source").first().map(|s| s.to_string()).unwrap_or_default();
            let mac_limit = value(&b.lines, "mac-limit").first().and_then(|v| v.parse().ok()).unwrap_or(MAC_LIMIT);
            let in_dataplane = vni != 0;
            let ports = value(&b.lines, "interface")
                .into_iter()
                .map(|i| SegmentPort { interface: i.to_string(), in_dataplane: in_dataplane && c.iface(i).is_some() })
                .collect();
            let remotes = value(&b.lines, "remote")
                .into_iter()
                .map(|a| {
                    let up = in_dataplane && !source.is_empty();
                    SegmentRemote {
                        address: a.to_string(),
                        in_dataplane: up,
                        rx_packets: if up { packets(a, 1) } else { 0 },
                        tx_packets: if up { packets(a, 2) } else { 0 },
                    }
                })
                .collect();
            Some(Segment { name, vni, source, mac_limit, in_dataplane, ports, remotes })
        })
        .collect();
    ListSegmentsResponse { segments, unreadable: false }
}

/// The MACs heard: one host behind each port and each far end the dataplane holds.
pub fn macs(c: &Config, name: &str) -> ListSegmentMacsResponse {
    let Some(s) = list(c).segments.into_iter().find(|s| s.name == name) else {
        return ListSegmentMacsResponse { found: false, ..Default::default() };
    };
    let mut n = 0u8;
    let mut mac = || {
        n += 1;
        format!("00:00:5e:00:53:{n:02x}")
    };
    let mut macs = Vec::new();
    for p in s.ports.iter().filter(|p| p.in_dataplane) {
        macs.push(SegmentMac { mac: mac(), interface: p.interface.clone(), remote: String::new() });
    }
    for r in s.remotes.iter().filter(|r| r.in_dataplane) {
        macs.push(SegmentMac { mac: mac(), interface: String::new(), remote: r.address.clone() });
    }
    ListSegmentMacsResponse { macs, found: true, unreadable: false }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn a_segment_reads_its_ports_far_ends_and_what_the_dataplane_holds() {
        let mut c = Config::seed("x");
        assert!(list(&c).segments.is_empty());
        c.edit(&p(&["segment office"]), &p(&["vni 100", "source 192.0.2.1", "remote 198.51.100.2", "interface lan0", "interface nope0"])).ok().unwrap();
        let s = &list(&c).segments[0];
        assert_eq!((s.name.as_str(), s.vni, s.mac_limit, s.in_dataplane), ("office", 100, 4096, true));
        assert!(s.ports[0].in_dataplane && !s.ports[1].in_dataplane);
        assert!(s.remotes[0].in_dataplane && s.remotes[0].rx_packets > 0);
        let m = macs(&c, "office");
        assert!(m.found && m.macs.len() == 2 && m.macs[0].interface == "lan0" && m.macs[1].remote == "198.51.100.2");
        assert!(!macs(&c, "elsewhere").found);
    }

    #[test]
    fn a_far_end_without_a_source_is_not_in_the_dataplane() {
        let mut c = Config::seed("x");
        c.edit(&p(&["segment lab"]), &p(&["vni 7", "remote 2001:db8::2", "mac-limit 128"])).ok().unwrap();
        let s = &list(&c).segments[0];
        assert_eq!(s.mac_limit, 128);
        assert!(!s.remotes[0].in_dataplane && s.remotes[0].tx_packets == 0);
    }

    #[test]
    fn the_statements_are_checked() {
        assert!(check_line("vni 16777214").is_ok() && check_line("vni 0").is_err());
        assert!(check_line("remote 203.0.113.1").is_ok() && check_line("remote far").is_err());
        assert!(check_line("no interface lan0").is_ok() && check_line("mac-limit 65537").is_err());
        assert!(check_line("bridge on").is_err());
    }
}
