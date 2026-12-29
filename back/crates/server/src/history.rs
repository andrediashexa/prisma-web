//! The charts' long history (#176): the traffic of each interface and the CGNAT's totals, stored
//! in PostgreSQL so a chart can show more than the last 24 hours, and any range in between.
//!
//! The memory (`telemetry`) keeps a day of 5-second samples, refilled from the box after a
//! restart. Each minute this writer stores the minutes that closed as one row each (the average
//! and the highest sample), and keeps each touched hour's row up to date from them. Minutes are
//! kept `HISTORY_MINUTE_DAYS` (7), hours `HISTORY_HOUR_DAYS` (400). A chart within the last 24 hours
//! reads the memory, as before; an older start reads the minutes while they are kept, else the
//! hours.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use chrono::{DateTime, Utc};
use sqlx::PgPool;
use uuid::Uuid;

use crate::registry::Registry;
use crate::telemetry::{CgnatMinute, CgnatSample, IfaceMinute, RatePoint, MAX_POINTS};

/// How long each resolution is kept, in days.
#[derive(Clone, Copy)]
pub struct Retention {
    pub minute_days: i64,
    pub hour_days: i64,
}

/// How many minutes before the last written one are written again: samples that arrived late.
const REWRITE: i64 = 3;

pub async fn run(db: PgPool, routers: Arc<Registry>, keep: Retention) {
    let mut written: HashMap<Uuid, DateTime<Utc>> = HashMap::new();
    let mut n: u64 = 0;
    loop {
        // A few seconds into each minute, so the one that closed is whole.
        let now = Utc::now();
        let into = (now.timestamp().rem_euclid(60)) as u64;
        tokio::time::sleep(Duration::from_secs((65 - into) % 60 + 1)).await;
        let now = Utc::now();
        let ids = routers.telemetry.ids();
        for id in &ids {
            // The first time, the memory's whole day.
            let since = written.get(id).map_or(now - chrono::Duration::hours(24), |t| *t - chrono::Duration::minutes(REWRITE));
            let (ifaces, cgnat, _) = routers.telemetry.minutes(*id, since, now);
            if ifaces.is_empty() && cgnat.is_empty() {
                continue;
            }
            match store(&db, *id, &ifaces, &cgnat).await {
                Ok(()) => {
                    written.insert(*id, now);
                }
                Err(e) => tracing::warn!(router = %id, error = %e, "could not store the charts' history"),
            }
        }
        written.retain(|id, _| ids.contains(id));
        if n % 60 == 0 {
            prune(&db, keep).await;
        }
        n += 1;
    }
}

fn hour_of(t: DateTime<Utc>) -> DateTime<Utc> {
    DateTime::from_timestamp(t.timestamp().div_euclid(3600) * 3600, 0).unwrap()
}

/// Stores the minutes, and the hours they touched again from every minute of each.
async fn store(db: &PgPool, id: Uuid, ifaces: &[IfaceMinute], cgnat: &[CgnatMinute]) -> sqlx::Result<()> {
    let i64s = |f: &dyn Fn(&IfaceMinute) -> u64| ifaces.iter().map(|m| f(m).min(i64::MAX as u64) as i64).collect::<Vec<i64>>();
    let mut tx = db.begin().await?;
    if !ifaces.is_empty() {
        sqlx::query(
            "INSERT INTO traffic_minute (router_id, iface, at, rx_bps, tx_bps, rx_peak, tx_peak)
             SELECT $1::uuid, * FROM UNNEST($2::text[], $3::timestamptz[], $4::int8[], $5::int8[], $6::int8[], $7::int8[])
             ON CONFLICT (router_id, iface, at) DO UPDATE SET rx_bps = EXCLUDED.rx_bps, tx_bps = EXCLUDED.tx_bps,
                 rx_peak = EXCLUDED.rx_peak, tx_peak = EXCLUDED.tx_peak",
        )
        .bind(id)
        .bind(ifaces.iter().map(|m| m.iface.clone()).collect::<Vec<_>>())
        .bind(ifaces.iter().map(|m| m.at).collect::<Vec<_>>())
        .bind(i64s(&|m| m.rx_bps))
        .bind(i64s(&|m| m.tx_bps))
        .bind(i64s(&|m| m.rx_peak))
        .bind(i64s(&|m| m.tx_peak))
        .execute(&mut *tx)
        .await?;
        let from = hour_of(ifaces.iter().map(|m| m.at).min().unwrap());
        sqlx::query(
            "INSERT INTO traffic_hour (router_id, iface, at, rx_bps, tx_bps, rx_peak, tx_peak)
             SELECT router_id, iface, date_bin('1 hour', at, TIMESTAMPTZ '2000-01-01 00:00:00+00') AS h,
                    avg(rx_bps)::int8, avg(tx_bps)::int8, max(rx_peak), max(tx_peak)
             FROM traffic_minute WHERE router_id = $1 AND at >= $2 GROUP BY router_id, iface, h
             ON CONFLICT (router_id, iface, at) DO UPDATE SET rx_bps = EXCLUDED.rx_bps, tx_bps = EXCLUDED.tx_bps,
                 rx_peak = EXCLUDED.rx_peak, tx_peak = EXCLUDED.tx_peak",
        )
        .bind(id)
        .bind(from)
        .execute(&mut *tx)
        .await?;
    }
    if !cgnat.is_empty() {
        let col = |f: &dyn Fn(&CgnatMinute) -> u64| cgnat.iter().map(|m| f(m).min(i64::MAX as u64) as i64).collect::<Vec<i64>>();
        sqlx::query(
            "INSERT INTO cgnat_minute (router_id, at, subscribers, ports_in_use, sessions, sessions_peak, refusals)
             SELECT $1::uuid, * FROM UNNEST($2::timestamptz[], $3::int8[], $4::int8[], $5::int8[], $6::int8[], $7::int8[])
             ON CONFLICT (router_id, at) DO UPDATE SET subscribers = EXCLUDED.subscribers, ports_in_use = EXCLUDED.ports_in_use,
                 sessions = EXCLUDED.sessions, sessions_peak = EXCLUDED.sessions_peak, refusals = EXCLUDED.refusals",
        )
        .bind(id)
        .bind(cgnat.iter().map(|m| m.at).collect::<Vec<_>>())
        .bind(col(&|m| m.subscribers))
        .bind(col(&|m| m.ports_in_use))
        .bind(col(&|m| m.sessions))
        .bind(col(&|m| m.sessions_peak))
        .bind(col(&|m| m.refusals))
        .execute(&mut *tx)
        .await?;
        let from = hour_of(cgnat.iter().map(|m| m.at).min().unwrap());
        sqlx::query(
            "INSERT INTO cgnat_hour (router_id, at, subscribers, ports_in_use, sessions, sessions_peak, refusals)
             SELECT router_id, date_bin('1 hour', at, TIMESTAMPTZ '2000-01-01 00:00:00+00') AS h,
                    avg(subscribers)::int8, avg(ports_in_use)::int8, avg(sessions)::int8, max(sessions_peak), max(refusals)
             FROM cgnat_minute WHERE router_id = $1 AND at >= $2 GROUP BY router_id, h
             ON CONFLICT (router_id, at) DO UPDATE SET subscribers = EXCLUDED.subscribers, ports_in_use = EXCLUDED.ports_in_use,
                 sessions = EXCLUDED.sessions, sessions_peak = EXCLUDED.sessions_peak, refusals = EXCLUDED.refusals",
        )
        .bind(id)
        .bind(from)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await
}

async fn prune(db: &PgPool, keep: Retention) {
    for (table, days) in [("traffic_minute", keep.minute_days), ("cgnat_minute", keep.minute_days), ("traffic_hour", keep.hour_days), ("cgnat_hour", keep.hour_days)] {
        if let Err(e) = sqlx::query(&format!("DELETE FROM {table} WHERE at < now() - make_interval(days => $1)")).bind(days as i32).execute(db).await {
            tracing::warn!(table, error = %e, "could not prune the charts' history");
        }
    }
}

/// Which stored resolution serves a window starting at `from`, and its step for at most
/// `MAX_POINTS` points: whole minutes, or whole hours.
pub fn plan(from: DateTime<Utc>, to: DateTime<Utc>, now: DateTime<Utc>, keep: Retention) -> (&'static str, i64) {
    // A few minutes' slack: "the last 7 days" starts a moment before the route's now.
    let minute = from >= now - chrono::Duration::days(keep.minute_days) - chrono::Duration::minutes(5);
    let base = if minute { 60 } else { 3600 };
    let span = (to - from).num_seconds().max(base);
    let step = (span + MAX_POINTS as i64 - 1) / MAX_POINTS as i64;
    let step = ((step + base - 1) / base).max(1) * base;
    (if minute { "minute" } else { "hour" }, step)
}

pub async fn traffic(db: &PgPool, id: Uuid, iface: &str, from: DateTime<Utc>, to: DateTime<Utc>, keep: Retention) -> sqlx::Result<(u32, Vec<RatePoint>, &'static str)> {
    let (res, step) = plan(from, to, Utc::now(), keep);
    let rows: Vec<(DateTime<Utc>, i64, i64, i64, i64)> = sqlx::query_as(&format!(
        "SELECT date_bin(make_interval(secs => $5), at, TIMESTAMPTZ '2000-01-01 00:00:00+00') AS b,
                avg(rx_bps)::int8, avg(tx_bps)::int8, max(rx_peak), max(tx_peak)
         FROM traffic_{res} WHERE router_id = $1 AND iface = $2 AND at >= $3 AND at < $4 GROUP BY b ORDER BY b"
    ))
    .bind(id)
    .bind(iface)
    .bind(from)
    .bind(to)
    .bind(step as f64)
    .fetch_all(db)
    .await?;
    let points = rows
        .into_iter()
        .map(|(b, rx, tx, rxp, txp)| RatePoint {
            timestamp: (b + chrono::Duration::seconds(step)).min(to),
            rx_bps: rx.max(0) as u64,
            tx_bps: tx.max(0) as u64,
            rx_peak: rxp.max(0) as u64,
            tx_peak: txp.max(0) as u64,
        })
        .collect();
    Ok((step as u32, points, res))
}

pub async fn cgnat(db: &PgPool, id: Uuid, from: DateTime<Utc>, to: DateTime<Utc>, keep: Retention) -> sqlx::Result<(u32, Vec<CgnatSample>, &'static str)> {
    let (res, step) = plan(from, to, Utc::now(), keep);
    let rows: Vec<(DateTime<Utc>, i64, i64, i64, i64)> = sqlx::query_as(&format!(
        "SELECT date_bin(make_interval(secs => $4), at, TIMESTAMPTZ '2000-01-01 00:00:00+00') AS b,
                avg(subscribers)::int8, avg(ports_in_use)::int8, avg(sessions)::int8, max(refusals)
         FROM cgnat_{res} WHERE router_id = $1 AND at >= $2 AND at < $3 GROUP BY b ORDER BY b"
    ))
    .bind(id)
    .bind(from)
    .bind(to)
    .bind(step as f64)
    .fetch_all(db)
    .await?;
    let points = rows
        .into_iter()
        .map(|(b, subscribers, ports, sessions, refusals)| CgnatSample {
            timestamp: (b + chrono::Duration::seconds(step)).min(to),
            subscribers: subscribers.max(0) as u64,
            ports_in_use: ports.max(0) as u64,
            sessions: sessions.max(0) as u64,
            refusals: refusals.max(0) as u64,
        })
        .collect();
    Ok((step as u32, points, res))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn t(s: &str) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339(s).unwrap().with_timezone(&Utc)
    }

    #[test]
    fn a_window_reads_the_minutes_while_kept_else_the_hours() {
        let keep = Retention { minute_days: 7, hour_days: 400 };
        let now = t("2026-12-29T12:00:00Z");
        // 7 days of minutes: 56-minute steps, at most 180 points.
        assert_eq!(plan(now - chrono::Duration::days(7), now, now, keep), ("minute", 3360));
        // "The last 7 days", asked a moment before.
        assert_eq!(plan(now - chrono::Duration::days(7) - chrono::Duration::seconds(1), now, now, keep).0, "minute");
        // 2 days, a week ago: still minutes.
        assert_eq!(plan(now - chrono::Duration::days(6), now - chrono::Duration::days(4), now, keep).0, "minute");
        // 30 days: hours, in 4-hour steps.
        assert_eq!(plan(now - chrono::Duration::days(30), now, now, keep), ("hour", 4 * 3600));
        // A year: 49-hour steps.
        let (res, step) = plan(now - chrono::Duration::days(365), now, now, keep);
        assert_eq!((res, step), ("hour", 49 * 3600));
        assert!(365 * 86400 / step <= MAX_POINTS as i64);
        // An hour of last month: one point an hour at the least.
        assert_eq!(plan(now - chrono::Duration::days(30), now - chrono::Duration::days(30) + chrono::Duration::hours(1), now, keep), ("hour", 3600));
    }
}
