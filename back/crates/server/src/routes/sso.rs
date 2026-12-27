//! Single sign-on (#161): the sign-in with Microsoft or Google, and its configuration.

use axum::extract::{Path, Query, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use axum_extra::extract::cookie::{Cookie, CookieJar, SameSite};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use uuid::Uuid;

use crate::audit::{self, Entry};
use crate::auth::{self, ClientMeta, CurrentUser, Role};
use crate::error::{AppError, AppResult};
use crate::sso::{self, Provider, ProviderRow, Refusal};
use crate::AppState;

fn provider(p: &str) -> AppResult<Provider> {
    Provider::parse(p).ok_or_else(|| AppError::NotFound("no such single sign-on provider".into()))
}

#[derive(Serialize)]
pub struct Offered {
    provider: Provider,
    label: &'static str,
}

/// The providers the sign-in page offers: turned on and completely configured. Public.
pub async fn offered(State(st): State<AppState>) -> AppResult<Json<Vec<Offered>>> {
    let public = sso::public_url(&st.db).await?;
    let mut out = vec![];
    for p in Provider::ALL {
        if !public.is_empty() && sso::provider_row(&st.db, p).await?.usable(p) {
            out.push(Offered { provider: p, label: p.label() });
        }
    }
    Ok(Json(out))
}

/// A page that sends the browser on. Not a 302: the session cookie is SameSite=Strict, and a
/// redirect chain that began at the provider would not carry it; a navigation from this page
/// does.
fn go(path: &str) -> Response {
    let p = html_escape(path);
    let body = format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><meta http-equiv=\"refresh\" content=\"0;url={p}\"><title>prisma-web</title></head><body><a href=\"{p}\">Continue</a></body></html>"
    );
    (
        [
            (header::CONTENT_TYPE, "text/html; charset=utf-8"),
            (header::CACHE_CONTROL, "no-store"),
            (header::REFERRER_POLICY, "no-referrer"),
        ],
        body,
    )
        .into_response()
}

fn html_escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('"', "&quot;").replace('<', "&lt;").replace('>', "&gt;")
}

fn refused(code: Refusal) -> Response {
    go(&format!("/login?sso_error={}", code.code()))
}

fn state_cookie(st: &AppState, value: String) -> Cookie<'static> {
    Cookie::build((sso::STATE_COOKIE, value))
        .path(sso::STATE_COOKIE_PATH)
        .http_only(true)
        .secure(st.cfg.cookie_secure)
        // Lax: the provider's redirect back is a cross-site navigation.
        .same_site(SameSite::Lax)
        .max_age(sso::PENDING_TTL.try_into().unwrap_or_default())
        .build()
}

fn state_removal() -> Cookie<'static> {
    let mut c = Cookie::build((sso::STATE_COOKIE, "")).path(sso::STATE_COOKIE_PATH).build();
    c.make_removal();
    c
}

#[derive(Deserialize)]
pub struct StartQuery {
    next: Option<String>,
}

/// Sends the browser to the provider.
pub async fn start(
    State(st): State<AppState>,
    Path(p): Path<String>,
    meta: ClientMeta,
    jar: CookieJar,
    Query(q): Query<StartQuery>,
) -> AppResult<Response> {
    let p = provider(&p)?;
    let row = sso::provider_row(&st.db, p).await?;
    let public = sso::public_url(&st.db).await?;
    if public.is_empty() || !row.usable(p) {
        return Ok(refused(Refusal::NotConfigured));
    }
    let next = sso::safe_next(q.next.as_deref());
    match sso::start(&st.db, &st.cfg, p, &row, &public, &next).await {
        Ok(s) => {
            let jar = jar.add(state_cookie(&st, s.state));
            Ok((jar, (StatusCode::FOUND, [(header::LOCATION, s.authorize_url), (header::CACHE_CONTROL, "no-store".into())])).into_response())
        }
        Err(e) => {
            tracing::warn!(provider = p.key(), error = %e, "single sign-on: could not start");
            audit::record(
                &st.db,
                Entry::anonymous(&meta, None, "auth.login")
                    .failed()
                    .details(json!({ "method": "sso", "provider": p.key(), "reason": "failed", "error": e })),
            )
            .await;
            Ok(refused(Refusal::Failed))
        }
    }
}

#[derive(Deserialize)]
pub struct CallbackQuery {
    code: Option<String>,
    state: Option<String>,
    error: Option<String>,
    error_description: Option<String>,
}

/// The provider sends the browser back here: the session, or the sign-in page saying why not.
pub async fn callback(
    State(st): State<AppState>,
    Path(p): Path<String>,
    meta: ClientMeta,
    jar: CookieJar,
    Query(q): Query<CallbackQuery>,
) -> AppResult<Response> {
    let p = provider(&p)?;
    let cookie_state = jar.get(sso::STATE_COOKIE).map(|c| c.value().to_string());
    let jar = jar.add(state_removal());

    let fail = |reason: Refusal, username: Option<String>, detail: Value| {
        let st = st.clone();
        let meta = meta.clone();
        async move {
            let mut details = json!({ "method": "sso", "provider": p.key(), "reason": reason.code() });
            if let (Some(d), Value::Object(extra)) = (details.as_object_mut(), detail) {
                d.extend(extra);
            }
            audit::record(&st.db, Entry::anonymous(&meta, username.as_deref(), "auth.login").failed().details(details)).await;
            refused(reason)
        }
    };

    // The state must be the one this browser was given; then it is used up.
    let Some(state) = q.state.filter(|s| Some(s) == cookie_state.as_ref()) else {
        return Ok((jar, fail(Refusal::Expired, None, json!({ "error": "the state is not this browser's" })).await).into_response());
    };
    let Some(pending) = sso::take_pending(&st.db, p, &state).await? else {
        return Ok((jar, fail(Refusal::Expired, None, json!({})).await).into_response());
    };
    if let Some(error) = q.error {
        let detail = json!({ "error": error, "error_description": q.error_description });
        return Ok((jar, fail(Refusal::Denied, None, detail).await).into_response());
    }
    let Some(code) = q.code else {
        return Ok((jar, fail(Refusal::Failed, None, json!({ "error": "no code" })).await).into_response());
    };

    let row = sso::provider_row(&st.db, p).await?;
    let public = sso::public_url(&st.db).await?;
    if public.is_empty() || !row.usable(p) {
        return Ok((jar, fail(Refusal::NotConfigured, None, json!({})).await).into_response());
    }
    let claims = match sso::redeem(&st.cfg, p, &row, &public, &code, &pending).await {
        Ok(c) => c,
        Err(e) => {
            tracing::warn!(provider = p.key(), error = %e, "single sign-on: the token did not check");
            return Ok((jar, fail(Refusal::Failed, None, json!({ "error": e })).await).into_response());
        }
    };
    let account = match sso::account_from_claims(p, &row, &claims) {
        Ok(a) => a,
        Err(r) => {
            let who = claims.get("email").or_else(|| claims.get("preferred_username")).and_then(Value::as_str).map(str::to_string);
            return Ok((jar, fail(r, who, json!({})).await).into_response());
        }
    };
    let (user_id, created) = match sso::resolve_user(&st.db, p, &row, &account).await {
        Ok(x) => x,
        Err(r) => return Ok((jar, fail(r, Some(account.email.clone()), json!({})).await).into_response()),
    };

    let (cookie, expires_at) = auth::create_session(&st.db, &st.cfg, user_id, &meta).await?;
    sqlx::query("UPDATE users SET last_login_at = now() WHERE id = $1").bind(user_id).execute(&st.db).await?;
    let (username, role): (String, Role) = sqlx::query_as("SELECT username, role FROM users WHERE id = $1")
        .bind(user_id)
        .fetch_one(&st.db)
        .await?;
    if created {
        let mut e = Entry::anonymous(&meta, Some(&username), "user.create")
            .target(&username)
            .details(json!({ "role": role, "email": account.email, "via": p.key() }));
        e.user_id = Some(user_id);
        audit::record(&st.db, e).await;
    }
    let mut e = Entry::anonymous(&meta, Some(&username), "auth.login").details(json!({
        "method": "sso",
        "provider": p.key(),
        "email": account.email,
        "expires_at": expires_at,
        "user_agent": meta.user_agent,
    }));
    e.user_id = Some(user_id);
    audit::record(&st.db, e).await;

    Ok((jar.add(cookie), go(&pending.next_path)).into_response())
}

// --- configuration (administrators) -------------------------------------------------------------

#[derive(Serialize)]
pub struct ProviderView {
    provider: Provider,
    label: &'static str,
    enabled: bool,
    client_id: String,
    /// Whether a secret is stored; the secret itself is never sent back.
    has_secret: bool,
    tenant: String,
    allowed_domains: Vec<String>,
    auto_create: bool,
    default_role: Role,
    /// What to register at the provider.
    redirect_uri: Option<String>,
    /// Whether the sign-in page offers it.
    offered: bool,
}

#[derive(Serialize)]
pub struct SsoView {
    public_url: String,
    providers: Vec<ProviderView>,
    /// Set when the tests point a provider at the simulated one (docs/sso.md).
    simulated: Vec<Provider>,
}

async fn view(st: &AppState) -> AppResult<SsoView> {
    let public = sso::public_url(&st.db).await?;
    let mut providers = vec![];
    for p in Provider::ALL {
        let r = sso::provider_row(&st.db, p).await?;
        providers.push(ProviderView {
            provider: p,
            label: p.label(),
            offered: !public.is_empty() && r.usable(p),
            enabled: r.enabled,
            has_secret: !r.client_secret.is_empty(),
            client_id: r.client_id,
            tenant: r.tenant,
            allowed_domains: r.allowed_domains,
            auto_create: r.auto_create,
            default_role: r.default_role,
            redirect_uri: (!public.is_empty()).then(|| sso::redirect_uri(&public, p)),
        });
    }
    let mut simulated = vec![];
    if st.cfg.sso_microsoft_authority.is_some() {
        simulated.push(Provider::Microsoft);
    }
    if st.cfg.sso_google_issuer.is_some() {
        simulated.push(Provider::Google);
    }
    Ok(SsoView { public_url: public, providers, simulated })
}

pub async fn get_config(State(st): State<AppState>, user: CurrentUser) -> AppResult<Json<SsoView>> {
    user.require_global(Role::Admin)?;
    Ok(Json(view(&st).await?))
}

#[derive(Deserialize)]
pub struct PutSettings {
    public_url: String,
}

pub async fn put_settings(
    State(st): State<AppState>,
    user: CurrentUser,
    meta: ClientMeta,
    Json(req): Json<PutSettings>,
) -> AppResult<Json<SsoView>> {
    user.require_global(Role::Admin)?;
    let url = sso::normalize_public_url(&req.public_url).map_err(AppError::BadRequest)?;
    let before = sso::public_url(&st.db).await?;
    if url != before {
        sqlx::query("UPDATE sso_settings SET public_url = $1").bind(&url).execute(&st.db).await?;
        audit::record(
            &st.db,
            Entry::by(&user, &meta, "sso.update").target("address").details(json!({ "public_url": { "from": before, "to": url } })),
        )
        .await;
    }
    Ok(Json(view(&st).await?))
}

#[derive(Deserialize)]
pub struct PutProvider {
    enabled: bool,
    client_id: String,
    /// Absent or empty keeps the stored one.
    client_secret: Option<String>,
    /// Forgets the stored secret (an application retired at the provider).
    #[serde(default)]
    clear_secret: bool,
    #[serde(default)]
    tenant: String,
    #[serde(default)]
    allowed_domains: Vec<String>,
    #[serde(default)]
    auto_create: bool,
    #[serde(default)]
    default_role: Role,
}

pub async fn put_provider(
    State(st): State<AppState>,
    user: CurrentUser,
    meta: ClientMeta,
    Path(p): Path<String>,
    Json(req): Json<PutProvider>,
) -> AppResult<Json<SsoView>> {
    user.require_global(Role::Admin)?;
    let p = provider(&p)?;
    let before = sso::provider_row(&st.db, p).await?;
    let client_id = req.client_id.trim().to_string();
    if client_id.len() > 256 || client_id.chars().any(char::is_control) {
        return Err(AppError::BadRequest("the client ID is too long or has control characters".into()));
    }
    let secret = req.client_secret.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    if secret.as_ref().is_some_and(|s| s.len() > 1024) {
        return Err(AppError::BadRequest("the client secret is too long".into()));
    }
    let tenant = if p == Provider::Microsoft { req.tenant.trim().to_string() } else { String::new() };
    if p == Provider::Microsoft && !tenant.is_empty() {
        sso::validate_tenant(&tenant).map_err(AppError::BadRequest)?;
    }
    let mut domains = req
        .allowed_domains
        .iter()
        .filter(|d| !d.trim().is_empty())
        .map(|d| sso::normalize_domain(d))
        .collect::<Result<Vec<_>, _>>()
        .map_err(AppError::BadRequest)?;
    domains.sort();
    domains.dedup();
    if req.auto_create && domains.is_empty() {
        return Err(AppError::BadRequest(
            "creating users needs the allowed domains: otherwise any account at the provider would get in".into(),
        ));
    }
    let next = ProviderRow {
        enabled: req.enabled,
        client_id,
        client_secret: match (&secret, req.clear_secret) {
            (Some(s), _) => s.clone(),
            (None, true) => String::new(),
            (None, false) => before.client_secret.clone(),
        },
        tenant,
        allowed_domains: domains,
        auto_create: req.auto_create,
        default_role: req.default_role,
    };
    if next.enabled {
        if sso::public_url(&st.db).await?.is_empty() {
            return Err(AppError::BadRequest("set the address prisma-web is reached at first: the redirect URI is made from it".into()));
        }
        if next.client_id.is_empty() || next.client_secret.is_empty() {
            return Err(AppError::BadRequest("turning it on needs the client ID and the client secret".into()));
        }
        if p == Provider::Microsoft {
            sso::validate_tenant(&next.tenant).map_err(AppError::BadRequest)?;
        }
    }

    sqlx::query(
        "INSERT INTO sso_providers (provider, enabled, client_id, client_secret, tenant, allowed_domains, auto_create, default_role, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())
         ON CONFLICT (provider) DO UPDATE SET enabled = EXCLUDED.enabled, client_id = EXCLUDED.client_id,
             client_secret = EXCLUDED.client_secret, tenant = EXCLUDED.tenant, allowed_domains = EXCLUDED.allowed_domains,
             auto_create = EXCLUDED.auto_create, default_role = EXCLUDED.default_role, updated_at = now()",
    )
    .bind(p.key())
    .bind(next.enabled)
    .bind(&next.client_id)
    .bind(&next.client_secret)
    .bind(&next.tenant)
    .bind(&next.allowed_domains)
    .bind(next.auto_create)
    .bind(next.default_role)
    .execute(&st.db)
    .await?;

    let mut changes = Map::new();
    let mut diff = |k: &str, a: Value, b: Value| {
        if a != b {
            changes.insert(k.into(), json!({ "from": a, "to": b }));
        }
    };
    diff("enabled", json!(before.enabled), json!(next.enabled));
    diff("client_id", json!(before.client_id), json!(next.client_id));
    diff("tenant", json!(before.tenant), json!(next.tenant));
    diff("allowed_domains", json!(before.allowed_domains), json!(next.allowed_domains));
    diff("auto_create", json!(before.auto_create), json!(next.auto_create));
    diff("default_role", json!(before.default_role), json!(next.default_role));
    if secret.is_some() {
        // That it changed, never what it is.
        changes.insert("client_secret".into(), json!("replaced"));
    } else if req.clear_secret && !before.client_secret.is_empty() {
        changes.insert("client_secret".into(), json!("removed"));
    }
    if !changes.is_empty() {
        audit::record(&st.db, Entry::by(&user, &meta, "sso.update").target(p.key()).details(Value::Object(changes))).await;
    }
    Ok(Json(view(&st).await?))
}

/// Unlinks every Microsoft and Google account of a user; the next sign-in matches by email again.
pub async fn unlink(
    State(st): State<AppState>,
    user: CurrentUser,
    meta: ClientMeta,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    user.require_global(Role::Admin)?;
    let username: String = sqlx::query_scalar("SELECT username FROM users WHERE id = $1")
        .bind(id)
        .fetch_optional(&st.db)
        .await?
        .ok_or_else(|| AppError::NotFound("user not found".into()))?;
    let gone: Vec<(String, Option<String>)> =
        sqlx::query_as("DELETE FROM user_identities WHERE user_id = $1 RETURNING provider, email")
            .bind(id)
            .fetch_all(&st.db)
            .await?;
    if !gone.is_empty() {
        let accounts: Vec<Value> = gone.iter().map(|(p, e)| json!({ "provider": p, "email": e })).collect();
        audit::record(&st.db, Entry::by(&user, &meta, "user.unlink").target(&username).details(json!({ "accounts": accounts }))).await;
    }
    Ok(StatusCode::NO_CONTENT)
}
