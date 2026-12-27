//! `show mpls ldp ...`, `show mpls table` (GetMpls, 0.162.2, prismarouting #741) and `show mpls
//! traffic-eng tunnel` (ListRsvpTunnels, 0.162.1, prismarouting #740), drawn from the mock's
//! configuration (#164). With no `mpls ldp` block, ldpd is silent: `ldp_unreadable`, not "no
//! neighbour". Documentation addresses only.

use prisma_proto::v1::{GetMplsResponse, LdpBinding, LdpDiscovery, LdpNeighbor, ListRsvpTunnelsResponse, MplsLabel, RsvpLsp};

use crate::config::Config;

pub fn mpls_enabled() -> bool {
    cfg!(test) || crate::operational::release_at_least((0, 162, 2))
}

pub fn rsvp_enabled() -> bool {
    cfg!(test) || crate::operational::release_at_least((0, 162, 1))
}

/// The interfaces `mpls` is on, which LDP discovers neighbours by.
fn mpls_interfaces(c: &Config) -> Vec<String> {
    c.interfaces.iter().filter(|i| i.extra.iter().any(|l| l == "mpls")).map(|i| i.name.clone()).collect()
}

pub fn get_mpls(c: &Config) -> GetMplsResponse {
    let ldp = !c.blocks_starting("mpls ldp").is_empty();
    let ifs = mpls_interfaces(c);
    let mut r = GetMplsResponse { ldp_unreadable: !ldp, ..Default::default() };
    if ldp {
        let on = ifs.first().cloned().unwrap_or_else(|| "lan0".into());
        r.ldp_neighbors.push(LdpNeighbor {
            family: "ipv4".into(),
            id: "192.0.2.2".into(),
            state: "OPERATIONAL".into(),
            address: "192.0.2.2".into(),
            uptime: "01:12:40".into(),
        });
        r.ldp_discovery.push(LdpDiscovery { family: "ipv4".into(), id: "192.0.2.2".into(), kind: "Link".into(), interface: on, holdtime: 15 });
        let b = |prefix: &str, neighbor: &str, local: &str, remote: &str, in_use: bool| LdpBinding {
            family: "ipv4".into(),
            prefix: prefix.into(),
            neighbor: neighbor.into(),
            local_label: local.into(),
            remote_label: remote.into(),
            in_use,
        };
        r.ldp_bindings = vec![
            b("192.0.2.1/32", "0.0.0.0", "imp-null", "-", false),
            b("192.0.2.2/32", "192.0.2.2", "16", "imp-null", true),
            b("198.51.100.0/24", "192.0.2.2", "17", "18", true),
        ];
        r.labels.push(MplsLabel { label: 16, protocol: "LDP".into(), nexthop: "192.0.2.2".into(), interface: r.ldp_discovery[0].interface.clone(), out_labels: vec![], installed: true });
        r.labels.push(MplsLabel { label: 17, protocol: "LDP".into(), nexthop: "192.0.2.2".into(), interface: r.ldp_discovery[0].interface.clone(), out_labels: vec![18], installed: true });
    }
    r
}

pub fn list_rsvp(c: &Config) -> ListRsvpTunnelsResponse {
    let mut lsps: Vec<RsvpLsp> = c
        .blocks_starting("mpls traffic-eng tunnel ")
        .into_iter()
        .filter_map(|b| {
            let name = b.path[0].strip_prefix("mpls traffic-eng tunnel ")?.trim().to_string();
            let destination = b.lines.iter().find_map(|l| l.strip_prefix("destination ")).map(|d| d.trim().to_string())?;
            Some(RsvpLsp {
                name,
                role: "ingress".into(),
                state: "up".into(),
                destination,
                head: "192.0.2.1".into(),
                label_in: 0,
                label_out: 1000,
                previous_hop: String::new(),
                next_hop: "192.0.2.2".into(),
                device: mpls_interfaces(c).first().cloned().unwrap_or_else(|| "lan0".into()),
            })
        })
        .collect();
    // Once RSVP-TE runs here (a tunnel configured), a neighbour's tunnel crosses the box too.
    if !lsps.is_empty() {
        lsps.push(RsvpLsp {
            name: String::new(),
            role: "transit".into(),
            state: "up".into(),
            destination: "203.0.113.9".into(),
            head: "198.51.100.7".into(),
            label_in: 1001,
            label_out: 3,
            previous_hop: "198.51.100.7".into(),
            next_hop: "203.0.113.9".into(),
            device: "wan0".into(),
        });
    }
    ListRsvpTunnelsResponse { lsps }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn ldp_is_silent_until_configured_then_reads_rows() {
        let mut c = Config::seed("x");
        let r = get_mpls(&c);
        assert!(r.ldp_unreadable && r.ldp_neighbors.is_empty() && !r.labels_unreadable);
        c.edit(&p(&["mpls ldp"]), &p(&["router-id 192.0.2.1"])).ok().unwrap();
        let r = get_mpls(&c);
        assert!(!r.ldp_unreadable);
        assert_eq!(r.ldp_neighbors[0].state, "OPERATIONAL");
        assert_eq!(r.ldp_bindings[0].local_label, "imp-null");
        assert_eq!(r.labels[1].out_labels, [18]);
    }

    #[test]
    fn a_tunnel_with_a_destination_is_an_ingress_lsp() {
        let mut c = Config::seed("x");
        assert!(list_rsvp(&c).lsps.is_empty());
        c.edit(&p(&["mpls traffic-eng tunnel to-pe2"]), &p(&["destination 203.0.113.2"])).ok().unwrap();
        let l = list_rsvp(&c).lsps;
        assert_eq!((l[0].name.as_str(), l[0].role.as_str(), l[0].destination.as_str()), ("to-pe2", "ingress", "203.0.113.2"));
        assert_eq!(l[1].role, "transit");
    }
}
