//! Traffic by content (#141): a router's share of traffic per content of the catalog, over a
//! window, and the fleet's; and turning the counting on or off for a router. See
//! `crate::content_traffic`.

use axum::extract::{Path, Query, State};
use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

use crate::audit::{self, Entry};
use crate::auth::{ClientMeta, CurrentUser, Role};
use crate::content_traffic::{self, RouterCounting};
use crate::error::{AppError, AppResult};
use crate::AppState;

#[derive(Deserialize)]
pub struct WindowQuery {
    #[serde(default = "default_window")]
    window: String,
}

fn default_window() -> String {
    "24h".into()
}

/// A window's hours: 1h, 24h or 7d.
pub fn window_hours(w: &str) -> AppResult<i32> {
    match w {
        "1h" => Ok(1),
        "24h" => Ok(24),
        "7d" => Ok(24 * 7),
        _ => Err(AppError::BadRequest(format!("'{w}' is not a window: 1h, 24h or 7d"))),
    }
}

#[derive(Serialize, sqlx::FromRow)]
pub struct Row {
    /// None for "other", the traffic in no content.
    content_id: Option<Uuid>,
    key: Option<String>,
    name: Option<String>,
    color: Option<String>,
    shared: Option<bool>,
    bytes_in: i64,
    bytes_out: i64,
}

#[derive(Serialize)]
pub struct Share {
    window: String,
    /// The router's state: on, the box's sets, the last reading or why it failed. Absent for the fleet.
    #[serde(skip_serializing_if = "Option::is_none")]
    enabled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    counting: Option<RouterCounting>,
    /// Routers counting, for the fleet.
    routers: i64,
    rows: Vec<Row>,
}

const ROWS: &str = "
    SELECT NULLIF(t.content_id, '00000000-0000-0000-0000-000000000000'::uuid) AS content_id, c.key, c.name, c.color, c.shared,
           sum(t.bytes_in)::bigint AS bytes_in, sum(t.bytes_out)::bigint AS bytes_out
      FROM content_traffic t LEFT JOIN contents c ON c.id = t.content_id
     WHERE t.bucket >= now() - make_interval(hours => $1) AND ($2::uuid IS NULL OR t.router_id = $2)
       AND t.router_id = ANY($3)
     GROUP BY 1, 2, 3, 4, 5
     ORDER BY 6 DESC";

/// The routers the user may see.
async fn visible(st: &AppState, user: &CurrentUser) -> AppResult<Vec<Uuid>> {
    Ok(sqlx::query_scalar(
        "SELECT r.id FROM routers r WHERE $1 OR r.id NOT IN (SELECT router_id FROM router_access WHERE user_id = $2 AND role = 'none')",
    )
    .bind(user.global_role == Role::Admin)
    .bind(user.id)
    .fetch_all(&st.db)
    .await?)
}

pub async fn router(State(st): State<AppState>, user: CurrentUser, Path(id): Path<Uuid>, Query(q): Query<WindowQuery>) -> AppResult<Json<Share>> {
    let hours = window_hours(&q.window)?;
    let enabled: bool = sqlx::query_scalar("SELECT content_counting FROM routers WHERE id = $1")
        .bind(id)
        .fetch_optional(&st.db)
        .await?
        .ok_or_else(|| AppError::NotFound("router not found".into()))?;
    let _ = &user;
    let rows = sqlx::query_as::<_, Row>(ROWS).bind(hours).bind(Some(id)).bind(vec![id]).fetch_all(&st.db).await?;
    Ok(Json(Share { window: q.window, enabled: Some(enabled), counting: st.content_traffic.state(id), routers: i64::from(enabled), rows }))
}

pub async fn fleet(State(st): State<AppState>, user: CurrentUser, Query(q): Query<WindowQuery>) -> AppResult<Json<Share>> {
    let hours = window_hours(&q.window)?;
    let ids = visible(&st, &user).await?;
    let routers: i64 = sqlx::query_scalar("SELECT count(*) FROM routers WHERE content_counting AND id = ANY($1)").bind(&ids).fetch_one(&st.db).await?;
    let rows = sqlx::query_as::<_, Row>(ROWS).bind(hours).bind(None::<Uuid>).bind(&ids).fetch_all(&st.db).await?;
    Ok(Json(Share { window: q.window, enabled: None, counting: None, routers, rows }))
}

#[derive(Deserialize)]
pub struct Toggle {
    enabled: bool,
}

/// Turns counting by content on or off for a router: on, the catalog is pushed into its dataplane
/// as prefix sets; off, they are cleared from it.
pub async fn set(State(st): State<AppState>, user: CurrentUser, meta: ClientMeta, Path(id): Path<Uuid>, Json(t): Json<Toggle>) -> AppResult<Json<serde_json::Value>> {
    user.require(Role::Admin)?;
    let r = st.routers.get(id).await?;
    sqlx::query("UPDATE routers SET content_counting = $2 WHERE id = $1").bind(id).bind(t.enabled).execute(&st.db).await?;
    let mut warning = None;
    if t.enabled {
        content_traffic::turn_now(&st.db, &st.routers, &st.content_traffic, id).await;
        warning = st.content_traffic.state(id).and_then(|s| s.error);
    } else if let Err(e) = content_traffic::clear(&st.routers, &st.content_traffic, id).await {
        warning = Some(e);
    }
    audit::record(
        &st.db,
        Entry::by(&user, &meta, if t.enabled { "router.content_counting.on" } else { "router.content_counting.off" }).target(&r.name).router(id).details(json!({ "warning": warning })),
    )
    .await;
    Ok(Json(json!({ "enabled": t.enabled, "counting": st.content_traffic.state(id), "warning": warning })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_window_is_an_hour_a_day_or_a_week() {
        assert_eq!(window_hours("1h").unwrap(), 1);
        assert_eq!(window_hours("7d").unwrap(), 168);
        assert!(window_hours("2h").is_err());
    }
}
