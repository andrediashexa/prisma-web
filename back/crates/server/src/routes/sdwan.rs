//! The SD-WAN map of the fleet (#108): each Prisma knows its own tunnels only; prisma-web reaches
//! every registered box and joins the two ends of each tunnel. Nodes are the routers the user can
//! see (hub, branch, or no tunnel at all) and the far ends that are not registered; edges are the
//! tunnels, with both ends when joined, their measured quality and the BGP sessions over them.
//!
//! Two ends are joined by their overlay first - the same /30, /31, /126 or /127, a different host -
//! because it survives NAT; then by their underlay, one's destination being the other's source.
//! Each tunnel is joined once at most. A box is asked at most every 3 s, whatever the number of
//! pages open.
//!
//! Each side also carries the steering rules (Prisma 0.157.4, #110) whose `via` is its tunnel.

use std::collections::{BTreeSet, HashMap};
use std::net::IpAddr;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use axum::extract::State;
use axum::Json;
use prisma_proto::v1::*;
use serde::Serialize;
use uuid::Uuid;

use crate::access;
use crate::auth::CurrentUser;
use crate::error::AppResult;
use crate::grpc::req;
use crate::AppState;

const FRESH: Duration = Duration::from_secs(3);
const ASK_TIMEOUT: Duration = Duration::from_secs(4);

/// What one box answered: its tunnels (None before Prisma 0.156.10), its BGP sessions and its
/// steering rules (none before Prisma 0.157.4).
#[derive(Clone, Default)]
pub struct Reading {
    pub tunnels: Option<Vec<Tunnel>>,
    pub bgp: Vec<BgpNeighbor>,
    pub steering: Vec<SteeringRule>,
    /// Why the box could not read its prober's state for the rules; "" when it could.
    pub steering_unreadable: String,
    pub error: Option<String>,
}

#[derive(Default)]
pub struct ReadingCache(Mutex<HashMap<Uuid, (Instant, Reading)>>);

/// A router as the map needs it.
pub struct RouterInput {
    pub id: Uuid,
    pub name: String,
    pub hostname: String,
    pub release: String,
    pub online: bool,
    pub reading: Reading,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Node {
    pub id: String,
    /// "router" or "external".
    pub kind: &'static str,
    pub name: String,
    pub hostname: String,
    pub release: String,
    pub online: bool,
    /// "hub", "branch", "none" (a router with no tunnel) or "external".
    pub role: &'static str,
    pub tunnels: usize,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Session {
    pub peer: String,
    pub state: String,
    pub remote_as: u32,
    pub dynamic: bool,
    pub uptime_seconds: u64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Side {
    pub node: String,
    pub tunnel: Tunnel,
    /// The BGP sessions whose peer is on this tunnel's overlay.
    pub bgp: Vec<Session>,
    /// The box's steering rules that send traffic over this tunnel.
    pub steering: Vec<SteeringRule>,
    /// Why their state could not be read; "" when it was, or when there are none.
    pub steering_unreadable: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Edge {
    pub id: String,
    pub a: Side,
    pub b: Option<Side>,
    /// The external node at the far end, when the far end is not a registered router.
    pub external: Option<String>,
    /// "overlay", "underlay", or "" when not joined.
    pub joined_by: &'static str,
    /// "good", "demoted", "down" or "unmeasured", the worse side's.
    pub status: &'static str,
}

#[derive(Debug, Clone, Serialize, PartialEq, Default)]
pub struct Topology {
    pub nodes: Vec<Node>,
    pub edges: Vec<Edge>,
}

/// An interface address: (network, length, host, family bits).
fn cidr(a: &str) -> Option<(u128, u32, u128, u32)> {
    let (ip, len) = a.split_once('/')?;
    let ip: IpAddr = ip.parse().ok()?;
    let len: u32 = len.parse().ok()?;
    let (n, bits) = match ip {
        IpAddr::V4(v) => (u128::from(u32::from(v)), 32),
        IpAddr::V6(v) => (u128::from(v), 128),
    };
    if len > bits {
        return None;
    }
    let host_bits = bits - len;
    let net = if host_bits >= 128 { 0 } else { n >> host_bits << host_bits };
    Some((net, len, n, bits))
}

/// Two tunnels on the same point-to-point overlay: /30, /31, /126 or /127, different hosts.
fn same_overlay(a: &Tunnel, b: &Tunnel) -> bool {
    a.addresses.iter().filter_map(|x| cidr(x)).any(|(net, len, host, bits)| {
        bits - len <= 2
            && b.addresses.iter().filter_map(|y| cidr(y)).any(|(net2, len2, host2, bits2)| bits == bits2 && len == len2 && net == net2 && host != host2)
    })
}

/// One's destination is the other's source, and the other's destination, when it has one, is the
/// first's source.
fn same_underlay(a: &Tunnel, b: &Tunnel) -> bool {
    !a.destination.is_empty() && a.destination == b.source && (b.destination.is_empty() || b.destination == a.source)
}

/// Is `peer` on one of the tunnel's own subnets, and not the tunnel's own address?
fn over(t: &Tunnel, peer: &str) -> bool {
    let Ok(p) = peer.parse::<IpAddr>() else { return false };
    let (pn, pbits) = match p {
        IpAddr::V4(v) => (u128::from(u32::from(v)), 32),
        IpAddr::V6(v) => (u128::from(v), 128),
    };
    t.addresses.iter().filter_map(|a| cidr(a)).any(|(net, len, host, bits)| {
        let hb = bits - len;
        bits == pbits && pn != host && (if hb >= 128 { 0 } else { pn >> hb << hb }) == net
    })
}

fn sessions(t: &Tunnel, bgp: &[BgpNeighbor]) -> Vec<Session> {
    bgp.iter()
        .filter(|n| over(t, &n.peer))
        .map(|n| Session { peer: n.peer.clone(), state: n.state.clone(), remote_as: n.remote_as, dynamic: n.dynamic, uptime_seconds: n.uptime_seconds })
        .collect()
}

/// Where a tunnel no registered router answers goes: its destination, or the WireGuard peer's
/// endpoint; with neither, a peer that has not come (a hub waiting for its branches).
fn far_end(router: Uuid, t: &Tunnel) -> (String, String) {
    if !t.destination.is_empty() {
        return (format!("ext:{}", t.destination), t.destination.clone());
    }
    let endpoint = t.peer_endpoint.trim_start_matches('[').rsplit_once(':').map(|(h, _)| h.trim_end_matches(']').to_string()).unwrap_or_default();
    if !endpoint.is_empty() {
        return (format!("ext:{endpoint}"), endpoint);
    }
    (format!("ext:{router}/{}", t.name), "any peer that authenticates".into())
}

fn side_status(t: &Tunnel) -> &'static str {
    if t.state != "up" {
        "down"
    } else {
        match t.quality_state.as_str() {
            "demoted" => "demoted",
            "good" => "good",
            _ => "unmeasured",
        }
    }
}

/// The worse of two sides: down, demoted, good, then not measured.
fn worse(a: &'static str, b: &'static str) -> &'static str {
    let rank = |s: &str| match s {
        "down" => 0,
        "demoted" => 1,
        "good" => 2,
        _ => 3,
    };
    if rank(a) <= rank(b) { a } else { b }
}

/// The map from what each router answered.
pub fn build(routers: &[RouterInput]) -> Topology {
    // Every tunnel, by (router index, tunnel index).
    let all: Vec<(usize, usize)> = routers
        .iter()
        .enumerate()
        .flat_map(|(r, x)| (0..x.reading.tunnels.as_ref().map_or(0, Vec::len)).map(move |t| (r, t)))
        .collect();
    let tun = |(r, t): (usize, usize)| &routers[r].reading.tunnels.as_ref().expect("listed")[t];
    let mut partner: HashMap<(usize, usize), ((usize, usize), &'static str)> = HashMap::new();
    for (how, test) in [("overlay", same_overlay as fn(&Tunnel, &Tunnel) -> bool), ("underlay", same_underlay)] {
        for &a in &all {
            if partner.contains_key(&a) {
                continue;
            }
            let found = all.iter().copied().find(|&b| b.0 != a.0 && !partner.contains_key(&b) && test(tun(a), tun(b)));
            if let Some(b) = found {
                partner.insert(a, (b, how));
                partner.insert(b, (a, how));
            }
        }
    }

    let mut edges = vec![];
    let mut externals: Vec<Node> = vec![];
    let mut far: Vec<BTreeSet<String>> = vec![BTreeSet::new(); routers.len()];
    let side = |(r, t): (usize, usize)| {
        let (tunnel, reading) = (tun((r, t)), &routers[r].reading);
        let steering: Vec<SteeringRule> = reading.steering.iter().filter(|s| s.via == tunnel.name).cloned().collect();
        let steering_unreadable = if steering.is_empty() { String::new() } else { reading.steering_unreadable.clone() };
        Side { node: routers[r].id.to_string(), tunnel: tunnel.clone(), bgp: sessions(tunnel, &reading.bgp), steering, steering_unreadable }
    };
    for &a in &all {
        match partner.get(&a) {
            Some(&(b, _)) if b < a => continue,
            Some(&(b, how)) => {
                far[a.0].insert(routers[b.0].id.to_string());
                far[b.0].insert(routers[a.0].id.to_string());
                let (sa, sb) = (side(a), side(b));
                edges.push(Edge {
                    id: format!("{}/{}~{}/{}", sa.node, sa.tunnel.name, sb.node, sb.tunnel.name),
                    status: worse(side_status(&sa.tunnel), side_status(&sb.tunnel)),
                    a: sa,
                    b: Some(sb),
                    external: None,
                    joined_by: how,
                });
            }
            None => {
                let s = side(a);
                let (id, name) = far_end(routers[a.0].id, &s.tunnel);
                far[a.0].insert(id.clone());
                if !externals.iter().any(|n| n.id == id) {
                    externals.push(Node { id: id.clone(), kind: "external", name, hostname: String::new(), release: String::new(), online: true, role: "external", tunnels: 0, error: None });
                }
                if let Some(n) = externals.iter_mut().find(|n| n.id == id) {
                    n.tunnels += 1;
                }
                edges.push(Edge { id: format!("{}/{}", s.node, s.tunnel.name), status: side_status(&s.tunnel), a: s, b: None, external: Some(id), joined_by: "" });
            }
        }
    }

    let mut nodes: Vec<Node> = routers
        .iter()
        .enumerate()
        .map(|(i, r)| {
            let tunnels = r.reading.tunnels.as_ref().map_or(0, Vec::len);
            let waits = r.reading.tunnels.iter().flatten().any(|t| t.destination.is_empty() && t.peer_endpoint.is_empty());
            let ranges = r.reading.bgp.iter().any(|n| n.dynamic);
            let role = if tunnels == 0 {
                "none"
            } else if ranges || waits || far[i].len() >= 2 {
                "hub"
            } else {
                "branch"
            };
            Node { id: r.id.to_string(), kind: "router", name: r.name.clone(), hostname: r.hostname.clone(), release: r.release.clone(), online: r.online, role, tunnels, error: r.reading.error.clone() }
        })
        .collect();
    nodes.extend(externals);
    Topology { nodes, edges }
}

/// What a box answers now, or within the last 3 s.
async fn read(st: &AppState, id: Uuid) -> Reading {
    if let Some((at, r)) = st.sdwan.0.lock().unwrap().get(&id) {
        if at.elapsed() < FRESH {
            return r.clone();
        }
    }
    let reading = match st.routers.get(id).await {
        Err(e) => Reading { error: Some(e.to_string()), ..Default::default() },
        Ok(h) => {
            let mut ops = h.ops();
            let tunnels = tokio::time::timeout(ASK_TIMEOUT, ops.list_tunnels(req(ListTunnelsRequest::default()))).await;
            let bgp = tokio::time::timeout(ASK_TIMEOUT, ops.list_bgp_neighbors(req(ListBgpNeighborsRequest {}))).await;
            let steering = match tunnels {
                Ok(Ok(_)) => tokio::time::timeout(ASK_TIMEOUT, ops.list_steering_rules(req(ListSteeringRulesRequest {}))).await.ok().and_then(Result::ok).map(|r| r.into_inner()),
                _ => None,
            };
            let (tunnels, error) = match tunnels {
                Ok(Ok(r)) => (Some(r.into_inner().tunnels), None),
                // A box before 0.156.10 has no tunnels: not an error.
                Ok(Err(s)) if s.code() == tonic::Code::Unimplemented => (None, None),
                Ok(Err(s)) => (None, Some(crate::grpc::describe(&s))),
                Err(_) => (None, Some("the router did not answer in time".into())),
            };
            let bgp = match bgp {
                Ok(Ok(r)) => r.into_inner().neighbors,
                _ => vec![],
            };
            // Before 0.157.4, or a read that failed: no rules, the map stands.
            let steering = steering.unwrap_or_default();
            Reading { tunnels, bgp, steering: steering.rules, steering_unreadable: steering.unreadable, error }
        }
    };
    st.sdwan.0.lock().unwrap().insert(id, (Instant::now(), reading.clone()));
    reading
}

/// `GET /api/sdwan/topology`: the map of the routers the user can see.
pub async fn topology(State(st): State<AppState>, user: CurrentUser) -> AppResult<Json<Topology>> {
    let grants = access::grants(&st.db, user.id).await?;
    let mut fleet = st.routers.fleet_status().await?;
    fleet.retain(|r| access::resolve(user.global_role, grants.get(&r.id).map(String::as_str)).is_some());
    let mut tasks = tokio::task::JoinSet::new();
    for r in &fleet {
        let (st, id) = (st.clone(), r.id);
        tasks.spawn(async move { (id, read(&st, id).await) });
    }
    let mut readings = HashMap::new();
    while let Some(Ok((id, r))) = tasks.join_next().await {
        readings.insert(id, r);
    }
    let inputs: Vec<RouterInput> = fleet
        .into_iter()
        .map(|r| RouterInput {
            id: r.id,
            name: r.name,
            hostname: r.version.as_ref().map(|v| v.hostname.clone()).unwrap_or_default(),
            release: r.version.as_ref().map(|v| v.release.clone()).unwrap_or_default(),
            online: r.online,
            reading: readings.remove(&r.id).unwrap_or(Reading { error: r.error, ..Default::default() }),
        })
        .collect();
    Ok(Json(build(&inputs)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn t(name: &str, src: &str, dst: &str, addr: &str, quality: &str) -> Tunnel {
        Tunnel { name: name.into(), mode: "gre".into(), source: src.into(), destination: dst.into(), addresses: vec![addr.into()], state: "up".into(), quality_state: quality.into(), ..Default::default() }
    }

    fn router(n: u128, name: &str, tunnels: Vec<Tunnel>, bgp: Vec<BgpNeighbor>) -> RouterInput {
        RouterInput { id: Uuid::from_u128(n), name: name.into(), hostname: name.into(), release: "0.157.3".into(), online: true, reading: Reading { tunnels: Some(tunnels), bgp, ..Default::default() } }
    }

    #[test]
    fn the_two_ends_of_a_tunnel_are_joined_overlay_first_and_once() {
        let hub = router(1, "hub", vec![t("tun0", "203.0.113.10", "198.51.100.9", "172.16.255.1/30", "good"), t("tun2", "203.0.113.10", "198.51.100.30", "172.16.255.9/30", "demoted")], vec![]);
        // Behind NAT: the branch's source is not what the hub dials, but the overlay /30 is shared.
        let branch = router(2, "branch", vec![t("tun0", "10.0.0.2", "203.0.113.10", "172.16.255.2/30", "demoted")], vec![BgpNeighbor { peer: "172.16.255.1".into(), state: "Established".into(), remote_as: 65000, ..Default::default() }]);
        // The same box registered twice: its tunnels match nothing new.
        let copy = router(3, "hub again", vec![t("tun0", "203.0.113.10", "198.51.100.9", "172.16.255.1/30", "good")], vec![]);
        let g = build(&[hub, branch, copy]);
        let joined: Vec<&Edge> = g.edges.iter().filter(|e| e.b.is_some()).collect();
        assert_eq!(joined.len(), 1, "joined once: {:?}", g.edges.iter().map(|e| &e.id).collect::<Vec<_>>());
        let e = joined[0];
        assert_eq!((e.joined_by, e.status, e.a.tunnel.name.as_str()), ("overlay", "demoted", "tun0"), "the worse side's state");
        assert_eq!(e.b.as_ref().unwrap().bgp, [Session { peer: "172.16.255.1".into(), state: "Established".into(), remote_as: 65000, dynamic: false, uptime_seconds: 0 }]);
        let ext = g.edges.iter().find(|e| e.a.tunnel.name == "tun2").unwrap();
        assert_eq!((ext.external.as_deref(), ext.status), (Some("ext:198.51.100.30"), "demoted"));
        let role = |id: u128| g.nodes.iter().find(|n| n.id == Uuid::from_u128(id).to_string()).unwrap().role;
        assert_eq!((role(1), role(2), role(3)), ("hub", "branch", "branch"));
        assert!(g.nodes.iter().any(|n| n.kind == "external" && n.name == "198.51.100.30" && n.tunnels == 1));
    }

    #[test]
    fn the_underlay_joins_what_has_no_shared_overlay() {
        let a = router(1, "a", vec![t("tun0", "192.0.2.1", "192.0.2.2", "10.9.0.1/24", "")], vec![]);
        let b = router(2, "b", vec![t("tun5", "192.0.2.2", "192.0.2.1", "10.9.0.2/24", "")], vec![]);
        let g = build(&[a, b]);
        assert_eq!(g.edges.len(), 1);
        assert_eq!((g.edges[0].joined_by, g.edges[0].status), ("underlay", "unmeasured"));
        let mut down = t("tun0", "192.0.2.1", "192.0.2.2", "10.9.0.1/24", "good");
        down.state = "down".into();
        let g = build(&[router(1, "a", vec![down], vec![]), router(2, "b", vec![t("tun5", "192.0.2.2", "192.0.2.1", "10.9.0.2/24", "good")], vec![])]);
        assert_eq!(g.edges[0].status, "down");
    }

    #[test]
    fn a_hub_waits_for_any_peer_and_a_router_without_tunnels_is_apart() {
        let mut waiting = t("tun3", "203.0.113.10", "", "172.16.0.1/24", "");
        waiting.mode = "ipsec".into();
        let hub = router(1, "hub", vec![waiting], vec![]);
        let mut old = router(2, "old box", vec![], vec![]);
        old.reading.tunnels = None;
        let mut gone = router(3, "gone", vec![], vec![]);
        gone.online = false;
        gone.reading = Reading { error: Some("the router did not answer in time".into()), ..Default::default() };
        let g = build(&[hub, old, gone]);
        let n = |id: u128| g.nodes.iter().find(|n| n.id == Uuid::from_u128(id).to_string()).unwrap().clone();
        assert_eq!(n(1).role, "hub");
        assert_eq!((n(2).role, n(3).role, n(3).online), ("none", "none", false));
        assert_eq!(n(3).error.as_deref(), Some("the router did not answer in time"));
        assert!(g.nodes.iter().any(|x| x.name == "any peer that authenticates"));
    }

    fn names(s: &Side) -> Vec<(&str, &str)> {
        s.steering.iter().map(|r| (r.name.as_str(), r.state.as_str())).collect()
    }

    #[test]
    fn a_steering_rule_is_on_the_side_whose_tunnel_it_names() {
        let rule = |name: &str, via: &str, state: &str| SteeringRule { name: name.into(), via: via.into(), dscp: "ef".into(), state: state.into(), packets: -1, ..Default::default() };
        let mut hub = router(1, "hub", vec![t("tun1", "203.0.113.10", "198.51.100.9", "172.16.255.1/30", "good"), t("tun2", "203.0.113.10", "198.51.100.30", "172.16.255.9/30", "demoted")], vec![]);
        hub.reading.steering = vec![rule("BRANCH-NET", "tun1", "steering"), rule("VOICE", "tun2", "fallen back"), rule("GONE", "tun9", "not applied")];
        let branch = router(2, "branch", vec![t("tun0", "198.51.100.9", "203.0.113.10", "172.16.255.2/30", "good")], vec![]);
        let g = build(&[hub, branch]);
        let joined = g.edges.iter().find(|e| e.b.is_some()).unwrap();
        let (h, b) = if joined.a.tunnel.name == "tun1" { (&joined.a, joined.b.as_ref().unwrap()) } else { (joined.b.as_ref().unwrap(), &joined.a) };
        assert_eq!((names(h), names(b)), (vec![("BRANCH-NET", "steering")], vec![]), "on the hub's end only");
        let ext = g.edges.iter().find(|e| e.a.tunnel.name == "tun2").unwrap();
        assert_eq!(names(&ext.a), [("VOICE", "fallen back")]);
        assert!(g.edges.iter().all(|e| !names(&e.a).contains(&("GONE", "not applied"))), "a rule over no tunnel of the map is on no edge");

        let mut blind = router(1, "hub", vec![t("tun1", "", "", "172.16.255.1/30", "")], vec![]);
        blind.reading.steering = vec![rule("BRANCH-NET", "tun1", "")];
        blind.reading.steering_unreadable = "the path prober is not running".into();
        let g = build(&[blind, router(3, "bare", vec![t("tun0", "", "", "10.0.0.1/30", "")], vec![])]);
        let unreadable: Vec<&str> = g.edges.iter().map(|e| e.a.steering_unreadable.as_str()).collect();
        assert!(unreadable.contains(&"the path prober is not running") && unreadable.contains(&""), "said where a rule is, not elsewhere: {unreadable:?}");
    }

    #[test]
    fn overlay_subnets() {
        let a = t("x", "", "", "2001:db8::1/127", "");
        let b = t("y", "", "", "2001:db8::/127", "");
        assert!(same_overlay(&a, &b));
        assert!(!same_overlay(&a, &a), "the same host is the same end");
        assert!(!same_overlay(&t("x", "", "", "10.0.0.1/24", ""), &t("y", "", "", "10.0.0.2/24", "")), "a /24 is not point to point");
        assert!(over(&t("x", "", "", "10.0.0.1/24", ""), "10.0.0.9") && !over(&t("x", "", "", "10.0.0.1/24", ""), "10.0.0.1"));
    }
}
