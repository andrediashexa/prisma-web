//! Single sign-on with Microsoft Entra ID and Google by OpenID Connect (#161).
//!
//! The authorization code flow with PKCE: `start` sends the browser to the provider with a
//! `state` (kept hashed in `sso_pending`, bound to a cookie, used once), a `nonce` and an S256
//! challenge; `finish` trades the code for an ID token, checks its RS256 signature against the
//! provider's published keys, its issuer, audience, expiry and nonce, and finds the user.

use std::time::Duration;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use jsonwebtoken::{Algorithm, DecodingKey, Validation};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use uuid::Uuid;

use crate::auth::{hash_token, Role};
use crate::config::Config;

/// How long a sign-in may take at the provider.
pub const PENDING_TTL: Duration = Duration::from_secs(600);
pub const STATE_COOKIE: &str = "pw_sso";
pub const STATE_COOKIE_PATH: &str = "/api/auth/sso";
/// The password hash of a user made by single sign-on: no password matches it.
pub const NO_PASSWORD: &str = "sso-only";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Microsoft,
    Google,
}

impl Provider {
    pub const ALL: [Provider; 2] = [Provider::Microsoft, Provider::Google];

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "microsoft" => Some(Self::Microsoft),
            "google" => Some(Self::Google),
            _ => None,
        }
    }

    pub fn key(self) -> &'static str {
        match self {
            Self::Microsoft => "microsoft",
            Self::Google => "google",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Microsoft => "Microsoft",
            Self::Google => "Google",
        }
    }

    /// The issuer whose discovery document is read: the real one, or the test override.
    pub fn issuer_base(self, cfg: &Config, tenant: &str) -> String {
        match self {
            Self::Google => cfg
                .sso_google_issuer
                .clone()
                .unwrap_or_else(|| "https://accounts.google.com".into()),
            Self::Microsoft => format!(
                "{}/{tenant}/v2.0",
                cfg.sso_microsoft_authority
                    .as_deref()
                    .unwrap_or("https://login.microsoftonline.com")
                    .trim_end_matches('/')
            ),
        }
    }

    /// Whether the endpoints may be plain http (the simulated provider only).
    fn overridden(self, cfg: &Config) -> bool {
        match self {
            Self::Google => cfg.sso_google_issuer.is_some(),
            Self::Microsoft => cfg.sso_microsoft_authority.is_some(),
        }
    }
}

/// A provider as configured in `sso_providers`.
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct ProviderRow {
    pub enabled: bool,
    pub client_id: String,
    pub client_secret: String,
    pub tenant: String,
    pub allowed_domains: Vec<String>,
    pub auto_create: bool,
    pub default_role: Role,
}

impl ProviderRow {
    pub fn blank() -> Self {
        Self {
            enabled: false,
            client_id: String::new(),
            client_secret: String::new(),
            tenant: String::new(),
            allowed_domains: vec![],
            auto_create: false,
            default_role: Role::Viewer,
        }
    }

    /// Whether everything a sign-in needs is there.
    pub fn usable(&self, p: Provider) -> bool {
        self.enabled
            && !self.client_id.is_empty()
            && !self.client_secret.is_empty()
            && (p != Provider::Microsoft || validate_tenant(&self.tenant).is_ok())
    }
}

pub async fn provider_row(db: &PgPool, p: Provider) -> sqlx::Result<ProviderRow> {
    Ok(sqlx::query_as::<_, ProviderRow>(
        "SELECT enabled, client_id, client_secret, tenant, allowed_domains, auto_create, default_role
           FROM sso_providers WHERE provider = $1",
    )
    .bind(p.key())
    .fetch_optional(db)
    .await?
    .unwrap_or_else(ProviderRow::blank))
}

pub async fn public_url(db: &PgPool) -> sqlx::Result<String> {
    sqlx::query_scalar("SELECT public_url FROM sso_settings").fetch_one(db).await
}

pub fn redirect_uri(public_url: &str, p: Provider) -> String {
    format!("{}/api/auth/sso/{}/callback", public_url.trim_end_matches('/'), p.key())
}

/// Why a sign-in did not open a session: the code goes to the sign-in page, which says it in
/// the user's language.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    /// The user cancelled at the provider, or it refused.
    Denied,
    /// No sign-in was on its way for this state, or it took more than ten minutes.
    Expired,
    /// The provider is not turned on, or not completely configured.
    NotConfigured,
    /// Google says the email is not verified.
    Unverified,
    /// The account's domain is not one of the allowed.
    Domain,
    /// No prisma-web user for this account, and none may be created.
    NoAccount,
    /// The prisma-web user is disabled.
    Disabled,
    /// Anything else: the provider could not be reached, the token did not check.
    Failed,
}

impl Refusal {
    pub fn code(self) -> &'static str {
        match self {
            Self::Denied => "denied",
            Self::Expired => "expired",
            Self::NotConfigured => "not_configured",
            Self::Unverified => "unverified",
            Self::Domain => "domain",
            Self::NoAccount => "no_account",
            Self::Disabled => "disabled",
            Self::Failed => "failed",
        }
    }
}

/// Microsoft's tenant: its directory ID or one of its domains. The multi-tenant endpoints would
/// let any organization's accounts in, so they are refused.
pub fn validate_tenant(t: &str) -> Result<(), String> {
    let t = t.trim();
    if t.is_empty() {
        return Err("the Microsoft tenant (directory ID or domain) is required".into());
    }
    if ["common", "organizations", "consumers"].contains(&t.to_ascii_lowercase().as_str()) {
        return Err(format!("'{t}' lets any organization's accounts in: give your tenant's directory ID or domain"));
    }
    if t.len() > 64 || !t.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '.')) {
        return Err("the tenant has letters, digits, '-' and '.' only".into());
    }
    Ok(())
}

/// An email domain as an administrator types it: "example.com", lowercase, no "@".
pub fn normalize_domain(d: &str) -> Result<String, String> {
    let d = d.trim().trim_start_matches('@').to_ascii_lowercase();
    let ok = d.contains('.')
        && d.len() <= 253
        && d.split('.').all(|l| !l.is_empty() && l.len() <= 63 && l.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'));
    if ok { Ok(d) } else { Err(format!("'{d}' is not a domain")) }
}

/// The address prisma-web is reached at: scheme and host (and port), no path.
pub fn normalize_public_url(u: &str) -> Result<String, String> {
    let u = u.trim().trim_end_matches('/');
    if u.is_empty() {
        return Ok(String::new());
    }
    let rest = u
        .strip_prefix("https://")
        .or_else(|| u.strip_prefix("http://"))
        .ok_or_else(|| "the address starts with https:// (or http://)".to_string())?;
    if rest.is_empty() || rest.contains(['/', '?', '#', '@', ' ']) {
        return Err("the address is the scheme and the host only, like https://prisma.example.com".into());
    }
    Ok(u.to_string())
}

/// A path inside prisma-web to go back to; anything else goes to the start page.
pub fn safe_next(next: Option<&str>) -> String {
    match next {
        Some(n)
            if n.starts_with('/')
                && !n.starts_with("//")
                && !n.starts_with("/\\")
                && !n.starts_with("/api/")
                && n.len() <= 512
                && !n.chars().any(|c| c.is_control() || c == '\\') =>
        {
            n.to_string()
        }
        _ => "/".into(),
    }
}

/// Who the provider says signed in, once its claims are checked.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Account {
    pub subject: String,
    /// Lowercase; for Microsoft, the sign-in name (UPN), which the tenant controls.
    pub email: String,
}

fn claim<'a>(c: &'a Value, k: &str) -> Option<&'a str> {
    c.get(k).and_then(Value::as_str).filter(|s| !s.is_empty())
}

/// Checks what the ID token says beyond its signature, issuer, audience and expiry.
pub fn account_from_claims(p: Provider, row: &ProviderRow, c: &Value) -> Result<Account, Refusal> {
    let subject = claim(c, "sub").ok_or(Refusal::Failed)?.to_string();
    let email = match p {
        Provider::Google => {
            let verified = match c.get("email_verified") {
                Some(Value::Bool(b)) => *b,
                Some(Value::String(s)) => s == "true",
                _ => false,
            };
            if !verified {
                return Err(Refusal::Unverified);
            }
            claim(c, "email").ok_or(Refusal::Unverified)?.to_ascii_lowercase()
        }
        Provider::Microsoft => {
            // `email` is not verified by Entra ID; the sign-in name is the tenant's.
            claim(c, "preferred_username").ok_or(Refusal::Failed)?.to_ascii_lowercase()
        }
    };
    let Some((_, domain)) = email.rsplit_once('@') else { return Err(Refusal::Failed) };
    if !row.allowed_domains.is_empty() {
        if !row.allowed_domains.iter().any(|d| d == domain) {
            return Err(Refusal::Domain);
        }
        // A Google account outside Workspace can carry an email at any domain: the domain is the
        // organization's only when Google says the account is managed there.
        if p == Provider::Google && !claim(c, "hd").is_some_and(|hd| row.allowed_domains.iter().any(|d| d.eq_ignore_ascii_case(hd))) {
            return Err(Refusal::Domain);
        }
    }
    Ok(Account { subject, email })
}

/// A username for a user made from an email: its local part, in the characters usernames take.
pub fn username_from_email(email: &str) -> String {
    let local = email.split('@').next().unwrap_or_default();
    let mut u: String = local
        .chars()
        .map(|c| c.to_ascii_lowercase())
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
        .take(28)
        .collect();
    while u.len() < 3 {
        u.push('_');
    }
    u
}

pub fn random_token(bytes: usize) -> String {
    let mut raw = vec![0u8; bytes];
    rand::thread_rng().fill_bytes(&mut raw);
    URL_SAFE_NO_PAD.encode(raw)
}

pub fn pkce_challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

#[derive(Debug, Deserialize)]
pub struct Discovery {
    pub issuer: String,
    pub authorization_endpoint: String,
    pub token_endpoint: String,
    pub jwks_uri: String,
}

fn http() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .user_agent("prisma-web")
        .build()
        .expect("HTTP client")
}

pub async fn discover(cfg: &Config, p: Provider, tenant: &str) -> Result<Discovery, String> {
    let base = p.issuer_base(cfg, tenant);
    let url = format!("{base}/.well-known/openid-configuration");
    let d: Discovery = http()
        .get(&url)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| format!("{url}: {e}"))?
        .json()
        .await
        .map_err(|e| format!("{url}: {e}"))?;
    if !p.overridden(cfg)
        && ![&d.authorization_endpoint, &d.token_endpoint, &d.jwks_uri].iter().all(|u| u.starts_with("https://"))
    {
        return Err(format!("{url}: an endpoint is not https"));
    }
    Ok(d)
}

/// What `start` keeps, and the browser's way to the provider.
pub struct Started {
    pub state: String,
    pub authorize_url: String,
}

pub async fn start(db: &PgPool, cfg: &Config, p: Provider, row: &ProviderRow, public: &str, next: &str) -> Result<Started, String> {
    let d = discover(cfg, p, row.tenant.trim()).await?;
    let state = random_token(32);
    let nonce = random_token(32);
    let verifier = random_token(48);
    sqlx::query("DELETE FROM sso_pending WHERE expires_at < now()").execute(db).await.map_err(|e| e.to_string())?;
    sqlx::query(
        "INSERT INTO sso_pending (state_hash, provider, nonce, code_verifier, next_path, expires_at)
         VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6))",
    )
    .bind(hash_token(&state))
    .bind(p.key())
    .bind(&nonce)
    .bind(&verifier)
    .bind(next)
    .bind(PENDING_TTL.as_secs_f64())
    .execute(db)
    .await
    .map_err(|e| e.to_string())?;

    let mut url = reqwest::Url::parse(&d.authorization_endpoint).map_err(|e| e.to_string())?;
    url.query_pairs_mut()
        .append_pair("client_id", &row.client_id)
        .append_pair("response_type", "code")
        .append_pair("scope", "openid email profile")
        .append_pair("redirect_uri", &redirect_uri(public, p))
        .append_pair("state", &state)
        .append_pair("nonce", &nonce)
        .append_pair("code_challenge", &pkce_challenge(&verifier))
        .append_pair("code_challenge_method", "S256")
        .append_pair("prompt", "select_account");
    Ok(Started { state, authorize_url: url.into() })
}

/// A sign-in found by its state: removed, so it is used once.
pub struct Pending {
    pub nonce: String,
    pub code_verifier: String,
    pub next_path: String,
}

pub async fn take_pending(db: &PgPool, p: Provider, state: &str) -> sqlx::Result<Option<Pending>> {
    let row: Option<(String, String, String)> = sqlx::query_as(
        "DELETE FROM sso_pending WHERE state_hash = $1 AND provider = $2 AND expires_at > now()
         RETURNING nonce, code_verifier, next_path",
    )
    .bind(hash_token(state))
    .bind(p.key())
    .fetch_optional(db)
    .await?;
    Ok(row.map(|(nonce, code_verifier, next_path)| Pending { nonce, code_verifier, next_path }))
}

#[derive(Deserialize)]
struct TokenResponse {
    id_token: Option<String>,
    error: Option<String>,
    error_description: Option<String>,
}

#[derive(Deserialize)]
struct Jwks {
    keys: Vec<Jwk>,
}

#[derive(Deserialize)]
struct Jwk {
    kty: String,
    kid: Option<String>,
    n: Option<String>,
    e: Option<String>,
}

/// Trades the code for the ID token and checks it; the claims, or why not.
pub async fn redeem(cfg: &Config, p: Provider, row: &ProviderRow, public: &str, code: &str, pending: &Pending) -> Result<Value, String> {
    let d = discover(cfg, p, row.tenant.trim()).await?;
    let client = http();
    let res = client
        .post(&d.token_endpoint)
        .form(&[
            ("grant_type", "authorization_code"),
            ("code", code),
            ("redirect_uri", &redirect_uri(public, p)),
            ("client_id", &row.client_id),
            ("client_secret", &row.client_secret),
            ("code_verifier", &pending.code_verifier),
        ])
        .send()
        .await
        .map_err(|e| format!("token endpoint: {e}"))?;
    let status = res.status();
    let body: TokenResponse = res.json().await.map_err(|e| format!("token endpoint ({status}): {e}"))?;
    let Some(id_token) = body.id_token else {
        return Err(format!(
            "token endpoint ({status}): {} {}",
            body.error.unwrap_or_default(),
            body.error_description.unwrap_or_default()
        ));
    };

    let header = jsonwebtoken::decode_header(&id_token).map_err(|e| format!("ID token: {e}"))?;
    if header.alg != Algorithm::RS256 {
        return Err(format!("ID token: signed with {:?}, not RS256", header.alg));
    }
    let jwks: Jwks = client
        .get(&d.jwks_uri)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| format!("keys: {e}"))?
        .json()
        .await
        .map_err(|e| format!("keys: {e}"))?;
    let key = jwks
        .keys
        .iter()
        .filter(|k| k.kty == "RSA")
        .find(|k| header.kid.is_none() || k.kid == header.kid)
        .ok_or("ID token: no published key matches its kid")?;
    let (Some(n), Some(e)) = (&key.n, &key.e) else { return Err("ID token: the key has no modulus".into()) };
    let key = DecodingKey::from_rsa_components(n, e).map_err(|e| format!("key: {e}"))?;

    let mut v = Validation::new(Algorithm::RS256);
    // Google documents both forms of its issuer in ID tokens.
    let mut issuers = vec![d.issuer.clone()];
    if p == Provider::Google && d.issuer == "https://accounts.google.com" {
        issuers.push("accounts.google.com".into());
    }
    v.set_issuer(&issuers);
    v.set_audience(&[row.client_id.as_str()]);
    v.set_required_spec_claims(&["exp", "iss", "aud", "sub"]);
    v.leeway = 120;
    let claims = jsonwebtoken::decode::<Value>(&id_token, &key, &v)
        .map_err(|e| format!("ID token: {e}"))?
        .claims;
    if claims.get("nonce").and_then(Value::as_str) != Some(pending.nonce.as_str()) {
        return Err("ID token: the nonce is not this sign-in's".into());
    }
    if p == Provider::Microsoft {
        let tenant = row.tenant.trim();
        let is_guid = Uuid::parse_str(tenant).is_ok();
        if is_guid && !claims.get("tid").and_then(Value::as_str).is_some_and(|t| t.eq_ignore_ascii_case(tenant)) {
            return Err("ID token: from another tenant".into());
        }
    }
    Ok(claims)
}

/// The user a checked account signs in as: linked before, else matched by email, else made
/// when the provider allows it. `Ok((id, created))`.
pub async fn resolve_user(db: &PgPool, p: Provider, row: &ProviderRow, a: &Account) -> Result<(Uuid, bool), Refusal> {
    let fail = |e: sqlx::Error| {
        tracing::warn!(error = %e, "single sign-on: database");
        Refusal::Failed
    };
    let linked: Option<(Uuid, bool)> = sqlx::query_as(
        "SELECT u.id, u.disabled FROM user_identities i JOIN users u ON u.id = i.user_id
          WHERE i.provider = $1 AND i.subject = $2",
    )
    .bind(p.key())
    .bind(&a.subject)
    .fetch_optional(db)
    .await
    .map_err(fail)?;
    let (id, disabled, created) = match linked {
        Some((id, disabled)) => (id, disabled, false),
        None => {
            let by_email: Option<(Uuid, bool)> = sqlx::query_as("SELECT id, disabled FROM users WHERE lower(email) = $1")
                .bind(&a.email)
                .fetch_optional(db)
                .await
                .map_err(fail)?;
            match by_email {
                Some((id, disabled)) => (id, disabled, false),
                None if row.auto_create && !row.allowed_domains.is_empty() => (create_user(db, row, a).await.map_err(fail)?, false, true),
                None => return Err(Refusal::NoAccount),
            }
        }
    };
    if disabled {
        return Err(Refusal::Disabled);
    }
    sqlx::query(
        "INSERT INTO user_identities (provider, subject, user_id, email) VALUES ($1, $2, $3, $4)
         ON CONFLICT (provider, subject) DO UPDATE SET email = EXCLUDED.email, last_used_at = now()",
    )
    .bind(p.key())
    .bind(&a.subject)
    .bind(id)
    .bind(&a.email)
    .execute(db)
    .await
    .map_err(fail)?;
    Ok((id, created))
}

async fn create_user(db: &PgPool, row: &ProviderRow, a: &Account) -> sqlx::Result<Uuid> {
    let base = username_from_email(&a.email);
    for n in 1..100 {
        let username = if n == 1 { base.clone() } else { format!("{base}-{n}") };
        let id: Option<Uuid> = sqlx::query_scalar(
            "INSERT INTO users (username, password_hash, role, email) VALUES ($1, $2, $3, $4)
             ON CONFLICT DO NOTHING RETURNING id",
        )
        .bind(&username)
        .bind(NO_PASSWORD)
        .bind(row.default_role)
        .bind(&a.email)
        .fetch_optional(db)
        .await?;
        if let Some(id) = id {
            return Ok(id);
        }
    }
    Err(sqlx::Error::Protocol("no free username for the new user".into()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn row(domains: &[&str]) -> ProviderRow {
        ProviderRow { allowed_domains: domains.iter().map(|d| d.to_string()).collect(), ..ProviderRow::blank() }
    }

    #[test]
    fn the_multi_tenant_endpoints_are_refused() {
        for t in ["common", "Organizations", "consumers", "", "a/b"] {
            assert!(validate_tenant(t).is_err(), "{t}");
        }
        assert!(validate_tenant("00000000-0000-4000-8000-000000000001").is_ok());
        assert!(validate_tenant("contoso.onmicrosoft.com").is_ok());
    }

    #[test]
    fn google_needs_a_verified_email() {
        let c = json!({"sub": "1", "email": "Ana@Example.com", "email_verified": false});
        assert_eq!(account_from_claims(Provider::Google, &row(&[]), &c), Err(Refusal::Unverified));
        let c = json!({"sub": "1", "email": "Ana@Example.com", "email_verified": true});
        assert_eq!(account_from_claims(Provider::Google, &row(&[]), &c).unwrap().email, "ana@example.com");
    }

    #[test]
    fn a_google_domain_counts_only_when_workspace_manages_it() {
        let consumer = json!({"sub": "1", "email": "ana@example.com", "email_verified": true});
        assert_eq!(account_from_claims(Provider::Google, &row(&["example.com"]), &consumer), Err(Refusal::Domain));
        let managed = json!({"sub": "1", "email": "ana@example.com", "email_verified": true, "hd": "example.com"});
        assert!(account_from_claims(Provider::Google, &row(&["example.com"]), &managed).is_ok());
        let other = json!({"sub": "1", "email": "ana@example.org", "email_verified": true, "hd": "example.org"});
        assert_eq!(account_from_claims(Provider::Google, &row(&["example.com"]), &other), Err(Refusal::Domain));
    }

    #[test]
    fn microsoft_signs_in_by_the_tenant_controlled_name_not_the_email_claim() {
        let r = ProviderRow { tenant: "t".into(), ..ProviderRow::blank() };
        let c = json!({"sub": "s", "preferred_username": "Ana@Contoso.com", "email": "admin@victim.example"});
        assert_eq!(account_from_claims(Provider::Microsoft, &r, &c).unwrap().email, "ana@contoso.com");
        let c = json!({"sub": "s", "email": "ana@contoso.com"});
        assert_eq!(account_from_claims(Provider::Microsoft, &r, &c), Err(Refusal::Failed));
    }

    #[test]
    fn only_a_path_inside_prisma_web_is_gone_back_to() {
        assert_eq!(safe_next(Some("/routers/1")), "/routers/1");
        for bad in ["//evil.example", "https://evil.example", "/\\evil", "/api/auth/logout", "routers"] {
            assert_eq!(safe_next(Some(bad)), "/", "{bad}");
        }
        assert_eq!(safe_next(None), "/");
    }

    #[test]
    fn the_public_address_is_a_scheme_and_a_host() {
        assert_eq!(normalize_public_url("https://prisma.example.com/").unwrap(), "https://prisma.example.com");
        assert_eq!(normalize_public_url("http://192.0.2.10:8080").unwrap(), "http://192.0.2.10:8080");
        for bad in ["prisma.example.com", "https://prisma.example.com/x", "https://"] {
            assert!(normalize_public_url(bad).is_err(), "{bad}");
        }
        assert_eq!(redirect_uri("https://p.example", Provider::Google), "https://p.example/api/auth/sso/google/callback");
    }

    #[test]
    fn a_username_is_made_from_the_email() {
        assert_eq!(username_from_email("Ana.Souza+x@example.com"), "ana.souzax");
        assert_eq!(username_from_email("a@example.com"), "a__");
        assert!(crate::auth::validate_username(&username_from_email("é@example.com")).is_ok());
    }

    #[test]
    fn domains_are_normalized() {
        assert_eq!(normalize_domain(" @Example.COM ").unwrap(), "example.com");
        assert!(normalize_domain("example").is_err());
        assert!(normalize_domain("exa mple.com").is_err());
    }

    #[test]
    fn the_pkce_challenge_is_s256() {
        // BASE64URL(SHA256(verifier)), as computed by Python's hashlib.
        assert_eq!(pkce_challenge("dBjftJeZ4CVP-mJ92K1qXgdHYLEyFIqXhxlJXJ5jKKs"), "wQ84DCaUhuKEc2dBC1CqKUosp9VvWN1WPubyloOi8cw");
    }
}
