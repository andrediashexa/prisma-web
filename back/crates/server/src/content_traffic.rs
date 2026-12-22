//! Traffic by content (#141), from Prisma 0.161.0's counters by named prefix set (#701).
//!
//! For each router an administrator turned it on for (`routers.content_counting`), every minute:
//! the catalog (#130) is pushed as prefix sets - one per enabled content, each prefix in the set of
//! the content a lookup would name, so the box's "longest prefix, first set" agrees with prisma-web -
//! when it changed or the box lost them (a dataplane restart); then the counters are read and what
//! each set took since the last reading is added to its 5-minute bucket. Turned off, the router's
//! sets are cleared. Nothing per subscriber is involved: the box counts by set only.

use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use chrono::{DateTime, Utc};
use prisma_proto::v1::{ListPrefixSetCountersRequest, PrefixSet, SetPrefixSetsRequest};
use serde::Serialize;
use sqlx::PgPool;
use uuid::Uuid;

use crate::contents::SOURCE_RANK;
use crate::grpc::{self, req};
use crate::registry::Registry;

/// How long a push may take: loading tens of thousands of prefixes is not a status read (#145).
const PUSH_TIMEOUT: Duration = Duration::from_secs(120);

/// The wait before trying a push again after `failures` in a row: 15 minutes, doubled each time,
/// at most 6 hours (#145).
pub fn backoff(failures: u32) -> chrono::Duration {
    let minutes = 15i64.saturating_mul(1i64 << failures.saturating_sub(1).min(5));
    chrono::Duration::minutes(minutes.min(360))
}

/// Whether the box holds exactly the sets prisma-web wants, by name: a push that timed out on
/// prisma-web's side may still have been carried out by the box (#145).
pub fn holds(counters: &prisma_proto::v1::ListPrefixSetCountersResponse, want: &Desired) -> bool {
    counters.loaded
        && counters.sets.len() == want.sets.len()
        && want.sets.iter().all(|w| counters.sets.iter().any(|c| c.name == w.name && c.prefixes as usize == w.prefixes.len()))
}

/// Buckets older than this are deleted.
const KEEP_DAYS: i32 = 8;
const EVERY: Duration = Duration::from_secs(60);

/// The name of a content's set on the box: "c-" and its id, which a name's rules allow.
pub fn set_name(id: Uuid) -> String {
    format!("c-{}", id.simple())
}

pub fn content_of_set(name: &str) -> Option<Uuid> {
    name.strip_prefix("c-").and_then(|s| Uuid::parse_str(s).ok())
}

/// The catalog as the box's sets, and a fingerprint of it.
pub struct Desired {
    pub sets: Vec<PrefixSet>,
    pub fingerprint: u64,
}

/// Every enabled content's prefixes, each given to the one content a lookup of it would name:
/// the more trusted source, then a shared CDN, then the name (the box keeps a prefix in the first
/// set it was pushed in, so no prefix is pushed twice).
pub async fn desired(db: &PgPool) -> Result<Desired, sqlx::Error> {
    let rows: Vec<(Uuid, String)> = sqlx::query_as(&format!(
        "SELECT DISTINCT ON (p.prefix) p.content_id, p.prefix::text
           FROM content_prefixes p JOIN contents c ON c.id = p.content_id AND c.enabled
          WHERE NOT (p.source = 'dns' AND EXISTS (SELECT 1 FROM content_prefixes q WHERE q.source = 'dns' AND q.prefix = p.prefix AND q.content_id <> p.content_id))
          ORDER BY p.prefix, {SOURCE_RANK}, c.shared DESC, c.name"
    ))
    .fetch_all(db)
    .await?;
    let mut by: std::collections::BTreeMap<Uuid, Vec<String>> = std::collections::BTreeMap::new();
    for (c, p) in rows {
        by.entry(c).or_default().push(p);
    }
    let sets: Vec<PrefixSet> = by.into_iter().map(|(c, prefixes)| PrefixSet { name: set_name(c), prefixes }).collect();
    let mut h = std::collections::hash_map::DefaultHasher::new();
    for s in &sets {
        s.name.hash(&mut h);
        s.prefixes.hash(&mut h);
    }
    Ok(Desired { sets, fingerprint: h.finish() })
}

/// What prisma-web knows of a router's counting.
#[derive(Clone, Debug, Default, Serialize)]
pub struct RouterCounting {
    /// When the box says its sets were loaded (unix seconds), 0 when none is.
    pub loaded_at: i64,
    pub sets: usize,
    pub prefixes: usize,
    pub last_read: Option<DateTime<Utc>>,
    /// Why the last push or read failed, in the box's words.
    pub error: Option<String>,
    /// Pushes failed in a row, and when the next is tried (#145): a failed push is not tried
    /// again every minute, since it holds the account's operational process on the box.
    pub failures: u32,
    pub retry_at: Option<DateTime<Utc>>,
    #[serde(skip)]
    fingerprint: u64,
    /// The counters at the last reading: set name -> (bytes in, bytes out).
    #[serde(skip)]
    last: HashMap<String, (u64, u64)>,
}

#[derive(Default)]
pub struct ContentTraffic {
    routers: Mutex<HashMap<Uuid, RouterCounting>>,
}

impl ContentTraffic {
    pub fn state(&self, id: Uuid) -> Option<RouterCounting> {
        self.routers.lock().unwrap().get(&id).cloned()
    }
}

/// What a reading adds: each set's bytes since the last one; nothing for a set first seen or one
/// whose counters went back (a restart that kept the same loaded_at should not happen, but a
/// reading never adds less than nothing).
pub fn deltas(last: &HashMap<String, (u64, u64)>, now: &HashMap<String, (u64, u64)>) -> Vec<(String, u64, u64)> {
    now.iter()
        .filter_map(|(name, &(i, o))| {
            let &(li, lo) = last.get(name)?;
            (i >= li && o >= lo && (i > li || o > lo)).then(|| (name.clone(), i - li, o - lo))
        })
        .collect()
}

/// The 5-minute bucket a moment falls in.
pub fn bucket(at: DateTime<Utc>) -> DateTime<Utc> {
    let s = at.timestamp();
    DateTime::from_timestamp(s - s.rem_euclid(300), 0).unwrap_or(at)
}

async fn record(db: &PgPool, router: Uuid, at: DateTime<Utc>, rows: &[(String, u64, u64)]) -> Result<(), sqlx::Error> {
    if rows.is_empty() {
        return Ok(());
    }
    let mut ids = Vec::new();
    let mut ins = Vec::new();
    let mut outs = Vec::new();
    for (name, i, o) in rows {
        let id = if name == "other" { Uuid::nil() } else if let Some(c) = content_of_set(name) { c } else { continue };
        ids.push(id);
        ins.push(*i as i64);
        outs.push(*o as i64);
    }
    sqlx::query(
        "INSERT INTO content_traffic (router_id, content_id, bucket, bytes_in, bytes_out)
         SELECT $1, c, $2, i, o FROM unnest($3::uuid[], $4::bigint[], $5::bigint[]) AS t(c, i, o)
         ON CONFLICT (router_id, content_id, bucket) DO UPDATE
            SET bytes_in = content_traffic.bytes_in + EXCLUDED.bytes_in, bytes_out = content_traffic.bytes_out + EXCLUDED.bytes_out",
    )
    .bind(router)
    .bind(bucket(at))
    .bind(&ids)
    .bind(&ins)
    .bind(&outs)
    .execute(db)
    .await?;
    Ok(())
}

fn status_text(e: &tonic::Status) -> String {
    match e.code() {
        tonic::Code::Unimplemented => "this router's Prisma has no counters by prefix set (0.161.0 or later)".into(),
        tonic::Code::PermissionDenied => format!("the router refused: {} (prisma-web's account must be an administrator)", e.message()),
        _ => e.message().to_string(),
    }
}

/// One router's turn: push when needed, then read.
async fn turn(db: &PgPool, routers: &Registry, state: &ContentTraffic, id: Uuid, want: &Desired) {
    let r = match routers.get(id).await {
        Ok(r) => r,
        Err(_) => return,
    };
    let mut known = state.routers.lock().unwrap().get(&id).cloned().unwrap_or_default();
    let read = r.ops().list_prefix_set_counters(req(ListPrefixSetCountersRequest {})).await;
    let counters = match read {
        Ok(c) => c.into_inner(),
        Err(e) => {
            known.error = Some(status_text(&e));
            state.routers.lock().unwrap().insert(id, known);
            return;
        }
    };
    let now_map = |c: &prisma_proto::v1::ListPrefixSetCountersResponse| -> HashMap<String, (u64, u64)> {
        let mut m: HashMap<String, (u64, u64)> = c.sets.iter().map(|s| (s.name.clone(), (s.bytes_in, s.bytes_out))).collect();
        if let Some(o) = &c.other {
            m.insert("other".into(), (o.bytes_in, o.bytes_out));
        }
        m
    };
    let lost = !counters.loaded || counters.loaded_at != known.loaded_at;
    // Sets the box already holds - put back by the box itself after a dataplane restart (Prisma
    // 0.161.4, #146), or a push that timed out here but that it carried out (#145): taken as
    // loaded, with a new baseline, not pushed again.
    if lost && holds(&counters, want) {
        known = RouterCounting {
            loaded_at: counters.loaded_at,
            sets: want.sets.len(),
            prefixes: want.sets.iter().map(|s| s.prefixes.len()).sum(),
            last_read: Some(Utc::now()),
            fingerprint: want.fingerprint,
            last: now_map(&counters),
            ..Default::default()
        };
        tracing::info!(router = %r.name, "content sets found loaded on the router: not pushed again");
        state.routers.lock().unwrap().insert(id, known);
        return;
    }
    if lost || known.fingerprint != want.fingerprint {
        if want.sets.is_empty() {
            known.error = Some("the catalog has no prefix yet".into());
            state.routers.lock().unwrap().insert(id, known);
            return;
        }
        if known.retry_at.is_some_and(|t| t > Utc::now()) {
            return;
        }
        // While it loads, the box's operational process for this account answers nothing else:
        // the status reads say busy, with the last figures, not offline.
        let _busy = routers.console_started(id);
        let pushed = r.ops().set_prefix_sets(grpc::req_with(SetPrefixSetsRequest { sets: want.sets.clone() }, PUSH_TIMEOUT)).await;
        drop(_busy);
        match pushed {
            Ok(_) => {
                // The baseline is what the fresh sets read now.
                let fresh = r.ops().list_prefix_set_counters(req(ListPrefixSetCountersRequest {})).await.map(|c| c.into_inner()).unwrap_or_default();
                known = RouterCounting {
                    loaded_at: fresh.loaded_at,
                    sets: want.sets.len(),
                    prefixes: want.sets.iter().map(|s| s.prefixes.len()).sum(),
                    last_read: Some(Utc::now()),
                    fingerprint: want.fingerprint,
                    last: now_map(&fresh),
                    ..Default::default()
                };
                tracing::info!(router = %r.name, sets = known.sets, prefixes = known.prefixes, "content sets pushed");
            }
            Err(e) => {
                known.failures += 1;
                let wait = backoff(known.failures);
                known.retry_at = Some(Utc::now() + wait);
                known.error = Some(status_text(&e));
                tracing::warn!(router = %r.name, failures = known.failures, retry_in_minutes = wait.num_minutes(), "pushing the content sets failed: {}", e.message());
            }
        }
        state.routers.lock().unwrap().insert(id, known);
        return;
    }
    let now = now_map(&counters);
    let rows = deltas(&known.last, &now);
    if let Err(e) = record(db, id, Utc::now(), &rows).await {
        tracing::warn!("recording traffic by content: {e}");
    }
    known.last = now;
    known.last_read = Some(Utc::now());
    known.error = None;
    state.routers.lock().unwrap().insert(id, known);
}

/// Clears a router's sets on the box (counting turned off).
pub async fn clear(routers: &Registry, state: &ContentTraffic, id: Uuid) -> Result<(), String> {
    state.routers.lock().unwrap().remove(&id);
    let r = routers.get(id).await.map_err(|e| e.to_string())?;
    let _busy = routers.console_started(id);
    r.ops().set_prefix_sets(grpc::req_with(SetPrefixSetsRequest { sets: vec![] }, PUSH_TIMEOUT)).await.map_err(|e| status_text(&e))?;
    Ok(())
}

/// One router's turn now, out of the minute's loop: right after counting is turned on.
pub async fn turn_now(db: &PgPool, routers: &Registry, state: &ContentTraffic, id: Uuid) {
    match desired(db).await {
        Ok(want) => turn(db, routers, state, id, &want).await,
        Err(e) => tracing::warn!("reading the catalog for the routers' sets: {e}"),
    }
}

pub async fn run(db: PgPool, routers: Arc<Registry>, state: Arc<ContentTraffic>) {
    let mut tick = tokio::time::interval(EVERY);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut n = 0u64;
    loop {
        tick.tick().await;
        n += 1;
        let ids: Vec<Uuid> = sqlx::query_scalar("SELECT id FROM routers WHERE content_counting").fetch_all(&db).await.unwrap_or_default();
        if !ids.is_empty() {
            let want = match desired(&db).await {
                Ok(w) => w,
                Err(e) => {
                    tracing::warn!("reading the catalog for the routers' sets: {e}");
                    continue;
                }
            };
            let online: HashMap<Uuid, bool> =
                routers.fleet_status().await.unwrap_or_default().into_iter().map(|s| (s.id, s.online && s.maintenance.is_none())).collect();
            for id in ids {
                if online.get(&id).copied().unwrap_or(false) {
                    turn(&db, &routers, &state, id, &want).await;
                }
            }
        }
        if n % 60 == 1 {
            let _ = sqlx::query("DELETE FROM content_traffic WHERE bucket < now() - make_interval(days => $1)").bind(KEEP_DAYS).execute(&db).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_set_is_named_after_its_content() {
        let id = Uuid::new_v4();
        let n = set_name(id);
        assert!(n.len() <= 63 && n.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'));
        assert_eq!(content_of_set(&n), Some(id));
        assert_eq!(content_of_set("other"), None);
    }

    #[test]
    fn a_reading_adds_what_each_set_took_since_the_last() {
        let last: HashMap<String, (u64, u64)> = [("a".into(), (100, 10)), ("b".into(), (50, 5)), ("c".into(), (9, 9))].into();
        let now: HashMap<String, (u64, u64)> = [("a".into(), (180, 12)), ("b".into(), (50, 5)), ("c".into(), (3, 9)), ("d".into(), (7, 7))].into();
        let mut d = deltas(&last, &now);
        d.sort();
        assert_eq!(d, vec![("a".to_string(), 80, 2)], "b did not move, c went back, d is new");
    }

    #[test]
    fn a_failed_push_waits_longer_each_time() {
        assert_eq!(backoff(1).num_minutes(), 15);
        assert_eq!(backoff(2).num_minutes(), 30);
        assert_eq!(backoff(4).num_minutes(), 120);
        assert_eq!(backoff(9).num_minutes(), 360, "at most 6 hours");
        assert_eq!(backoff(0).num_minutes(), 15);
    }

    #[test]
    fn a_box_that_holds_the_sets_is_not_pushed_again() {
        use prisma_proto::v1::{ListPrefixSetCountersResponse, PrefixSetCounters};
        let want = Desired { sets: vec![PrefixSet { name: "c-a".into(), prefixes: vec!["192.0.2.0/24".into(), "198.51.100.0/24".into()] }], fingerprint: 1 };
        let mut box_ = ListPrefixSetCountersResponse { loaded: true, sets: vec![PrefixSetCounters { name: "c-a".into(), prefixes: 2, ..Default::default() }], ..Default::default() };
        assert!(holds(&box_, &want));
        box_.sets[0].prefixes = 1;
        assert!(!holds(&box_, &want), "another set of the same name");
        box_.loaded = false;
        assert!(!holds(&box_, &want));
    }

    #[test]
    fn a_moment_falls_in_its_five_minutes() {
        let at = DateTime::from_timestamp(1_797_600_437, 0).unwrap();
        assert_eq!(bucket(at).timestamp(), 1_797_600_300);
    }
}
