//! Everything about one BGP session (#118). The Prisma types the summary (`ListBgpNeighbors`);
//! "per-neighbor detail beyond the summary is text" (its coverage map), so this reads FRR's
//! `show bgp neighbor <peer>` through `Show`, a fixed read run for any account that can see the
//! router, and parses its layout into fields. The text goes too, masked, as does the neighbor's
//! part of the running configuration.

use std::collections::HashMap;

use axum::extract::{Path, Query, State};
use axum::Json;
use prisma_proto::v1::*;
use serde::Serialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::auth::CurrentUser;
use crate::error::{AppError, AppResult};
use crate::grpc::{self, req};
use crate::AppState;

/// A peer is an address, or the interface of an unnumbered session: nothing else reaches the box.
pub fn peer_of(q: &HashMap<String, String>) -> Result<String, AppError> {
    let p = q.get("peer").map(|p| p.trim()).unwrap_or_default();
    let name_ok = !p.is_empty() && p.len() <= 32 && p.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '/'));
    if p.parse::<std::net::IpAddr>().is_ok() || (name_ok && p.chars().next().is_some_and(|c| c.is_ascii_alphabetic())) {
        Ok(p.to_string())
    } else {
        Err(AppError::BadRequest(format!("'{p}' is not a BGP peer: an address or an interface name")))
    }
}

#[derive(Serialize, Default, Debug, PartialEq)]
pub struct Counted {
    pub name: String,
    pub value: String,
}

#[derive(Serialize, Default, Debug, PartialEq)]
pub struct Messages {
    pub kind: String,
    pub sent: u64,
    pub received: u64,
}

#[derive(Serialize, Default, Debug, PartialEq)]
pub struct Family {
    pub name: String,
    pub accepted: Option<u64>,
    pub sent: Option<u64>,
    /// The block's other lines, as FRR says them (update group, policies, ...).
    pub lines: Vec<String>,
}

/// FRR's `show bgp neighbor <peer>`, as fields. What a line does not say stays empty.
#[derive(Serialize, Default, Debug, PartialEq)]
pub struct Detail {
    pub peer: String,
    pub remote_as: Option<u64>,
    pub local_as: Option<u64>,
    /// "internal" or "external".
    pub link: String,
    pub description: String,
    pub bgp_version: Option<u32>,
    pub remote_router_id: String,
    pub local_router_id: String,
    pub state: String,
    /// "up for 16:37:32", or how long it has been down.
    pub state_for: String,
    pub last_read: String,
    pub last_write: String,
    pub hold_time: Option<u32>,
    pub keepalive: Option<u32>,
    pub configured_hold_time: Option<u32>,
    pub configured_keepalive: Option<u32>,
    pub capabilities: Vec<Counted>,
    pub graceful_restart: Vec<Counted>,
    pub messages: Vec<Messages>,
    pub prefix_statistics: Vec<Counted>,
    pub families: Vec<Family>,
    pub connections_established: Option<u64>,
    pub connections_dropped: Option<u64>,
    pub last_reset: String,
    pub local_host: String,
    pub local_port: Option<u32>,
    pub foreign_host: String,
    pub foreign_port: Option<u32>,
    pub nexthop: String,
    pub nexthop_global: String,
    pub nexthop_local: String,
    pub connection: String,
    pub connect_retry_seconds: Option<u32>,
    pub round_trip_ms: Option<u32>,
}

fn num<T: std::str::FromStr>(s: &str) -> Option<T> {
    s.trim().trim_end_matches(',').parse().ok()
}

/// The word after `key` in `line`: `after("remote AS 64496, local", "remote AS")` is "64496".
fn after<'a>(line: &'a str, key: &str) -> Option<&'a str> {
    let i = line.find(key)? + key.len();
    line[i..].split_whitespace().next().map(|w| w.trim_end_matches(','))
}

fn indent(l: &str) -> usize {
    l.len() - l.trim_start().len()
}

pub fn parse(text: &str) -> Detail {
    let mut d = Detail::default();
    #[derive(PartialEq)]
    enum Sec {
        None,
        Caps,
        Gr,
        Msgs,
        Prefix,
        Family,
    }
    let mut sec = Sec::None;
    for raw in text.lines() {
        let l = raw.trim();
        if l.is_empty() {
            continue;
        }
        let ind = indent(raw);
        // A section ends where a line comes back to its header's depth.
        if matches!(sec, Sec::Caps | Sec::Gr | Sec::Msgs | Sec::Prefix) && ind <= 2 {
            sec = Sec::None;
        }
        if sec == Sec::Family && ind == 0 {
            sec = Sec::None;
        }
        if let Some(rest) = l.strip_prefix("BGP neighbor is ") {
            d.peer = rest.split(',').next().unwrap_or_default().trim().to_string();
            d.remote_as = after(l, "remote AS").and_then(num);
            d.local_as = after(l, "local AS").and_then(num);
            d.link = if l.contains("internal link") { "internal".into() } else if l.contains("external link") { "external".into() } else { String::new() };
            continue;
        }
        match sec {
            Sec::Caps => {
                if let Some((k, v)) = l.split_once(':') {
                    if ind <= 4 {
                        d.capabilities.push(Counted { name: k.trim().into(), value: v.trim().into() });
                    } else if let Some(last) = d.capabilities.last_mut() {
                        let sep = if last.value.is_empty() { "" } else { "; " };
                        last.value = format!("{}{sep}{}: {}", last.value, k.trim(), v.trim());
                    }
                }
                continue;
            }
            Sec::Gr => {
                if let Some((k, v)) = l.split_once(':') {
                    if !v.trim().is_empty() {
                        d.graceful_restart.push(Counted { name: k.trim().into(), value: v.trim().into() });
                    }
                }
                continue;
            }
            Sec::Msgs => {
                if let Some((k, v)) = l.split_once(':') {
                    let n: Vec<u64> = v.split_whitespace().filter_map(num).collect();
                    if n.len() == 2 {
                        d.messages.push(Messages { kind: k.trim().into(), sent: n[0], received: n[1] });
                    }
                }
                continue;
            }
            Sec::Prefix => {
                if let Some((k, v)) = l.split_once(':') {
                    d.prefix_statistics.push(Counted { name: k.trim().into(), value: v.trim().into() });
                }
                continue;
            }
            Sec::Family => {
                let f = d.families.last_mut().expect("a family section has its family");
                if l.contains(" accepted") && (l.contains("sent prefixes") || l.contains("accepted prefixes")) {
                    f.accepted = l.split_whitespace().next().and_then(num);
                    f.sent = l.split(',').find(|p| p.contains("sent prefixes")).and_then(|p| p.split_whitespace().next()).and_then(num);
                } else if let Some(rest) = l.strip_prefix("Connections established ") {
                    d.connections_established = rest.split(';').next().and_then(num);
                    d.connections_dropped = after(l, "dropped").and_then(num);
                } else if let Some(rest) = l.strip_prefix("Last reset ") {
                    d.last_reset = rest.split_whitespace().collect::<Vec<_>>().join(" ");
                } else {
                    f.lines.push(l.to_string());
                }
                continue;
            }
            Sec::None => {}
        }
        if let Some(v) = l.strip_prefix("Description:") {
            d.description = v.trim().into();
        } else if l.starts_with("BGP version") {
            d.bgp_version = after(l, "BGP version").and_then(num);
            d.remote_router_id = after(l, "remote router ID").unwrap_or_default().into();
            d.local_router_id = after(l, "local router ID").unwrap_or_default().into();
        } else if let Some(rest) = l.strip_prefix("BGP state = ") {
            let (state, more) = rest.split_once(',').unwrap_or((rest, ""));
            d.state = state.trim().into();
            d.state_for = more.trim().into();
        } else if l.starts_with("Last read") {
            d.last_read = after(l, "Last read").unwrap_or_default().into();
            d.last_write = after(l, "Last write").unwrap_or_default().into();
        } else if l.starts_with("Hold time is") {
            d.hold_time = after(l, "Hold time is").and_then(num);
            d.keepalive = after(l, "keepalive interval is").and_then(num);
        } else if l.starts_with("Configured hold time is") {
            d.configured_hold_time = after(l, "Configured hold time is").and_then(num);
            d.configured_keepalive = after(l, "keepalive interval is").and_then(num);
        } else if l == "Neighbor capabilities:" {
            sec = Sec::Caps;
        } else if l == "Graceful restart information:" {
            sec = Sec::Gr;
        } else if l == "Message statistics:" {
            sec = Sec::Msgs;
        } else if l == "Prefix statistics:" {
            sec = Sec::Prefix;
        } else if let Some(name) = l.strip_prefix("For address family: ") {
            d.families.push(Family { name: name.trim().into(), ..Default::default() });
            sec = Sec::Family;
        } else if let Some(rest) = l.strip_prefix("Connections established ") {
            d.connections_established = rest.split(';').next().and_then(num);
            d.connections_dropped = after(l, "dropped").and_then(num);
        } else if let Some(rest) = l.strip_prefix("Last reset ") {
            d.last_reset = rest.split_whitespace().collect::<Vec<_>>().join(" ");
        } else if l.starts_with("Local host:") {
            d.local_host = after(l, "Local host:").unwrap_or_default().into();
            d.local_port = after(l, "Local port:").and_then(num);
        } else if l.starts_with("Foreign host:") {
            d.foreign_host = after(l, "Foreign host:").unwrap_or_default().into();
            d.foreign_port = after(l, "Foreign port:").and_then(num);
        } else if let Some(v) = l.strip_prefix("Nexthop global:") {
            d.nexthop_global = v.trim().into();
        } else if let Some(v) = l.strip_prefix("Nexthop local:") {
            d.nexthop_local = v.trim().into();
        } else if let Some(v) = l.strip_prefix("Nexthop:") {
            d.nexthop = v.trim().into();
        } else if let Some(v) = l.strip_prefix("BGP connection:") {
            d.connection = v.trim().into();
        } else if l.starts_with("BGP Connect Retry Timer in Seconds:") {
            d.connect_retry_seconds = l.rsplit(':').next().and_then(num);
        } else if l.starts_with("Estimated round trip time:") {
            d.round_trip_ms = after(l, "Estimated round trip time:").and_then(num);
        }
    }
    d
}

/// The neighbor's lines of the running configuration, each with the block it is in:
/// `neighbor <peer> ...` at `router bgp` and in its address families.
pub fn config_lines(running: &str, peer: &str) -> Vec<Value> {
    let key = format!("neighbor {peer} ");
    let mut blocks: Vec<(usize, String)> = vec![];
    let mut out = vec![];
    for raw in running.lines() {
        let l = raw.trim_end();
        let t = l.trim_start();
        // `!` and, from Prisma 0.160.0, a sector's header (`! routing`, #121) are comments.
        if t.is_empty() || t.starts_with('!') {
            continue;
        }
        let ind = indent(l);
        while blocks.last().is_some_and(|(i, _)| *i >= ind) {
            blocks.pop();
        }
        if t.starts_with(&key) {
            let within: Vec<&str> = blocks.iter().map(|(_, b)| b.as_str()).collect();
            if within.first().is_some_and(|b| b.starts_with("router bgp")) {
                out.push(json!({ "block": within.join(" > "), "line": t }));
            }
        }
        if t.starts_with("router bgp") || t.starts_with("address-family") {
            blocks.push((ind, t.to_string()));
        } else if t == "exit-address-family" || t == "exit" {
            blocks.retain(|(_, b)| !b.starts_with("address-family"));
        }
    }
    out
}

/// `GET /api/routers/{id}/bgp/neighbor?peer=X` (#118).
pub async fn neighbor(State(st): State<AppState>, _: CurrentUser, Path(id): Path<Uuid>, Query(q): Query<HashMap<String, String>>) -> AppResult<Json<Value>> {
    let peer = peer_of(&q)?;
    let r = st.routers.get(id).await?;
    let summary = r.ops().list_bgp_neighbors(req(ListBgpNeighborsRequest {})).await?.into_inner().neighbors.into_iter().find(|n| n.peer == peer);
    let shown = r.ops().show(grpc::req_with(ShowRequest { command: format!("show bgp neighbor {peer}"), ..Default::default() }, grpc::SHOW_TIMEOUT)).await;
    let (text, detail_error) = match shown {
        Ok(s) => (crate::routes::config::mask_text(&s.into_inner().text), None),
        Err(e) => (String::new(), Some(grpc::describe(&e))),
    };
    let detail = parse(&text);
    if summary.is_none() && detail.peer.is_empty() {
        return Err(AppError::NotFound(format!("the router has no BGP session with {peer}")));
    }
    let running = r.config().get_running(grpc::req_with(GetRunningRequest {}, grpc::RUNNING_TIMEOUT)).await.map(|r| r.into_inner().text);
    let config = running.map(|t| config_lines(&crate::routes::config::mask_text(&t), &peer)).unwrap_or_default();
    Ok(Json(json!({
        "peer": peer,
        "summary": summary,
        "detail": detail,
        "detail_error": detail_error,
        "text": text,
        "config": config,
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    // FRR 10's layout, as a Prisma prints it, with documentation addresses.
    const SHOWN: &str = "BGP neighbor is 192.0.2.250, remote AS 64496, local AS 64496, internal link
  Local Role: undefined
  Remote Role: undefined
 Description: TRANSIT-A
  BGP version 4, remote router ID 198.51.100.1, local router ID 203.0.113.1
  BGP state = Established, up for 16:37:32
  Last read 00:00:01, Last write 00:00:31
  Hold time is 180 seconds, keepalive interval is 60 seconds
  Configured hold time is 180 seconds, keepalive interval is 60 seconds
  Neighbor capabilities:
    4 Byte AS: advertised and received
    AddPath:
      IPv4 Unicast: RX advertised
    Route refresh: advertised and received
    Address Family IPv4 Unicast: advertised and received
    Graceful Restart Capability: advertised
  Graceful restart information:
    Local GR Mode: Helper*
    Remote GR Mode: Disable

    R bit: False
    Timers:
      Configured Restart Time(sec): 120
  Message statistics:
    Inq depth is 0
    Outq depth is 0
                         Sent       Rcvd
    Opens:                  2          1
    Notifications:          0          0
    Updates:                2          5
    Keepalives:           998       1147
    Total:               1002       1153

  Prefix statistics:
    Inbound filtered: 0
    Withdrawn: 3

  Minimum time between advertisement runs is 0 seconds

 For address family: IPv4 Unicast
  Update group 1, subgroup 1
  Packet Queue length 0
  Route map for incoming advertisements is *TRANSIT-IN
  1 accepted, 4 sent prefixes, 0 received duplicates

  Connections established 1; dropped 0
  Last reset 16:39:06,  No path to specified Neighbor (n/a)
  Internal BGP neighbor may be up to 255 hops away.
Local host: 192.0.2.249, Local port: 179
Foreign host: 192.0.2.250, Foreign port: 53740
Nexthop: 192.0.2.249
Nexthop global: 2001:db8::249
Nexthop local: fe80::1
BGP connection: shared network
BGP Connect Retry Timer in Seconds: 30
Estimated round trip time: 156 ms
Read thread: on  Write thread: on  FD used: 31
";

    #[test]
    fn frr_says_a_session_in_fields() {
        let d = parse(SHOWN);
        assert_eq!((d.peer.as_str(), d.remote_as, d.local_as, d.link.as_str()), ("192.0.2.250", Some(64496), Some(64496), "internal"));
        assert_eq!(d.description, "TRANSIT-A");
        assert_eq!((d.bgp_version, d.remote_router_id.as_str(), d.local_router_id.as_str()), (Some(4), "198.51.100.1", "203.0.113.1"));
        assert_eq!((d.state.as_str(), d.state_for.as_str()), ("Established", "up for 16:37:32"));
        assert_eq!((d.last_read.as_str(), d.last_write.as_str()), ("00:00:01", "00:00:31"));
        assert_eq!((d.hold_time, d.keepalive, d.configured_hold_time, d.configured_keepalive), (Some(180), Some(60), Some(180), Some(60)));
        let caps: Vec<(&str, &str)> = d.capabilities.iter().map(|c| (c.name.as_str(), c.value.as_str())).collect();
        assert!(caps.contains(&("4 Byte AS", "advertised and received")));
        assert!(caps.contains(&("AddPath", "IPv4 Unicast: RX advertised")), "a nested line joins its capability: {caps:?}");
        assert_eq!(d.graceful_restart.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(), ["Local GR Mode", "Remote GR Mode", "R bit", "Configured Restart Time(sec)"]);
        assert_eq!(d.messages.iter().find(|m| m.kind == "Keepalives"), Some(&Messages { kind: "Keepalives".into(), sent: 998, received: 1147 }));
        assert_eq!(d.messages.len(), 5, "the depth lines are not messages");
        assert_eq!(d.prefix_statistics, vec![Counted { name: "Inbound filtered".into(), value: "0".into() }, Counted { name: "Withdrawn".into(), value: "3".into() }]);
        let f = &d.families[0];
        assert_eq!((f.name.as_str(), f.accepted, f.sent), ("IPv4 Unicast", Some(1), Some(4)));
        assert!(f.lines.contains(&"Route map for incoming advertisements is *TRANSIT-IN".to_string()));
        assert_eq!((d.connections_established, d.connections_dropped), (Some(1), Some(0)));
        assert_eq!(d.last_reset, "16:39:06, No path to specified Neighbor (n/a)");
        assert_eq!((d.local_host.as_str(), d.local_port, d.foreign_host.as_str(), d.foreign_port), ("192.0.2.249", Some(179), "192.0.2.250", Some(53740)));
        assert_eq!((d.nexthop.as_str(), d.nexthop_global.as_str(), d.nexthop_local.as_str()), ("192.0.2.249", "2001:db8::249", "fe80::1"));
        assert_eq!((d.connection.as_str(), d.connect_retry_seconds, d.round_trip_ms), ("shared network", Some(30), Some(156)));
    }

    #[test]
    fn a_session_down_says_how_long_and_older_frr_counts_accepted_only() {
        let d = parse("BGP neighbor is 2001:db8::2, remote AS 64511, local AS 64496, external link\n  BGP state = Active, down for 00:05:00\n For address family: IPv6 Unicast\n  0 accepted prefixes\n");
        assert_eq!((d.state.as_str(), d.state_for.as_str(), d.link.as_str()), ("Active", "down for 00:05:00", "external"));
        assert_eq!((d.families[0].accepted, d.families[0].sent), (Some(0), None));
        assert_eq!(parse(""), Detail::default());
    }

    #[test]
    fn the_neighbors_configuration_with_its_blocks() {
        let running = "router bgp 64496\n neighbor 192.0.2.250 remote-as 64496\n neighbor 192.0.2.250 description TRANSIT-A\n neighbor 192.0.2.25 remote-as 64511\n !\n address-family ipv4 unicast\n  neighbor 192.0.2.250 activate\n  neighbor 192.0.2.250 route-map TRANSIT-IN in\n exit-address-family\nexit\n";
        let lines = config_lines(running, "192.0.2.250");
        let got: Vec<(String, String)> = lines.iter().map(|v| (v["block"].as_str().unwrap().into(), v["line"].as_str().unwrap().into())).collect();
        assert_eq!(
            got,
            [
                ("router bgp 64496".into(), "neighbor 192.0.2.250 remote-as 64496".into()),
                ("router bgp 64496".into(), "neighbor 192.0.2.250 description TRANSIT-A".into()),
                ("router bgp 64496 > address-family ipv4 unicast".into(), "neighbor 192.0.2.250 activate".into()),
                ("router bgp 64496 > address-family ipv4 unicast".into(), "neighbor 192.0.2.250 route-map TRANSIT-IN in".into()),
            ]
        );
    }

    #[test]
    fn a_sectors_header_is_a_comment() {
        // Prisma 0.160.0 prints the configuration in labelled sectors (#121).
        let running = "! system\nhostname hq\n! routing\nrouter bgp 64496\n neighbor 192.0.2.250 remote-as 64496\n! services\n";
        assert_eq!(config_lines(running, "192.0.2.250").len(), 1);
    }

    #[test]
    fn a_peer_is_an_address_or_an_interface() {
        let q = |p: &str| HashMap::from([("peer".to_string(), p.to_string())]);
        assert_eq!(peer_of(&q(" 192.0.2.1 ")).unwrap(), "192.0.2.1");
        assert_eq!(peer_of(&q("2001:db8::1")).unwrap(), "2001:db8::1");
        assert_eq!(peer_of(&q("wan0")).unwrap(), "wan0");
        for bad in ["", "192.0.2.1; reload", "show run", "-x", &"a".repeat(33)] {
            assert!(peer_of(&q(bad)).is_err(), "{bad}");
        }
    }
}
