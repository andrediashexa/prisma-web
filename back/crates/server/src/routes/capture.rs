//! The capture of one subscriber's packets (Prisma 0.161.0, prismarouting #706, #140): start it
//! for an inside address, a PPPoE login or a public address and port (prisma-web resolves the two
//! last on the box), follow it, stop it, read its table per port and fetch its pcap. A capture is
//! an access to a customer: an administrator's of that router, and every start, stop, fetch and
//! delete is in the change log. A box before 0.161.0 answers 501.

use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::{header, StatusCode};
use axum::response::Response;
use axum::Json;
use prisma_proto::v1::{
    CaptureAnalysis, CaptureInfo, CaptureRef, ListCapturesRequest, ListPppoeSessionsRequest, LookupTranslationRequest, StartCaptureRequest,
    StreamCaptureRequest,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::net::Ipv4Addr;
use uuid::Uuid;

use crate::audit::{self, Entry};
use crate::auth::{ClientMeta, CurrentUser, Role};
use crate::error::{AppError, AppResult};
use crate::grpc::{self, req};
use crate::AppState;

/// Who a capture is of, as typed: an inside IPv4 address, `public:port`, or a PPPoE login.
#[derive(Debug, PartialEq)]
pub enum Target {
    Inside(Ipv4Addr),
    Public(Ipv4Addr, u16),
    Login(String),
}

pub fn parse_target(text: &str) -> AppResult<Target> {
    let t = text.trim();
    if t.is_empty() {
        return Err(AppError::BadRequest("say whose packets: an inside address, a PPPoE login, or a public address and port".into()));
    }
    if let Ok(a) = t.parse::<Ipv4Addr>() {
        return Ok(Target::Inside(a));
    }
    if let Some((a, p)) = t.rsplit_once(':') {
        if let (Ok(a), Ok(p)) = (a.trim().parse::<Ipv4Addr>(), p.trim().parse::<u16>()) {
            return Ok(Target::Public(a, p));
        }
    }
    if t.contains('/') {
        return Err(AppError::BadRequest(format!("'{t}' is a prefix: a capture is of one subscriber")));
    }
    if t.parse::<std::net::Ipv6Addr>().is_ok() {
        return Err(AppError::BadRequest("a capture is IPv4 only: IPv6 is forwarded, not translated".into()));
    }
    if t.len() > 128 || t.chars().any(char::is_whitespace) {
        return Err(AppError::BadRequest(format!("'{t}' is not an address, a public address and port, or a login")));
    }
    Ok(Target::Login(t.to_string()))
}

#[derive(Deserialize)]
pub struct StartForm {
    /// An inside address, `public:port` or a PPPoE login.
    target: String,
    #[serde(default)]
    proto: u32,
    #[serde(default)]
    port: u32,
    #[serde(default)]
    packets: u32,
    #[serde(default)]
    seconds: u32,
    #[serde(default)]
    snaplen: u32,
}

#[derive(Serialize)]
pub struct Started {
    capture: CaptureInfo,
    /// The inside address the capture is of, and how prisma-web found it.
    address: String,
    via: &'static str,
    /// The PPPoE login or the public address and port it came from, when it was not typed as such.
    from: Option<String>,
}

async fn resolve(r: &crate::registry::RouterHandle, target: Target) -> AppResult<(Ipv4Addr, &'static str, Option<String>)> {
    match target {
        Target::Inside(a) => Ok((a, "address", None)),
        Target::Public(a, p) => {
            let t = r.ops().lookup_translation(req(LookupTranslationRequest { public_address: a.to_string(), port: u32::from(p) })).await?.into_inner();
            let inside = t
                .subscriber
                .parse::<Ipv4Addr>()
                .map_err(|_| AppError::BadRequest(format!("{a}:{p} is held by no IPv4 subscriber now{}", if t.subscriber.is_empty() { String::new() } else { format!(" ({})", t.subscriber) })))?;
            Ok((inside, "translation", Some(format!("{a}:{p}"))))
        }
        Target::Login(login) => {
            let s = r.ops().list_pppoe_sessions(req(ListPppoeSessionsRequest {})).await?.into_inner();
            let found = s.sessions.iter().find(|x| x.user.eq_ignore_ascii_case(&login) && !x.address.is_empty());
            let a = found
                .and_then(|x| x.address.parse::<Ipv4Addr>().ok())
                .ok_or_else(|| AppError::BadRequest(format!("no PPPoE session of '{login}' with an address on this router now")))?;
            Ok((a, "pppoe", Some(login)))
        }
    }
}

pub async fn start(
    State(st): State<AppState>,
    user: CurrentUser,
    meta: ClientMeta,
    Path(id): Path<Uuid>,
    Json(f): Json<StartForm>,
) -> AppResult<(StatusCode, Json<Started>)> {
    user.require(Role::Admin)?;
    let target = parse_target(&f.target)?;
    let r = st.routers.get(id).await?;
    let (address, via, from) = resolve(&r, target).await?;
    let msg = StartCaptureRequest { addresses: vec![address.to_string()], proto: f.proto, port: f.port, packets: f.packets, seconds: f.seconds, snaplen: f.snaplen };
    let res = r.ops().start_capture(req(msg)).await;
    let details = json!({ "address": address.to_string(), "via": via, "from": from, "proto": f.proto, "port": f.port, "packets": f.packets, "seconds": f.seconds });
    let mut entry = Entry::by(&user, &meta, "router.capture.start").target(&r.name).router(id).details(details);
    if res.is_err() {
        entry = entry.failed();
    }
    audit::record(&st.db, entry).await;
    let capture = res?.into_inner();
    Ok((StatusCode::CREATED, Json(Started { capture, address: address.to_string(), via, from })))
}

pub async fn list(State(st): State<AppState>, user: CurrentUser, Path(id): Path<Uuid>) -> AppResult<Json<Vec<CaptureInfo>>> {
    user.require(Role::Admin)?;
    let r = st.routers.get(id).await?;
    let mut all = r.ops().list_captures(req(ListCapturesRequest {})).await?.into_inner().captures;
    all.sort_by_key(|c| std::cmp::Reverse(c.started));
    Ok(Json(all))
}

pub async fn get(State(st): State<AppState>, user: CurrentUser, Path((id, cid)): Path<(Uuid, u32)>) -> AppResult<Json<CaptureInfo>> {
    user.require(Role::Admin)?;
    let r = st.routers.get(id).await?;
    Ok(Json(r.ops().get_capture(req(CaptureRef { id: cid })).await?.into_inner()))
}

pub async fn stop(State(st): State<AppState>, user: CurrentUser, meta: ClientMeta, Path((id, cid)): Path<(Uuid, u32)>) -> AppResult<Json<CaptureInfo>> {
    user.require(Role::Admin)?;
    let r = st.routers.get(id).await?;
    let res = r.ops().stop_capture(req(CaptureRef { id: cid })).await;
    let mut entry = Entry::by(&user, &meta, "router.capture.stop").target(&r.name).router(id).details(json!({ "capture": cid }));
    if res.is_err() {
        entry = entry.failed();
    }
    audit::record(&st.db, entry).await;
    Ok(Json(res?.into_inner()))
}

pub async fn delete(State(st): State<AppState>, user: CurrentUser, meta: ClientMeta, Path((id, cid)): Path<(Uuid, u32)>) -> AppResult<StatusCode> {
    user.require(Role::Admin)?;
    let r = st.routers.get(id).await?;
    let res = r.ops().delete_capture(req(CaptureRef { id: cid })).await;
    let mut entry = Entry::by(&user, &meta, "router.capture.delete").target(&r.name).router(id).details(json!({ "capture": cid }));
    if res.is_err() {
        entry = entry.failed();
    }
    audit::record(&st.db, entry).await;
    res?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn analysis(State(st): State<AppState>, user: CurrentUser, Path((id, cid)): Path<(Uuid, u32)>) -> AppResult<Json<CaptureAnalysis>> {
    user.require(Role::Admin)?;
    let r = st.routers.get(id).await?;
    Ok(Json(r.ops().analyze_capture(req(CaptureRef { id: cid })).await?.into_inner()))
}

/// At most this much pcap is relayed: 200,000 packets of 256 bytes, and their headers.
const MAX_PCAP: usize = 64 * 1024 * 1024;

/// The capture's pcap, as a file.
pub async fn pcap(State(st): State<AppState>, user: CurrentUser, meta: ClientMeta, Path((id, cid)): Path<(Uuid, u32)>) -> AppResult<Response> {
    user.require(Role::Admin)?;
    let r = st.routers.get(id).await?;
    let mut stream = r
        .ops()
        .stream_capture(grpc::req_with(StreamCaptureRequest { id: cid, chunk_bytes: 0 }, std::time::Duration::from_secs(120)))
        .await?
        .into_inner();
    let mut data: Vec<u8> = Vec::new();
    while let Some(chunk) = stream.message().await? {
        data.extend_from_slice(&chunk.data);
        if data.len() > MAX_PCAP {
            return Err(AppError::BadRequest("the capture is larger than prisma-web relays".into()));
        }
        if chunk.last {
            break;
        }
    }
    audit::record(
        &st.db,
        Entry::by(&user, &meta, "router.capture.fetch").target(&r.name).router(id).details(json!({ "capture": cid, "bytes": data.len() })),
    )
    .await;
    let name = format!("capture-{}-{cid}.pcap", r.name.replace(|c: char| !c.is_ascii_alphanumeric() && c != '-' && c != '_', "_"));
    Response::builder()
        .header(header::CONTENT_TYPE, "application/vnd.tcpdump.pcap")
        .header(header::CONTENT_DISPOSITION, format!("attachment; filename=\"{name}\""))
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::from(data))
        .map_err(|e| AppError::Internal(anyhow::Error::from(e)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn whose_packets_is_read_as_typed() {
        assert_eq!(parse_target(" 100.64.0.10 ").unwrap(), Target::Inside(Ipv4Addr::new(100, 64, 0, 10)));
        assert_eq!(parse_target("203.0.113.5:40000").unwrap(), Target::Public(Ipv4Addr::new(203, 0, 113, 5), 40000));
        assert_eq!(parse_target("maria@isp").unwrap(), Target::Login("maria@isp".into()));
        assert!(parse_target("").is_err());
        assert!(parse_target("100.64.0.0/24").is_err(), "a prefix");
        assert!(parse_target("2001:db8::1").is_err(), "IPv6");
        assert!(parse_target("two words").is_err());
    }
}
