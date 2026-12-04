//! prisma-web's own update (#103): the version installed, the newer releases on GitHub, and an
//! update handed to the updater through the spool. The back end never touches Docker: it checks
//! who asks and the password, drops a request naming a version, and streams the phases the
//! updater writes. Every request is audited (`system.update`), refused ones included, and so is
//! each outcome, recorded by whichever back end is running when the updater finishes.

use std::convert::Infallible;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::Json;
use prisma_web_updater::spool::Spool;
use prisma_web_updater::{installed_triplet, parse_version, Phase, Request, Status, REPO};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::PgPool;
use tokio_stream::Stream;
use uuid::Uuid;

use crate::audit::{self, Entry};
use crate::auth::{self, ClientMeta, CurrentUser, Role};
use crate::error::{AppError, AppResult};
use crate::AppState;

pub const INSTALLED: &str = env!("CARGO_PKG_VERSION");
/// GitHub is asked at most this often; an error is kept for less.
const CACHE: Duration = Duration::from_secs(600);
const ERROR_CACHE: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ReleaseInfo {
    pub tag: String,
    pub name: String,
    pub published_at: String,
    pub prerelease: bool,
    pub body: String,
    pub url: String,
}

type Fetched = Result<Vec<ReleaseInfo>, String>;

#[derive(Default)]
pub struct ReleaseCache(Mutex<Option<(Instant, Fetched)>>);

/// The releases newer than `installed`, newest first: published (no draft) and named `X.Y.Z`.
pub fn newer(list: &Value, installed: &str) -> Vec<ReleaseInfo> {
    let Some(mine) = installed_triplet(installed) else { return vec![] };
    let mut out: Vec<((u32, u32, u32), ReleaseInfo)> = list
        .as_array()
        .into_iter()
        .flatten()
        .filter(|r| !r["draft"].as_bool().unwrap_or(true))
        .filter_map(|r| {
            let tag = r["tag_name"].as_str()?;
            let v = parse_version(tag).filter(|v| *v > mine)?;
            let s = |k: &str| r[k].as_str().unwrap_or_default().to_string();
            Some((v, ReleaseInfo { tag: tag.into(), name: s("name"), published_at: s("published_at"), prerelease: r["prerelease"].as_bool().unwrap_or(false), body: s("body"), url: s("html_url") }))
        })
        .collect();
    out.sort_by(|a, b| b.0.cmp(&a.0));
    out.into_iter().map(|(_, r)| r).collect()
}

async fn fetch(api: &str) -> Result<Value, String> {
    let client = reqwest::Client::builder()
        .user_agent(concat!("prisma-web/", env!("CARGO_PKG_VERSION")))
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| e.to_string())?;
    let r = client
        .get(format!("{api}/repos/{REPO}/releases?per_page=50"))
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("GitHub cannot be reached: {e}"))?;
    if !r.status().is_success() {
        return Err(format!("GitHub answered {}", r.status()));
    }
    r.json().await.map_err(|e| format!("GitHub's answer cannot be read: {e}"))
}

async fn releases_cached(st: &AppState) -> (Fetched, Option<Instant>) {
    if let Some((at, got)) = st.releases.0.lock().unwrap().as_ref() {
        let keep = if got.is_ok() { CACHE } else { ERROR_CACHE };
        if at.elapsed() < keep {
            return (got.clone(), Some(*at));
        }
    }
    let got = fetch(&st.cfg.github_api).await.map(|v| newer(&v, INSTALLED));
    let now = Instant::now();
    *st.releases.0.lock().unwrap() = Some((now, got.clone()));
    (got, Some(now))
}

/// `GET /api/system/version`: every signed-in user.
pub async fn version(_user: CurrentUser) -> Json<Value> {
    Json(json!({ "version": INSTALLED }))
}

/// `GET /api/system/releases`: the newer releases. GitHub out of reach is said, never "up to date".
pub async fn releases(State(st): State<AppState>, _user: CurrentUser) -> Json<Value> {
    let (got, at) = releases_cached(&st).await;
    let age = at.map(|a| a.elapsed().as_secs()).unwrap_or(0);
    match got {
        Ok(list) => Json(json!({ "installed": INSTALLED, "reachable": true, "releases": list, "checked_seconds_ago": age })),
        Err(e) => Json(json!({ "installed": INSTALLED, "reachable": false, "error": e, "releases": [], "checked_seconds_ago": age })),
    }
}

fn spool(st: &AppState) -> Spool {
    Spool::new(st.cfg.updater_spool.clone())
}

/// `GET /api/system/update`: whether the updater runs, and the last update.
pub async fn current(State(st): State<AppState>, _user: CurrentUser) -> Json<Value> {
    let sp = spool(&st);
    Json(json!({ "updater": sp.alive(), "busy": sp.busy(), "last": sp.latest() }))
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct UpdateBody {
    version: String,
    /// The version typed again.
    confirm: String,
    password: String,
}

/// Why a request is refused before it reaches the updater, or None.
pub fn request_refusal(b: &UpdateBody) -> Option<String> {
    if parse_version(b.version.trim()).is_none() {
        return Some("a version is X.Y.Z".into());
    }
    if b.confirm.trim() != b.version.trim() {
        return Some(format!("type the version ({}) to confirm", b.version.trim()));
    }
    let (v, mine) = (parse_version(b.version.trim()), installed_triplet(INSTALLED));
    if v <= mine {
        return Some(format!("{} is not newer than the installed {INSTALLED}: an update only goes forward", b.version.trim()));
    }
    None
}

/// `POST /api/system/update`: a global administrator, the password again, a newer version.
pub async fn start(State(st): State<AppState>, user: CurrentUser, meta: ClientMeta, Json(b): Json<UpdateBody>) -> AppResult<(StatusCode, Json<Value>)> {
    let version = b.version.trim().to_string();
    let refused = |why: &str| {
        let e = Entry::by(&user, &meta, "system.update").target(&version).failed().details(json!({ "version": version, "from": INSTALLED, "outcome": "refused", "reason": why }));
        audit::record(&st.db, e)
    };
    if user.require_global(Role::Admin).is_err() {
        refused("not a global administrator").await;
        return Err(AppError::Forbidden);
    }
    let hash: Option<String> = sqlx::query_scalar("SELECT password_hash FROM users WHERE id = $1").bind(user.id).fetch_optional(&st.db).await?;
    if !auth::verify_password(b.password.clone(), hash).await {
        refused("wrong password").await;
        return Err(AppError::BadRequest("wrong password".into()));
    }
    if let Some(why) = request_refusal(&b) {
        refused(&why).await;
        return Err(AppError::BadRequest(why));
    }
    let sp = spool(&st);
    if !sp.alive() {
        let why = "the updater is not running: update by hand (docs/deploy.md)";
        refused(why).await;
        return Err(AppError::Unavailable(why.into()));
    }
    let id = Uuid::new_v4().to_string();
    if let Err(why) = sp.submit(&Request { id: id.clone(), version: version.clone(), user: user.username.clone() }) {
        refused(&why).await;
        return Err(AppError::Conflict(why));
    }
    let e = Entry::by(&user, &meta, "system.update").target(&version).details(json!({ "version": version, "from": INSTALLED, "outcome": "requested", "id": id }));
    audit::record(&st.db, e).await;
    Ok((StatusCode::ACCEPTED, Json(json!({ "id": id }))))
}

/// `GET /api/system/update/{id}/status`: the update as it stands.
pub async fn status(State(st): State<AppState>, _user: CurrentUser, Path(id): Path<String>) -> AppResult<Json<Status>> {
    spool(&st).status(&id).map(Json).ok_or_else(|| AppError::NotFound("no such update".into()))
}

/// `GET /api/system/update/{id}`: the phases as Server-Sent Events, each with its index as the
/// event id. A client that reconnects (the back end restarts during an update) gets every phase
/// after the last it had (`Last-Event-ID`), or all of them.
pub async fn stream(State(st): State<AppState>, _user: CurrentUser, Path(id): Path<String>, headers: HeaderMap) -> AppResult<Sse<impl Stream<Item = Result<Event, Infallible>>>> {
    let sp = spool(&st);
    if !prisma_web_updater::spool::valid_id(&id) {
        return Err(AppError::NotFound("no such update".into()));
    }
    let from = headers.get("last-event-id").and_then(|v| v.to_str().ok()).and_then(|v| v.parse::<usize>().ok()).map_or(0, |n| n + 1);
    let (tx, rx) = tokio::sync::mpsc::channel::<Result<Event, Infallible>>(16);
    tokio::spawn(async move {
        let mut sent = from;
        // A request not taken yet has no status: it is waited for, like the phases.
        let deadline = Instant::now() + Duration::from_secs(30 * 60);
        while Instant::now() < deadline {
            if let Some(s) = sp.status(&id) {
                for (i, step) in s.steps.iter().enumerate().skip(sent) {
                    let ev = Event::default().id(i.to_string()).json_data(step).unwrap_or_default();
                    if tx.send(Ok(ev)).await.is_err() {
                        return;
                    }
                }
                sent = sent.max(s.steps.len());
                if s.finished() {
                    return;
                }
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
    });
    Ok(Sse::new(tokio_stream::wrappers::ReceiverStream::new(rx)).keep_alive(KeepAlive::new().interval(Duration::from_secs(15))))
}

/// Records the outcome of every finished update in the audit log, once: run every 5 s by each
/// back end, so the one running after an update records it.
pub async fn audit_outcomes(db: PgPool, spool_dir: std::path::PathBuf) {
    let sp = Spool::new(spool_dir);
    loop {
        for s in sp.unaudited() {
            let (outcome, ok) = match s.phase() {
                Some(Phase::Done) => ("done", true),
                Some(Phase::RolledBack) => ("rolled_back", false),
                Some(Phase::Failed) => ("failed", false),
                _ => ("refused", false),
            };
            let reason = s.steps.last().map(|x| x.message.clone()).unwrap_or_default();
            let mut e = Entry::system("system.update", Some(&s.version)).details(json!({ "version": s.version, "from": s.from, "outcome": outcome, "id": s.id, "reason": reason, "by": s.user }));
            e.username = Some(&s.user);
            if !ok {
                e = e.failed();
            }
            audit::record(&db, e).await;
            sp.mark_audited(&s.id);
        }
        tokio::time::sleep(Duration::from_secs(5)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_newer_published_releases_are_listed_newest_first() {
        let list = json!([
            { "tag_name": "0.57.0", "name": "0.57.0 - Next", "draft": false, "prerelease": false, "body": "b", "published_at": "2026-12-10T00:00:00Z", "html_url": "u" },
            { "tag_name": "0.58.0", "draft": true, "prerelease": false },
            { "tag_name": "0.57.1", "name": "0.57.1 - Fix", "draft": false, "prerelease": true },
            { "tag_name": "0.55.0", "draft": false, "prerelease": false },
            { "tag_name": "v1.0.0", "draft": false, "prerelease": false },
        ]);
        let got = newer(&list, "0.56.0");
        assert_eq!(got.iter().map(|r| (r.tag.as_str(), r.prerelease)).collect::<Vec<_>>(), [("0.57.1", true), ("0.57.0", false)]);
        assert!(newer(&list, "0.57.1").is_empty());
    }

    #[test]
    fn a_request_is_a_newer_version_typed_twice() {
        let b = |v: &str, c: &str| UpdateBody { version: v.into(), confirm: c.into(), password: "x".into() };
        assert_eq!(request_refusal(&b("latest", "latest")).unwrap(), "a version is X.Y.Z");
        assert!(request_refusal(&b("99.0.0", "99.0")).unwrap().starts_with("type the version (99.0.0)"));
        assert!(request_refusal(&b(INSTALLED, INSTALLED)).unwrap().contains("not newer"));
        assert!(request_refusal(&b("0.1.0", "0.1.0")).unwrap().contains("only goes forward"));
        assert_eq!(request_refusal(&b("99.0.0", " 99.0.0 ")), None);
    }
}
