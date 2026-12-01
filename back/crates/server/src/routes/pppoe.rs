//! The BNG's PPPoE sessions (Prisma 0.155.7, #98): `show pppoe sessions`, `session <id>`,
//! `summary`, `history` and `history verify`, typed, each with the box's screen in `text`.
//! The history says who held an inside address and when, so it is an operator's and
//! recorded, as the CGNAT translation lookup is (#49, #63).

use std::collections::HashMap;

use axum::extract::{Path, Query, State};
use axum::Json;
use prisma_proto::v1::*;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::audit::{self, Entry};
use crate::auth::{ClientMeta, CurrentUser, Role};
use crate::error::{AppError, AppResult};
use crate::grpc::req;
use crate::AppState;

fn to_json<T: serde::Serialize>(v: &T) -> Value {
    serde_json::to_value(v).unwrap_or(Value::Null)
}

/// A box before 0.155.7 has no typed PPPoE: say so rather than the bare UNIMPLEMENTED.
fn before_bng(s: tonic::Status) -> AppError {
    if s.code() == tonic::Code::Unimplemented {
        AppError::Prisma(Box::new(tonic::Status::unimplemented("this router has no PPPoE through its API: it needs Prisma 0.155.7")))
    } else {
        s.into()
    }
}

/// A session id as the box takes it: 16 hexadecimal digits, lower case.
fn session_id(s: &str) -> Result<String, AppError> {
    let s = s.trim().to_ascii_lowercase();
    if s.len() == 16 && s.bytes().all(|b| b.is_ascii_hexdigit()) {
        Ok(s)
    } else {
        Err(AppError::BadRequest(format!("'{s}' is not a session id (16 hexadecimal digits)")))
    }
}

/// `ListPppoeHistory`'s filters; what the box would refuse for its form is a 422 here. The
/// times (`at`, `since`) are the box's to read, in `show log`'s syntax.
fn history_request(q: &HashMap<String, String>) -> Result<ListPppoeHistoryRequest, AppError> {
    let get = |k: &str| q.get(k).map(|v| v.trim().to_string()).unwrap_or_default();
    let (user, address, at, since) = (get("user"), get("address"), get("at"), get("since"));
    if !address.is_empty() && address.parse::<std::net::IpAddr>().is_err() {
        return Err(AppError::BadRequest(format!("'{address}' is not an address")));
    }
    let session = get("session_id");
    let session_id = if session.is_empty() { session } else { session_id(&session)? };
    if !at.is_empty() && !since.is_empty() {
        return Err(AppError::BadRequest("an instant (at) or a period (since), not both".into()));
    }
    let last = match get("last").as_str() {
        "" => 0,
        l => match l.parse::<u32>() {
            Ok(n) if (1..=2000).contains(&n) => n,
            _ => return Err(AppError::BadRequest(format!("last is 1 to 2000, not '{l}'"))),
        },
    };
    Ok(ListPppoeHistoryRequest { user, address, session_id, at, since, last })
}

pub async fn sessions(State(st): State<AppState>, _: CurrentUser, Path(id): Path<Uuid>) -> AppResult<Json<PppoeSessions>> {
    let r = st.routers.get(id).await?;
    Ok(Json(r.ops().list_pppoe_sessions(req(ListPppoeSessionsRequest {})).await.map_err(before_bng)?.into_inner()))
}

pub async fn session(State(st): State<AppState>, _: CurrentUser, Path((id, sid)): Path<(Uuid, String)>) -> AppResult<Json<PppoeSessionDetail>> {
    let session_id = session_id(&sid)?;
    let r = st.routers.get(id).await?;
    Ok(Json(r.ops().get_pppoe_session(req(GetPppoeSessionRequest { session_id })).await.map_err(before_bng)?.into_inner()))
}

pub async fn summary(State(st): State<AppState>, _: CurrentUser, Path(id): Path<Uuid>) -> AppResult<Json<PppoeSummary>> {
    let r = st.routers.get(id).await?;
    Ok(Json(r.ops().get_pppoe_summary(req(GetPppoeSummaryRequest {})).await.map_err(before_bng)?.into_inner()))
}

/// Who held which inside address, when: an operator's, and recorded with its filters.
pub async fn history(
    State(st): State<AppState>,
    user: CurrentUser,
    meta: ClientMeta,
    Path(id): Path<Uuid>,
    Query(q): Query<HashMap<String, String>>,
) -> AppResult<Json<PppoeHistory>> {
    user.require(Role::Operator)?;
    let msg = history_request(&q)?;
    let r = st.routers.get(id).await?;
    let res = r.ops().list_pppoe_history(req(msg.clone())).await;
    let mut entry = Entry::by(&user, &meta, "router.pppoe-history").target(&r.name).router(id).details(json!({
        "user": msg.user, "address": msg.address, "session_id": msg.session_id, "at": msg.at, "since": msg.since, "last": msg.last,
    }));
    if res.is_err() {
        entry = entry.failed();
    }
    audit::record(&st.db, entry).await;
    Ok(Json(res.map_err(before_bng)?.into_inner()))
}

/// The session trail's hash chain checked; the verdict by name.
pub async fn verify(State(st): State<AppState>, _: CurrentUser, Path(id): Path<Uuid>) -> AppResult<Json<Value>> {
    let r = st.routers.get(id).await?;
    let h = r.ops().verify_pppoe_history(req(VerifyPppoeHistoryRequest {})).await.map_err(before_bng)?.into_inner();
    let mut v = to_json(&h);
    v["verdict"] = json!(h.verdict().as_str_name().trim_start_matches("VERDICT_"));
    Ok(Json(v))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn q(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    #[test]
    fn a_session_id_is_16_hex_digits() {
        assert_eq!(session_id(" 0A1B2C3D4E5F6071 ").unwrap(), "0a1b2c3d4e5f6071");
        assert!(session_id("0a1b2c3d4e5f607").is_err());
        assert!(session_id("0a1b2c3d4e5f607g").is_err());
    }

    #[test]
    fn the_history_filters_are_checked_before_the_box() {
        let r = history_request(&q(&[("user", " alice "), ("address", "100.64.0.10"), ("since", "2d"), ("last", "10")])).unwrap();
        assert_eq!((r.user.as_str(), r.address.as_str(), r.since.as_str(), r.last), ("alice", "100.64.0.10", "2d", 10));
        assert!(history_request(&q(&[("address", "2001:db8:100::1")])).is_ok(), "an IPv6 address since 0.155.12");
        assert!(history_request(&q(&[("address", "nope")])).is_err());
        assert!(history_request(&q(&[("at", "1h"), ("since", "2d")])).is_err());
        assert!(history_request(&q(&[("last", "0")])).is_err());
        assert!(history_request(&q(&[("last", "2001")])).is_err());
        assert!(history_request(&q(&[("session_id", "xyz")])).is_err());
        assert_eq!(history_request(&q(&[])).unwrap().last, 0, "no filter: the box's default");
    }

    #[test]
    fn a_box_before_the_bng_says_which_release() {
        let e = before_bng(tonic::Status::unimplemented(""));
        assert!(matches!(&e, AppError::Prisma(s) if s.message().contains("0.155.7")));
    }
}
