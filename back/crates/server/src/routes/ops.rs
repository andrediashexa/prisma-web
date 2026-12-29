//! Operational data of each Prisma (`OperationalService`) and telemetry series.

use axum::extract::{Path, Query, State};
use axum::Json;
use prisma_proto::v1::*;
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;

use crate::audit::{self, Entry};
use crate::auth::{ClientMeta, CurrentUser, Role};
use crate::error::{AppError, AppResult};
use crate::grpc::{self, req};
use crate::telemetry::{CgnatSample, RatePoint, Series};
use crate::AppState;

/// Generates a GET handler that just forwards a parameterless Prisma call.
macro_rules! passthrough {
    ($name:ident, $rpc:ident, $req:expr, $resp:ty) => {
        pub async fn $name(
            State(st): State<AppState>,
            _: CurrentUser,
            Path(id): Path<Uuid>,
        ) -> AppResult<Json<$resp>> {
            let r = st.routers.get(id).await?;
            Ok(Json(r.ops().$rpc(req($req)).await?.into_inner()))
        }
    };
}

passthrough!(version, get_version, GetVersionRequest {}, VersionInfo);
passthrough!(system, get_system, GetSystemRequest {}, SystemInfo);
passthrough!(pools, list_pools, ListPoolsRequest {}, ListPoolsResponse);
passthrough!(sessions, get_sessions_summary, GetSessionsSummaryRequest {}, SessionsSummary);
passthrough!(bgp, list_bgp_neighbors, ListBgpNeighborsRequest {}, ListBgpNeighborsResponse);
passthrough!(ospf, list_ospf_neighbors, ListOspfNeighborsRequest {}, ListOspfNeighborsResponse);
passthrough!(isis, list_isis_adjacencies, ListIsisAdjacenciesRequest {}, ListIsisAdjacenciesResponse);
passthrough!(vrrp, list_vrrp, ListVrrpRequest {}, ListVrrpResponse);
passthrough!(bundles, list_bundles, ListBundlesRequest {}, ListBundlesResponse);
// `show tunnel` typed (0.156.10, #101): every account may read it; an older box answers 501.
passthrough!(tunnels, list_tunnels, ListTunnelsRequest::default(), ListTunnelsResponse);
// `show traffic-steering` typed (0.157.4, #109): every account may read it; an older box answers 501.
passthrough!(steering, list_steering_rules, ListSteeringRulesRequest::default(), ListSteeringRulesResponse);
// The IPsec certificate store (0.156.12, #102): every account reads it, never a key in it.
passthrough!(ipsec_pki, list_ipsec_pki, ListIpsecPkiRequest::default(), ListIpsecPkiResponse);

#[derive(Deserialize)]
pub struct PkiImportBody {
    kind: String,
    name: String,
    pem: String,
}

/// The longest PEM taken: a certificate chain and its key are a few kilobytes.
const PEM_MAX: usize = 32 * 1024;

/// A refusal of an import with nothing of the PEM in it: the box words its reason, but a key
/// quoted back would reach the browser and the audit log.
fn without_pem(s: tonic::Status, pem: &str) -> tonic::Status {
    let lines: Vec<&str> = pem.lines().map(str::trim).filter(|l| l.len() >= 16 && !l.starts_with("-----")).collect();
    let message = lines.iter().fold(s.message().to_string(), |m, l| m.replace(l, "<not shown>"));
    tonic::Status::new(s.code(), message)
}

/// `ipsec pki import certificate|ca <name>`: an operator's here, the box's administrator's there.
/// The PEM goes to the box and nowhere else: not to the log, not back.
pub async fn import_pki(
    State(st): State<AppState>,
    user: CurrentUser,
    meta: ClientMeta,
    Path(id): Path<Uuid>,
    Json(b): Json<PkiImportBody>,
) -> AppResult<Json<IpsecPkiResponse>> {
    user.require(Role::Operator)?;
    let (kind, name) = (b.kind.trim(), b.name.trim());
    if !matches!(kind, "certificate" | "ca") {
        return Err(AppError::BadRequest("kind is certificate or ca".into()));
    }
    if name.is_empty() || b.pem.trim().is_empty() {
        return Err(AppError::BadRequest("a name and a PEM are required".into()));
    }
    if b.pem.len() > PEM_MAX {
        return Err(AppError::BadRequest("the PEM is longer than 32 KiB".into()));
    }
    let r = st.routers.get(id).await?;
    let msg = ImportIpsecPkiRequest { kind: kind.into(), name: name.into(), pem: b.pem.clone(), ..Default::default() };
    let res = r.ops().import_ipsec_pki(req(msg)).await.map_err(|s| without_pem(s, &b.pem));
    let fingerprint = res.as_ref().ok().and_then(|r| r.get_ref().item.as_ref()).map(|i| i.sha256_fingerprint.clone()).unwrap_or_default();
    let mut entry = Entry::by(&user, &meta, "router.ipsec_pki.import").target(&r.name).router(id).details(json!({ "kind": kind, "name": name, "sha256": fingerprint }));
    if res.is_err() {
        entry = entry.failed();
    }
    audit::record(&st.db, entry).await;
    Ok(Json(res?.into_inner()))
}

/// `ipsec pki delete <name>`: the box refuses one a running tunnel names.
pub async fn delete_pki(
    State(st): State<AppState>,
    user: CurrentUser,
    meta: ClientMeta,
    Path((id, name)): Path<(Uuid, String)>,
) -> AppResult<Json<IpsecPkiResponse>> {
    user.require(Role::Operator)?;
    let r = st.routers.get(id).await?;
    let res = r.ops().delete_ipsec_pki(req(DeleteIpsecPkiRequest { name: name.clone(), ..Default::default() })).await;
    let mut entry = Entry::by(&user, &meta, "router.ipsec_pki.delete").target(&r.name).router(id).details(json!({ "name": name }));
    if res.is_err() {
        entry = entry.failed();
    }
    audit::record(&st.db, entry).await;
    Ok(Json(res?.into_inner()))
}

/// Prisma interfaces. 0.148.4 also lists linux_cp's internal `tap*` ones
/// (fixed in 0.148.5, according to the Prisma team); they are hidden here.
pub async fn interfaces(
    State(st): State<AppState>,
    _: CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<ListInterfacesResponse>> {
    let r = st.routers.get(id).await?;
    let mut resp = r.ops().list_interfaces(req(ListInterfacesRequest { names: vec![], ..Default::default() })).await?.into_inner();
    resp.interfaces.retain(|i| !i.name.starts_with("tap"));
    Ok(Json(resp))
}

/// `show interface drops` (Prisma 0.158.10, prismarouting #670, #115): each interface that
/// dropped, the reasons for its own counter and what no counter explains. Every account, as the
/// screen is; a box before 0.158.10 answers UNIMPLEMENTED, which is 501 here.
pub async fn interface_drops(State(st): State<AppState>, _: CurrentUser, Path(id): Path<Uuid>) -> AppResult<Json<InterfaceDropsReport>> {
    let r = st.routers.get(id).await?;
    let mut resp = r.ops().get_interface_drops(req(GetInterfaceDropsRequest {})).await?.into_inner();
    resp.interfaces.retain(|i| !i.name.starts_with("tap"));
    Ok(Json(resp))
}

#[derive(Deserialize)]
pub struct LoadQuery {
    seconds: Option<String>,
}

/// The window prisma-web measures the load over (#116): 1-10 s, 2 by default. The box takes
/// 1-60, but the call holds the account's operational process for the window, and the status
/// read every 5 s gives up after 4 s.
fn load_window(seconds: Option<&str>) -> Result<u32, AppError> {
    match seconds.map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(2),
        Some(s) => match s.parse::<u32>() {
            Ok(n) if (1..=10).contains(&n) => Ok(n),
            _ => Err(AppError::BadRequest(format!("'{s}' is not a window of 1 to 10 seconds"))),
        },
    }
}

/// `show system load` (Prisma 0.158.11, prismarouting #671, #116), measured when asked and never
/// polled: per worker the packets a second over the window, the busiest worker and a floor on its
/// headroom. Every account; 501 before 0.158.11. The deadline is the window plus 10 s.
pub async fn system_load(State(st): State<AppState>, _: CurrentUser, Path(id): Path<Uuid>, Query(q): Query<LoadQuery>) -> AppResult<Json<SystemLoad>> {
    let seconds = load_window(q.seconds.as_deref())?;
    let r = st.routers.get(id).await?;
    let timeout = std::time::Duration::from_secs(u64::from(seconds) + 10);
    Ok(Json(r.ops().get_system_load(grpc::req_with(GetSystemLoadRequest { seconds }, timeout)).await?.into_inner()))
}

/// `show schedule` (Prisma 0.159.0, prismarouting #666, #117): the commit and the reboot the box
/// will carry out by itself, when, and who asked. Every account; 501 before 0.159.0.
pub async fn schedule(State(st): State<AppState>, _: CurrentUser, Path(id): Path<Uuid>) -> AppResult<Json<Schedule>> {
    let r = st.routers.get(id).await?;
    Ok(Json(r.ops().get_schedule(req(GetScheduleRequest {})).await?.into_inner()))
}

passthrough!(policies, list_policies, ListPoliciesRequest {}, ListPoliciesResponse);

#[derive(serde::Serialize)]
pub struct Logging {
    #[serde(flatten)]
    state: LoggingState,
    /// The box's recent `log-*` events, newest first, as the telemetry stream got them.
    events: Vec<crate::telemetry::LogEvent>,
}

/// The CGNAT log export (Prisma 0.149.15, #34): GetLogging and the recent log events.
pub async fn logging(State(st): State<AppState>, _: CurrentUser, Path(id): Path<Uuid>) -> AppResult<Json<Logging>> {
    let r = st.routers.get(id).await?;
    let state = r.ops().get_logging(req(GetLoggingRequest {})).await?.into_inner();
    Ok(Json(Logging { state, events: st.routers.telemetry.log_events(id) }))
}

#[derive(Deserialize)]
pub struct CountersQuery {
    /// One policy; absent or empty is every policy.
    #[serde(default)]
    policy: String,
}

/// Per-term hits at every place a policy is applied (Prisma 0.148.12, #21).
pub async fn policy_counters(
    State(st): State<AppState>,
    _: CurrentUser,
    Path(id): Path<Uuid>,
    Query(q): Query<CountersQuery>,
) -> AppResult<Json<GetPolicyCountersResponse>> {
    let r = st.routers.get(id).await?;
    let msg = GetPolicyCountersRequest { policy: q.policy.trim().to_string(), ..Default::default() };
    Ok(Json(r.ops().get_policy_counters(req(msg)).await?.into_inner()))
}

#[derive(Deserialize)]
pub struct TestPolicyBody {
    policy: String,
    prefix: String,
    #[serde(default)]
    attach_point: String,
    #[serde(default)]
    attributes: std::collections::HashMap<String, String>,
    #[serde(default)]
    rib: bool,
    #[serde(default)]
    vrf: String,
    #[serde(default)]
    neighbor: String,
}

/// Simulates a policy on a route (Prisma 0.148.12, #21). Read-only on the box,
/// but it makes the box work, so it is an operator action like the console.
pub async fn test_policy(
    State(st): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(b): Json<TestPolicyBody>,
) -> AppResult<Json<TestPolicyResponse>> {
    user.require(Role::Operator)?;
    if b.policy.trim().is_empty() || b.prefix.trim().is_empty() {
        return Err(AppError::BadRequest("policy and prefix are required".into()));
    }
    let r = st.routers.get(id).await?;
    let msg = TestPolicyRequest {
        policy: b.policy.trim().to_string(),
        prefix: b.prefix.trim().to_string(),
        attach_point: b.attach_point.trim().to_string(),
        attributes: b.attributes,
        rib: b.rib,
        vrf: b.vrf.trim().to_string(),
        neighbor: b.neighbor.trim().to_string(),
        ..Default::default()
    };
    Ok(Json(r.ops().test_policy(req(msg)).await?.into_inner()))
}

#[derive(Deserialize)]
pub struct SubscriberQuery {
    address: String,
}

pub async fn subscriber(
    State(st): State<AppState>,
    _: CurrentUser,
    Path(id): Path<Uuid>,
    Query(q): Query<SubscriberQuery>,
) -> AppResult<Json<Subscriber>> {
    let address = q.address.trim();
    if address.parse::<std::net::IpAddr>().is_err() {
        return Err(AppError::BadRequest(format!("'{address}' is not an IP address")));
    }
    let r = st.routers.get(id).await?;
    let msg = GetSubscriberRequest { address: address.to_string(), ..Default::default() };
    Ok(Json(r.ops().get_subscriber(req(msg)).await?.into_inner()))
}

#[derive(Deserialize)]
pub struct ClearBody {
    target: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    bgp: String,
}

/// An administrator's `Clear` of PPPoE sessions applies from this release (prismarouting 0.155.9).
const PPPOE_CLEAR_SINCE: (u32, u32, u32) = (0, 155, 9);

/// The request `Clear` takes for a body; what the UI names wrongly is a 400 here (#48).
fn clear_request(b: &ClearBody) -> Result<ClearRequest, AppError> {
    use clear_request::{BgpMode, Target};
    let target = match b.target.as_str() {
        "interface_counters" => Target::InterfaceCounters,
        "cgnat_subscriber" => Target::CgnatSubscriber,
        "bgp" => Target::Bgp,
        "ospf_process" => Target::OspfProcess,
        "ospf_neighbor" => Target::OspfNeighbor,
        "isis_adjacency" => Target::IsisAdjacency,
        // Prisma 0.151.5 (#70): give up what the boot left out, so `save` writes again.
        "configuration_pending" => Target::ConfigurationPending,
        // Prisma 0.155.7 (#98): PPPoE sessions ended; each CPE redials.
        "pppoe_session" => Target::PppoeSession,
        "pppoe_user" => Target::PppoeUser,
        "pppoe_address" => Target::PppoeAddress,
        "pppoe_all" => Target::PppoeAll,
        // Prisma 0.159.0 (#117): cancel what the box was told to do by itself. No name.
        "schedule_commit" => Target::ScheduleCommit,
        "schedule_reboot" => Target::ScheduleReboot,
        "schedule_all" => Target::ScheduleAll,
        t => return Err(AppError::BadRequest(format!("'{t}' is not something to clear"))),
    };
    let bgp = match b.bgp.as_str() {
        "" | "hard" => BgpMode::BgpHard,
        "soft" => BgpMode::BgpSoft,
        "soft_in" => BgpMode::BgpSoftIn,
        "soft_out" => BgpMode::BgpSoftOut,
        m => return Err(AppError::BadRequest(format!("'{m}' is not a BGP clear (hard, soft, soft_in, soft_out)"))),
    };
    let name = b.name.trim();
    if target == Target::CgnatSubscriber && name.parse::<std::net::IpAddr>().is_err() {
        return Err(AppError::BadRequest(format!("'{name}' is not a subscriber's address")));
    }
    match target {
        Target::PppoeSession if name.len() != 16 || !name.bytes().all(|b| b.is_ascii_hexdigit()) => {
            return Err(AppError::BadRequest(format!("'{name}' is not a session id (16 hexadecimal digits)")))
        }
        Target::PppoeAddress if name.parse::<std::net::IpAddr>().is_err() => {
            return Err(AppError::BadRequest(format!("'{name}' is not a subscriber's address")))
        }
        Target::PppoeUser if name.is_empty() => return Err(AppError::BadRequest("which user's sessions".into())),
        Target::PppoeAll if !name.is_empty() => return Err(AppError::BadRequest("every session: no name".into())),
        Target::ScheduleCommit | Target::ScheduleReboot | Target::ScheduleAll if !name.is_empty() => {
            return Err(AppError::BadRequest("a schedule is cancelled by what it does: no name".into()))
        }
        _ => {}
    }
    let name = if target == Target::PppoeSession { name.to_ascii_lowercase() } else { name.to_string() };
    let name = name.as_str();
    Ok(ClearRequest { target: target as i32, name: name.to_string(), bgp: bgp as i32, ..Default::default() })
}

/// The VTY's `clear` lines (Prisma 0.149.25, #48): they disrupt (a session,
/// a subscriber, the counters the charts read), so they are an operator's
/// action and are recorded, refused or not.
pub async fn clear(
    State(st): State<AppState>,
    user: CurrentUser,
    meta: ClientMeta,
    Path(id): Path<Uuid>,
    Json(b): Json<ClearBody>,
) -> AppResult<Json<ClearResponse>> {
    user.require(Role::Operator)?;
    let msg = clear_request(&b)?;
    // A scheduled reboot is an administrator's, as the reboot is (#117); a scheduled change an operator's.
    if matches!(b.target.as_str(), "schedule_reboot" | "schedule_all") {
        user.require(Role::Admin)?;
    }
    let r = st.routers.get(id).await?;
    if b.target.starts_with("schedule_") {
        super::config::require_schedule(&r).await?;
    }
    if b.target.starts_with("pppoe_") {
        // Before 0.155.9 only root may clear a PPPoE session, and a client's certificate is never root.
        let release = r.ops().get_version(req(GetVersionRequest {})).await?.into_inner().release;
        if super::config::release_triplet(&release).is_none_or(|v| v < PPPOE_CLEAR_SINCE) {
            return Err(AppError::Conflict(format!("Prisma {release} lets no API client end a PPPoE session: it needs 0.155.9")));
        }
    }
    let res = r.ops().clear(req(msg)).await;
    let mut entry = Entry::by(&user, &meta, "router.clear").target(&r.name).router(id);
    entry = entry.details(json!({
        "target": b.target,
        "name": b.name.trim(),
        "bgp": b.bgp,
        "command": res.as_ref().map(|r| r.get_ref().command.clone()).unwrap_or_default(),
    }));
    if res.is_err() {
        entry = entry.failed();
    }
    audit::record(&st.db, entry).await;
    Ok(Json(res?.into_inner()))
}

#[derive(Deserialize)]
pub struct ShowBody {
    command: String,
}

/// Console: any operational VTY command (`show ...`, `ping ...`).
/// Prisma itself refuses configuration and shell commands.
pub async fn show(
    State(st): State<AppState>,
    user: CurrentUser,
    meta: ClientMeta,
    Path(id): Path<Uuid>,
    Json(body): Json<ShowBody>,
) -> AppResult<Json<ShowResponse>> {
    user.require(Role::Operator)?;
    let command = body.command.trim();
    if command.is_empty() || command.len() > 256 || command.contains(['\n', '\r']) {
        return Err(AppError::BadRequest("enter a single command of up to 256 characters".into()));
    }
    let r = st.routers.get(id).await?;
    let _console = st.routers.console_started(id);
    let res = r
        .ops()
        .show(grpc::req_with(ShowRequest { command: command.to_string(), ..Default::default() }, grpc::SHOW_TIMEOUT))
        .await;
    // `ping` and the like reach the network; they are recorded like every other command.
    let mut entry = Entry::by(&user, &meta, "router.command").target(&r.name).router(id).details(json!({ "command": command }));
    if res.is_err() {
        entry = entry.failed();
    }
    audit::record(&st.db, entry).await;
    // `show running-config` on a box that does not mask its secrets (#100).
    let mut resp = res?.into_inner();
    resp.text = crate::routes::config::mask_text(&resp.text);
    Ok(Json(resp))
}

#[derive(Deserialize)]
pub struct TrafficQuery {
    interface: String,
    #[serde(flatten)]
    window: WindowQuery,
}

/// A chart's window (#176): the last `minutes` (60 by default), or `from` to `to` (RFC 3339; `to`
/// defaults to now). Up to as far back as the hours are kept.
#[derive(Deserialize, Default)]
pub struct WindowQuery {
    #[serde(default, deserialize_with = "crate::routes::opt_u32")]
    minutes: Option<u32>,
    #[serde(default)]
    from: Option<chrono::DateTime<chrono::Utc>>,
    #[serde(default)]
    to: Option<chrono::DateTime<chrono::Utc>>,
}

/// The window's start and end, checked.
fn window_of(q: &WindowQuery, keep: crate::history::Retention, now: chrono::DateTime<chrono::Utc>) -> AppResult<(chrono::DateTime<chrono::Utc>, chrono::DateTime<chrono::Utc>)> {
    let to = q.to.unwrap_or(now).min(now);
    let from = match (q.from, q.minutes) {
        (Some(f), _) => f,
        (None, m) => to - chrono::Duration::minutes(i64::from(m.unwrap_or(60).max(1))),
    };
    if from >= to {
        return Err(AppError::BadRequest("the start of the window must be before its end".into()));
    }
    if from < now - chrono::Duration::days(keep.hour_days) - chrono::Duration::hours(1) {
        return Err(AppError::BadRequest(format!("the history goes back {} days", keep.hour_days)));
    }
    Ok((from, to))
}

#[derive(serde::Serialize)]
pub struct TrafficSeries {
    interface: String,
    #[serde(flatten)]
    series: Series<RatePoint>,
}

pub async fn traffic(
    State(st): State<AppState>,
    _: CurrentUser,
    Path(id): Path<Uuid>,
    Query(q): Query<TrafficQuery>,
) -> AppResult<Json<TrafficSeries>> {
    st.routers.get(id).await?;
    let now = chrono::Utc::now();
    let (from, to) = window_of(&q.window, st.cfg.history, now)?;
    let tel = &st.routers.telemetry;
    let series = if crate::telemetry::in_memory(from, now) {
        tel.traffic(id, &q.interface, from, to)
    } else {
        let (step_seconds, samples, source) = crate::history::traffic(&st.db, id, &q.interface, from, to, st.cfg.history).await?;
        Series { step_seconds, samples, live: tel.live(id), source }
    };
    Ok(Json(TrafficSeries { interface: q.interface, series }))
}

pub async fn cgnat(
    State(st): State<AppState>,
    _: CurrentUser,
    Path(id): Path<Uuid>,
    Query(q): Query<WindowQuery>,
) -> AppResult<Json<Series<CgnatSample>>> {
    st.routers.get(id).await?;
    let now = chrono::Utc::now();
    let (from, to) = window_of(&q, st.cfg.history, now)?;
    let tel = &st.routers.telemetry;
    if crate::telemetry::in_memory(from, now) {
        return Ok(Json(tel.cgnat(id, from, to)));
    }
    let (step_seconds, samples, source) = crate::history::cgnat(&st.db, id, from, to, st.cfg.history).await?;
    Ok(Json(Series { step_seconds, samples, live: tel.live(id), source }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_window_is_the_last_minutes_or_a_range_within_the_history() {
        let keep = crate::history::Retention { minute_days: 7, hour_days: 400 };
        let now = chrono::DateTime::parse_from_rfc3339("2026-12-29T12:00:00Z").unwrap().with_timezone(&chrono::Utc);
        let w = |minutes: Option<u32>, from: Option<&str>, to: Option<&str>| {
            let p = |s: &str| chrono::DateTime::parse_from_rfc3339(s).unwrap().with_timezone(&chrono::Utc);
            window_of(&WindowQuery { minutes, from: from.map(p), to: to.map(p) }, keep, now)
        };
        assert_eq!(w(None, None, None).unwrap(), (now - chrono::Duration::hours(1), now), "an hour by default");
        assert_eq!(w(Some(60 * 24 * 30), None, None).unwrap().0, now - chrono::Duration::days(30));
        let (f, t) = w(None, Some("2026-12-01T00:00:00Z"), Some("2026-12-02T00:00:00Z")).unwrap();
        assert_eq!((t - f).num_hours(), 24);
        assert_eq!(w(None, Some("2026-12-29T11:00:00Z"), Some("2027-01-05T00:00:00Z")).unwrap().1, now, "never past now");
        assert!(w(None, Some("2026-12-02T00:00:00Z"), Some("2026-12-01T00:00:00Z")).is_err(), "backwards");
        assert!(w(None, Some("2025-01-01T00:00:00Z"), None).is_err(), "older than the hours are kept");
        let parse = |qs: &str| axum::extract::Query::<TrafficQuery>::try_from_uri(&format!("/x?{qs}").parse().unwrap()).unwrap().0;
        let q = parse("interface=wan0&minutes=1440");
        assert_eq!((q.interface.as_str(), q.window.minutes), ("wan0", Some(1440)), "a number behind flatten");
        let q = parse("interface=wan0&from=2026-12-01T00:00:00Z&to=2026-12-02T00:00:00Z");
        assert!(q.window.from.is_some() && q.window.to.is_some() && q.window.minutes.is_none());
    }

    #[test]
    fn a_schedule_is_cancelled_by_what_it_does() {
        use clear_request::Target;
        for (t, want) in [("schedule_commit", Target::ScheduleCommit), ("schedule_reboot", Target::ScheduleReboot), ("schedule_all", Target::ScheduleAll)] {
            assert_eq!(clear_request(&body(t, "", "")).unwrap().target, want as i32);
        }
        assert!(clear_request(&body("schedule_commit", "04:00", "")).is_err(), "no name");
    }

    #[test]
    fn the_load_window_is_1_to_10_seconds_and_2_by_default() {
        assert_eq!(load_window(None).unwrap(), 2);
        assert_eq!(load_window(Some(" ")).unwrap(), 2);
        assert_eq!(load_window(Some("10")).unwrap(), 10);
        for bad in ["0", "11", "60", "two", "-1"] {
            assert!(load_window(Some(bad)).is_err(), "{bad}");
        }
    }

    fn body(target: &str, name: &str, bgp: &str) -> ClearBody {
        ClearBody { target: target.into(), name: name.into(), bgp: bgp.into() }
    }

    #[test]
    fn a_refused_import_never_quotes_the_pem() {
        let pem = "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\nBKcwggSjAgEAAoIBAQDf\n-----END PRIVATE KEY-----\n";
        let s = without_pem(tonic::Status::invalid_argument("not a key: MIIEvQIBADANBgkqhkiG9w0BAQEFAASC"), pem);
        assert_eq!((s.code(), s.message()), (tonic::Code::InvalidArgument, "not a key: <not shown>"));
    }

    #[test]
    fn a_clear_names_its_target_and_mode() {
        let r = clear_request(&body("bgp", " 192.0.2.10 ", "soft_in")).unwrap();
        assert_eq!((r.target(), r.name.as_str(), r.bgp()), (clear_request::Target::Bgp, "192.0.2.10", clear_request::BgpMode::BgpSoftIn));
        let r = clear_request(&body("interface_counters", "", "")).unwrap();
        assert_eq!((r.target(), r.name.as_str()), (clear_request::Target::InterfaceCounters, ""));
        assert_eq!(clear_request(&body("bgp", "x", "")).unwrap().bgp(), clear_request::BgpMode::BgpHard);
    }

    #[test]
    fn a_wrong_clear_is_refused_before_the_box() {
        assert!(clear_request(&body("everything", "", "")).is_err());
        assert!(clear_request(&body("bgp", "x", "harder")).is_err());
        assert!(clear_request(&body("cgnat_subscriber", "not-an-ip", "")).is_err());
        assert!(clear_request(&body("cgnat_subscriber", "100.64.0.10", "")).is_ok());
    }

    #[test]
    fn a_pppoe_clear_names_what_it_ends() {
        use clear_request::Target;
        let r = clear_request(&body("pppoe_session", " 0A1B2C3D4E5F6071 ", "")).unwrap();
        assert_eq!((r.target(), r.name.as_str()), (Target::PppoeSession, "0a1b2c3d4e5f6071"));
        assert_eq!(clear_request(&body("pppoe_all", "", "")).unwrap().target(), Target::PppoeAll);
        assert!(clear_request(&body("pppoe_session", "0a1b", "")).is_err());
        assert!(clear_request(&body("pppoe_address", "alice", "")).is_err());
        assert!(clear_request(&body("pppoe_user", " ", "")).is_err());
        assert!(clear_request(&body("pppoe_all", "alice", "")).is_err());
        assert!(PPPOE_CLEAR_SINCE == (0, 155, 9));
    }
}
