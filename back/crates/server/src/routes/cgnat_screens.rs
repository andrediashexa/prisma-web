//! The rest of `show cgnat` as typed screens (Prisma 0.150.3, #63): ten reads of
//! `OperationalService`, each the VTY's screen as fields with the screen in `text`.
//! The translation lookup says which subscriber used a public address and port, so
//! it is an operator's and recorded, as the live log is (#49).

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

/// `LookupTranslation`'s request; what the box would refuse is a 422 here.
fn translation_request(q: &HashMap<String, String>) -> Result<LookupTranslationRequest, AppError> {
    let address = q.get("address").map(|s| s.trim()).unwrap_or_default();
    if address.parse::<std::net::IpAddr>().is_err() {
        return Err(AppError::BadRequest(format!("'{address}' is not a public address")));
    }
    let port = q.get("port").map(|s| s.trim()).unwrap_or_default();
    let port: u32 = match port.parse() {
        Ok(p) if (1..=65535).contains(&p) => p,
        _ => return Err(AppError::BadRequest(format!("'{port}' is not a port (1-65535)"))),
    };
    Ok(LookupTranslationRequest { public_address: address.to_string(), port, ..Default::default() })
}

/// Blocks a worker's slice can still hand out (#114): its blocks less those in use and those lent
/// to another worker, the figure Prisma 0.158.5 gives the MIB (#661). Never below 0.
fn free_blocks(c: &BlockCounts, lent: u32) -> u64 {
    c.blocks.saturating_sub(c.in_use).saturating_sub(u64::from(lent))
}

/// `show cgnat blocks` with what is left to hand out (#114): `free` on each worker and pool, and
/// `tightest`, the worker of a dynamic pool with the fewest blocks free - the one that refuses
/// first, since a subscriber draws only from its own worker's slice. `low` under 10% of its slice.
fn blocks_json(b: &ListBlocksResponse) -> Value {
    let mut v = to_json(b);
    let mut tightest: Option<(&str, u32, u64, u64)> = None;
    for (i, p) in b.pools.iter().enumerate() {
        let mut pool_free = 0;
        for (j, w) in p.workers.iter().enumerate() {
            let c = w.counts.unwrap_or_default();
            let free = free_blocks(&c, w.lent);
            pool_free += free;
            v["pools"][i]["workers"][j]["free"] = json!(free);
            if !p.reserve && c.blocks > 0 && tightest.is_none_or(|t| free < t.2) {
                tightest = Some((&p.pool, w.thread, free, c.blocks));
            }
        }
        if p.workers.is_empty() {
            pool_free = free_blocks(&p.total.unwrap_or_default(), 0);
        }
        v["pools"][i]["free"] = json!(pool_free);
    }
    v["tightest"] = match tightest {
        Some((pool, thread, free, blocks)) => json!({ "pool": pool, "thread": thread, "free": free, "blocks": blocks, "low": free * 10 < blocks }),
        None => Value::Null,
    };
    v
}

/// `show cgnat ha peer <file>` through GetHaStatus (Prisma 0.152.11, #95).
const PEER_PATH_SINCE: (u32, u32, u32) = (0, 152, 11);

/// The peer copy's path: empty for the default; else absolute, as the box requires.
fn ha_peer_path(q: &HashMap<String, String>) -> Result<String, AppError> {
    let p = q.get("peer_path").map(|p| p.trim()).unwrap_or_default();
    if !p.is_empty() && (!p.starts_with('/') || p.len() > 4096 || p.contains('\0')) {
        return Err(AppError::BadRequest("the peer copy's path is an absolute path on the router, at most 4096 bytes".into()));
    }
    Ok(p.to_string())
}

pub async fn screen(
    State(st): State<AppState>,
    user: CurrentUser,
    meta: ClientMeta,
    Path((id, screen)): Path<(Uuid, String)>,
    Query(q): Query<HashMap<String, String>>,
) -> AppResult<Json<Value>> {
    let r = st.routers.get(id).await?;
    let mut ops = r.ops();
    let v = match screen.as_str() {
        "translation" => {
            user.require(Role::Operator)?;
            let msg = translation_request(&q)?;
            let res = ops.lookup_translation(req(msg.clone())).await;
            let mut entry = Entry::by(&user, &meta, "router.translation")
                .target(&r.name)
                .router(id)
                .details(json!({ "public_address": msg.public_address, "port": msg.port }));
            if res.is_err() {
                entry = entry.failed();
            }
            audit::record(&st.db, entry).await;
            let t = res?.into_inner();
            let mut v = to_json(&t);
            v["source"] = json!(t.source().as_str_name().trim_start_matches("SOURCE_"));
            v
        }
        "top" => {
            let count = q.get("count").and_then(|c| c.parse().ok()).unwrap_or(0);
            to_json(&ops.list_top(req(ListTopRequest { count, ..Default::default() })).await?.into_inner())
        }
        "drops" => to_json(&ops.get_drops(req(GetDropsRequest {})).await?.into_inner()),
        "memory" => to_json(&ops.get_cgnat_memory(req(GetCgnatMemoryRequest {})).await?.into_inner()),
        "blocks" => blocks_json(&ops.list_blocks(req(ListBlocksRequest {})).await?.into_inner()),
        "identity" => to_json(&ops.get_identity(req(GetIdentityRequest {})).await?.into_inner()),
        "history" => {
            let h = ops.verify_history(req(VerifyHistoryRequest {})).await?.into_inner();
            let mut v = to_json(&h);
            v["verdict"] = json!(h.verdict().as_str_name().trim_start_matches("VERDICT_"));
            v
        }
        "algs" => to_json(&ops.list_algs(req(ListAlgsRequest {})).await?.into_inner()),
        "forwards" => {
            let pool = q.get("pool").map(|p| p.trim().to_string()).unwrap_or_default();
            to_json(&ops.list_forwards(req(ListForwardsRequest { pool, ..Default::default() })).await?.into_inner())
        }
        "ha" => {
            let peer_path = ha_peer_path(&q)?;
            // A box before 0.152.11 ignores the field and answers the default copy, as if it
            // were the one asked (#95): refuse there instead.
            if !peer_path.is_empty() {
                let release = ops.get_version(req(GetVersionRequest {})).await?.into_inner().release;
                if super::config::release_triplet(&release).is_none_or(|v| v < PEER_PATH_SINCE) {
                    return Err(AppError::Prisma(Box::new(tonic::Status::unimplemented(format!(
                        "Prisma {release} reads only the default peer copy: another path needs 0.152.11"
                    )))));
                }
            }
            to_json(&ops.get_ha_status(req(GetHaStatusRequest { peer_path })).await?.into_inner())
        }
        s => return Err(AppError::NotFound(format!("no CGNAT screen {s}"))),
    };
    Ok(Json(v))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn q(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    #[test]
    fn the_peer_path_is_absolute_or_empty() {
        assert_eq!(ha_peer_path(&q(&[])).unwrap(), "");
        assert_eq!(ha_peer_path(&q(&[("peer_path", " /var/lib/prisma/ha-peer.conf ")])).unwrap(), "/var/lib/prisma/ha-peer.conf");
        assert!(ha_peer_path(&q(&[("peer_path", "ha-peer.conf")])).is_err());
        assert!(ha_peer_path(&q(&[("peer_path", &format!("/{}", "a".repeat(4096)))])).is_err());
    }

    #[test]
    fn a_lookup_needs_a_public_address_and_a_port() {
        let r = translation_request(&q(&[("address", " 203.0.113.7 "), ("port", "40000")])).unwrap();
        assert_eq!((r.public_address.as_str(), r.port), ("203.0.113.7", 40000));
        assert!(translation_request(&q(&[("address", "nope"), ("port", "1")])).is_err());
        assert!(translation_request(&q(&[("address", "203.0.113.7"), ("port", "0")])).is_err());
        assert!(translation_request(&q(&[("address", "203.0.113.7")])).is_err());
    }

    #[test]
    fn free_blocks_leave_out_the_lent_and_the_tightest_worker_is_named() {
        let w = |thread, in_use, blocks, lent| WorkerBlocks { thread, counts: Some(BlockCounts { in_use, blocks, ..Default::default() }), lent };
        let dynamic = PoolBlocks { pool: "RFC6598".into(), workers: vec![w(1, 1_200, 2_048, 0), w(2, 1_900, 2_048, 64), w(3, 2_100, 2_048, 0)], ..Default::default() };
        let reserve = PoolBlocks { pool: "DET".into(), reserve: true, workers: vec![w(1, 99, 100, 0)], ..Default::default() };
        let v = blocks_json(&ListBlocksResponse { pools: vec![dynamic, reserve], ..Default::default() });
        let free: Vec<u64> = (0..3).map(|j| v["pools"][0]["workers"][j]["free"].as_u64().unwrap()).collect();
        assert_eq!(free, [848, 84, 0], "less in use and lent, never below 0");
        assert_eq!(v["pools"][0]["free"], 932);
        assert_eq!(v["tightest"], json!({ "pool": "RFC6598", "thread": 3, "free": 0, "blocks": 2048, "low": true }), "a reserve is never the tightest");
        let roomy = PoolBlocks { pool: "P".into(), workers: vec![w(1, 100, 1_000, 0)], ..Default::default() };
        assert_eq!(blocks_json(&ListBlocksResponse { pools: vec![roomy], ..Default::default() })["tightest"]["low"], false);
        assert_eq!(blocks_json(&ListBlocksResponse::default())["tightest"], Value::Null);
    }

    #[test]
    fn enums_read_by_name() {
        let t = Translation { source: translation::Source::Bpa as i32, ..Default::default() };
        assert_eq!(t.source().as_str_name().trim_start_matches("SOURCE_"), "BPA");
        let h = HistoryVerification { verdict: history_verification::Verdict::Intact as i32, ..Default::default() };
        assert_eq!(h.verdict().as_str_name().trim_start_matches("VERDICT_"), "INTACT");
    }
}
