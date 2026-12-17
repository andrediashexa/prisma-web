//! The catalog of contents and the lookup of an address's content (#130). See `crate::contents`.

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use uuid::Uuid;

use crate::audit::{self, Entry};
use crate::auth::{ClientMeta, CurrentUser, Role};
use crate::contents::{self, lookup_key, normalize, SOURCE_RANK};
use crate::error::{AppError, AppResult};
use crate::AppState;

#[derive(Serialize, sqlx::FromRow)]
pub struct ContentView {
    id: Uuid,
    key: Option<String>,
    name: String,
    color: String,
    shared: bool,
    asns: Vec<i64>,
    domains: Vec<String>,
    enabled: bool,
    updated_at: DateTime<Utc>,
    /// Prefixes per source: {"manual": n, "list": n, ...}.
    prefixes: Value,
    /// Each source's last refresh: [{source, at, ok, prefixes, error}].
    refresh: Value,
}

#[derive(Serialize)]
pub struct Catalog {
    contents: Vec<ContentView>,
    refreshing: bool,
    /// Whether prisma-web refreshes the catalog by itself (CONTENT_REFRESH).
    auto_refresh: bool,
    /// The published lists of the shipped contents, by key.
    lists: Map<String, Value>,
}

const SELECT: &str = "
    SELECT c.id, c.key, c.name, c.color, c.shared, c.asns, c.domains, c.enabled, c.updated_at,
           COALESCE((SELECT jsonb_object_agg(source, n) FROM
                     (SELECT source, count(*) AS n FROM content_prefixes WHERE content_id = c.id GROUP BY source) s), '{}') AS prefixes,
           COALESCE((SELECT jsonb_agg(jsonb_build_object('source', r.source, 'at', r.at, 'ok', r.ok, 'prefixes', r.prefixes, 'error', r.error) ORDER BY r.source)
                       FROM content_refresh r WHERE r.content_id = c.id), '[]') AS refresh
      FROM contents c";

pub async fn list(State(st): State<AppState>, _user: CurrentUser) -> AppResult<Json<Catalog>> {
    let contents = sqlx::query_as::<_, ContentView>(&format!("{SELECT} ORDER BY c.key IS NULL, lower(c.name)")).fetch_all(&st.db).await?;
    let lists = contents::BUILTIN
        .iter()
        .filter_map(|b| b.list.map(|l| (b.key.to_string(), json!(l.urls()))))
        .collect();
    Ok(Json(Catalog { contents, refreshing: contents::refreshing(), auto_refresh: st.cfg.content_refresh, lists }))
}

async fn fetch(st: &AppState, id: Uuid) -> AppResult<ContentView> {
    sqlx::query_as::<_, ContentView>(&format!("{SELECT} WHERE c.id = $1"))
        .bind(id)
        .fetch_optional(&st.db)
        .await?
        .ok_or_else(|| AppError::NotFound("no such content".into()))
}

#[derive(Serialize, sqlx::FromRow)]
pub struct Match {
    content_id: Uuid,
    key: Option<String>,
    name: String,
    color: String,
    shared: bool,
    prefix: String,
    source: String,
}

#[derive(Deserialize)]
pub struct LookupQuery {
    address: String,
}

#[derive(Serialize)]
pub struct Lookup {
    address: String,
    /// The content it is, by the more trusted source then the longest prefix; None when unknown.
    content: Option<Match>,
    /// Every content prefix holding it, in that order.
    matches: Vec<Match>,
}

pub async fn lookup(State(st): State<AppState>, _user: CurrentUser, Query(q): Query<LookupQuery>) -> AppResult<Json<Lookup>> {
    let key = lookup_key(&q.address).ok_or_else(|| AppError::BadRequest(format!("'{}' is not an address or a prefix", q.address.trim())))?;
    let matches = sqlx::query_as::<_, Match>(&format!(
        "SELECT c.id AS content_id, c.key, c.name, c.color, c.shared, p.prefix::text AS prefix, p.source
           FROM content_prefixes p JOIN contents c ON c.id = p.content_id AND c.enabled
          WHERE p.prefix >>= $1::inet
          ORDER BY {SOURCE_RANK}, masklen(p.prefix) DESC, c.shared DESC, c.name
          LIMIT 50"
    ))
    .bind(&key)
    .fetch_all(&st.db)
    .await?;
    let mut it = matches.into_iter();
    let content = it.next();
    let mut matches: Vec<Match> = it.collect();
    if let Some(c) = &content {
        matches.insert(0, Match { content_id: c.content_id, key: c.key.clone(), name: c.name.clone(), color: c.color.clone(), shared: c.shared, prefix: c.prefix.clone(), source: c.source.clone() });
    }
    Ok(Json(Lookup { address: key, content, matches }))
}

#[derive(Deserialize)]
pub struct ClassifyRequest {
    addresses: Vec<String>,
}

#[derive(Serialize, sqlx::FromRow)]
pub struct Classified {
    address: String,
    content_id: Uuid,
    key: Option<String>,
    name: String,
    color: String,
    shared: bool,
    prefix: String,
    source: String,
}

/// Many addresses or prefixes at once (a table's): only those with a content are answered, each
/// as given.
pub async fn classify(State(st): State<AppState>, _user: CurrentUser, Json(req): Json<ClassifyRequest>) -> AppResult<Json<Vec<Classified>>> {
    if req.addresses.len() > 2000 {
        return Err(AppError::BadRequest("at most 2000 addresses at once".into()));
    }
    let (given, keys): (Vec<String>, Vec<String>) = req.addresses.iter().filter_map(|a| lookup_key(a).map(|k| (a.clone(), k))).unzip();
    if given.is_empty() {
        return Ok(Json(vec![]));
    }
    let rows = sqlx::query_as::<_, Classified>(&format!(
        "SELECT DISTINCT ON (a.given) a.given AS address, c.id AS content_id, c.key, c.name, c.color, c.shared,
                p.prefix::text AS prefix, p.source
           FROM unnest($1::text[], $2::text[]) AS a(given, k)
           JOIN content_prefixes p ON p.prefix >>= a.k::inet
           JOIN contents c ON c.id = p.content_id AND c.enabled
          ORDER BY a.given, {SOURCE_RANK}, masklen(p.prefix) DESC, c.shared DESC, c.name"
    ))
    .bind(&given)
    .bind(&keys)
    .fetch_all(&st.db)
    .await?;
    Ok(Json(rows))
}

#[derive(Deserialize)]
pub struct PrefixQuery {
    source: Option<String>,
    #[serde(default = "default_limit")]
    limit: i64,
}

fn default_limit() -> i64 {
    500
}

#[derive(Serialize, sqlx::FromRow)]
pub struct PrefixRow {
    prefix: String,
    source: String,
    seen_at: DateTime<Utc>,
}

#[derive(Serialize)]
pub struct Prefixes {
    total: i64,
    prefixes: Vec<PrefixRow>,
}

pub async fn prefixes(State(st): State<AppState>, _user: CurrentUser, Path(id): Path<Uuid>, Query(q): Query<PrefixQuery>) -> AppResult<Json<Prefixes>> {
    fetch(&st, id).await?;
    let source = q.source.filter(|s| !s.is_empty());
    let total: i64 = sqlx::query_scalar("SELECT count(*) FROM content_prefixes WHERE content_id = $1 AND ($2::text IS NULL OR source = $2)")
        .bind(id)
        .bind(&source)
        .fetch_one(&st.db)
        .await?;
    let prefixes = sqlx::query_as::<_, PrefixRow>(&format!(
        "SELECT p.prefix::text AS prefix, p.source, p.seen_at FROM content_prefixes p
          WHERE p.content_id = $1 AND ($2::text IS NULL OR p.source = $2)
          ORDER BY {SOURCE_RANK}, family(p.prefix), p.prefix LIMIT $3"
    ))
    .bind(id)
    .bind(&source)
    .bind(q.limit.clamp(1, 5000))
    .fetch_all(&st.db)
    .await?;
    Ok(Json(Prefixes { total, prefixes }))
}

#[derive(Deserialize)]
pub struct ContentForm {
    name: Option<String>,
    color: Option<String>,
    shared: Option<bool>,
    asns: Option<Vec<i64>>,
    domains: Option<Vec<String>>,
    enabled: Option<bool>,
}

fn check_name(name: &str) -> AppResult<String> {
    let n = name.trim();
    if n.is_empty() || n.chars().count() > 60 {
        return Err(AppError::BadRequest("a content's name is 1 to 60 characters".into()));
    }
    Ok(n.to_string())
}

fn check_color(c: &str) -> AppResult<String> {
    let c = c.trim().to_lowercase();
    if c.len() == 7 && c.starts_with('#') && c[1..].chars().all(|x| x.is_ascii_hexdigit()) {
        Ok(c)
    } else {
        Err(AppError::BadRequest(format!("'{c}' is not a colour as #rrggbb")))
    }
}

fn check_asns(asns: &[i64]) -> AppResult<Vec<i64>> {
    let mut out: Vec<i64> = Vec::new();
    for a in asns {
        if !(1..=4_294_967_295).contains(a) || (64_512..=65_534).contains(a) || (4_200_000_000..=4_294_967_294).contains(a) {
            return Err(AppError::BadRequest(format!("AS{a} is not a public autonomous system")));
        }
        if !out.contains(a) {
            out.push(*a);
        }
    }
    if out.len() > 50 {
        return Err(AppError::BadRequest("at most 50 autonomous systems a content".into()));
    }
    Ok(out)
}

fn check_domains(domains: &[String]) -> AppResult<Vec<String>> {
    let mut out: Vec<String> = Vec::new();
    for d in domains {
        let d = d.trim().trim_start_matches("*.").trim_end_matches('.').to_lowercase();
        if d.is_empty() {
            continue;
        }
        let ok = d.len() <= 253
            && d.contains('.')
            && d.split('.').all(|l| !l.is_empty() && l.len() <= 63 && l.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') && !l.starts_with('-') && !l.ends_with('-'));
        if !ok {
            return Err(AppError::BadRequest(format!("'{d}' is not a domain")));
        }
        if !out.contains(&d) {
            out.push(d);
        }
    }
    if out.len() > 200 {
        return Err(AppError::BadRequest("at most 200 domains a content".into()));
    }
    Ok(out)
}

pub async fn create(
    State(st): State<AppState>,
    user: CurrentUser,
    meta: ClientMeta,
    Json(f): Json<ContentForm>,
) -> AppResult<(StatusCode, Json<ContentView>)> {
    user.require_global(Role::Admin)?;
    let name = check_name(f.name.as_deref().unwrap_or_default())?;
    let color = check_color(f.color.as_deref().unwrap_or("#8b5cf6"))?;
    let asns = check_asns(f.asns.as_deref().unwrap_or_default())?;
    let domains = check_domains(f.domains.as_deref().unwrap_or_default())?;
    let exists: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM contents WHERE lower(name) = lower($1))").bind(&name).fetch_one(&st.db).await?;
    if exists {
        return Err(AppError::Conflict(format!("a content '{name}' already exists")));
    }
    let id: Uuid = sqlx::query_scalar("INSERT INTO contents (name, color, shared, asns, domains, enabled) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id")
        .bind(&name)
        .bind(&color)
        .bind(f.shared.unwrap_or(false))
        .bind(&asns)
        .bind(&domains)
        .bind(f.enabled.unwrap_or(true))
        .fetch_one(&st.db)
        .await?;
    audit::record(&st.db, Entry::by(&user, &meta, "content.create").target(&name).details(json!({ "asns": asns, "domains": domains }))).await;
    Ok((StatusCode::CREATED, Json(fetch(&st, id).await?)))
}

pub async fn update(
    State(st): State<AppState>,
    user: CurrentUser,
    meta: ClientMeta,
    Path(id): Path<Uuid>,
    Json(f): Json<ContentForm>,
) -> AppResult<Json<ContentView>> {
    user.require_global(Role::Admin)?;
    let before = fetch(&st, id).await?;
    let name = f.name.as_deref().map(check_name).transpose()?.unwrap_or(before.name.clone());
    let color = f.color.as_deref().map(check_color).transpose()?.unwrap_or(before.color.clone());
    let asns = f.asns.as_deref().map(check_asns).transpose()?.unwrap_or(before.asns.clone());
    let domains = f.domains.as_deref().map(check_domains).transpose()?.unwrap_or(before.domains.clone());
    let shared = f.shared.unwrap_or(before.shared);
    let enabled = f.enabled.unwrap_or(before.enabled);
    if name.to_lowercase() != before.name.to_lowercase() {
        let exists: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM contents WHERE lower(name) = lower($1) AND id <> $2)")
            .bind(&name)
            .bind(id)
            .fetch_one(&st.db)
            .await?;
        if exists {
            return Err(AppError::Conflict(format!("a content '{name}' already exists")));
        }
    }
    let mut changes = Map::new();
    let mut note = |k: &str, from: Value, to: Value| {
        if from != to {
            changes.insert(k.into(), json!({ "from": from, "to": to }));
        }
    };
    note("name", json!(before.name), json!(name));
    note("color", json!(before.color), json!(color));
    note("asns", json!(before.asns), json!(asns));
    note("domains", json!(before.domains), json!(domains));
    note("shared", json!(before.shared), json!(shared));
    note("enabled", json!(before.enabled), json!(enabled));
    if changes.is_empty() {
        return Ok(Json(before));
    }
    sqlx::query("UPDATE contents SET name = $2, color = $3, asns = $4, domains = $5, shared = $6, enabled = $7, updated_at = now() WHERE id = $1")
        .bind(id)
        .bind(&name)
        .bind(&color)
        .bind(&asns)
        .bind(&domains)
        .bind(shared)
        .bind(enabled)
        .execute(&st.db)
        .await?;
    // An AS no longer the content's takes its announcements with it at once.
    if asns.is_empty() && !before.asns.is_empty() {
        sqlx::query("DELETE FROM content_prefixes WHERE content_id = $1 AND source = 'asn'").bind(id).execute(&st.db).await?;
        sqlx::query("DELETE FROM content_refresh WHERE content_id = $1 AND source = 'asn'").bind(id).execute(&st.db).await?;
    }
    audit::record(&st.db, Entry::by(&user, &meta, "content.update").target(&before.name).details(Value::Object(changes))).await;
    Ok(Json(fetch(&st, id).await?))
}

pub async fn delete(State(st): State<AppState>, user: CurrentUser, meta: ClientMeta, Path(id): Path<Uuid>) -> AppResult<StatusCode> {
    user.require_global(Role::Admin)?;
    let before = fetch(&st, id).await?;
    if before.key.is_some() {
        return Err(AppError::Conflict(format!("'{}' ships with prisma-web: it can be disabled, not deleted", before.name)));
    }
    sqlx::query("DELETE FROM contents WHERE id = $1").bind(id).execute(&st.db).await?;
    audit::record(&st.db, Entry::by(&user, &meta, "content.delete").target(&before.name)).await;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct ManualPrefixes {
    prefixes: Vec<String>,
}

/// Replaces a content's own prefixes, the operator's.
pub async fn set_manual(
    State(st): State<AppState>,
    user: CurrentUser,
    meta: ClientMeta,
    Path(id): Path<Uuid>,
    Json(req): Json<ManualPrefixes>,
) -> AppResult<Json<ContentView>> {
    user.require_global(Role::Admin)?;
    let before = fetch(&st, id).await?;
    if req.prefixes.len() > 5000 {
        return Err(AppError::BadRequest("at most 5000 prefixes a content".into()));
    }
    let mut list: Vec<String> = Vec::new();
    for p in req.prefixes.iter().map(|p| p.trim()).filter(|p| !p.is_empty()) {
        let n = normalize(p).ok_or_else(|| AppError::BadRequest(format!("'{p}' is not a prefix")))?;
        if !list.contains(&n) {
            list.push(n);
        }
    }
    let had: Vec<String> = sqlx::query_scalar("SELECT prefix::text FROM content_prefixes WHERE content_id = $1 AND source = 'manual' ORDER BY prefix")
        .bind(id)
        .fetch_all(&st.db)
        .await?;
    let mut tx = st.db.begin().await?;
    sqlx::query("DELETE FROM content_prefixes WHERE content_id = $1 AND source = 'manual'").bind(id).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO content_prefixes (content_id, prefix, source) SELECT $1, p::cidr, 'manual' FROM unnest($2::text[]) p ON CONFLICT DO NOTHING")
        .bind(id)
        .bind(&list)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    let added: Vec<&String> = list.iter().filter(|p| !had.contains(p)).collect();
    let removed: Vec<&String> = had.iter().filter(|p| !list.contains(p)).collect();
    audit::record(
        &st.db,
        Entry::by(&user, &meta, "content.prefixes").target(&before.name).details(json!({ "count": list.len(), "added": added, "removed": removed })),
    )
    .await;
    Ok(Json(fetch(&st, id).await?))
}

/// Refreshes the catalog now, in the background.
pub async fn refresh(State(st): State<AppState>, user: CurrentUser, meta: ClientMeta) -> AppResult<StatusCode> {
    user.require_global(Role::Admin)?;
    if contents::refreshing() {
        return Err(AppError::Conflict("the contents are being refreshed already".into()));
    }
    audit::record(&st.db, Entry::by(&user, &meta, "content.refresh")).await;
    let db = st.db.clone();
    tokio::spawn(async move {
        contents::refresh_all(&db).await;
    });
    Ok(StatusCode::ACCEPTED)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_form_is_checked() {
        assert!(check_name("  ").is_err() && check_name(&"x".repeat(61)).is_err());
        assert_eq!(check_name(" Local cache ").unwrap(), "Local cache");
        assert_eq!(check_color("#AABBCC").unwrap(), "#aabbcc");
        assert!(check_color("red").is_err() && check_color("#abcd").is_err());
        assert_eq!(check_asns(&[15169, 15169, 2906]).unwrap(), [15169, 2906]);
        assert!(check_asns(&[64512]).is_err(), "a private AS");
        assert!(check_asns(&[0]).is_err() && check_asns(&[4_294_967_296]).is_err());
        assert_eq!(check_domains(&["*.Example.NET.".into(), "".into(), "example.net".into()]).unwrap(), ["example.net"]);
        assert!(check_domains(&["no_dots".into()]).is_err() && check_domains(&["-bad.example".into()]).is_err());
    }
}
