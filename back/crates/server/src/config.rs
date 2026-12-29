use std::net::SocketAddr;
use std::str::FromStr;
use std::time::Duration;

use anyhow::{bail, Context};

pub struct Config {
    pub bind_addr: SocketAddr,
    pub database_url: String,
    /// Root of the TLS profiles (mounted read-only in the container).
    pub tls_dir: std::path::PathBuf,
    /// If set and there are no routers, registers this one as the first.
    pub seed_router_url: Option<String>,
    pub session_ttl: Duration,
    /// Marks the session cookie as `Secure`. Must be `true` when HTTPS is in use.
    pub cookie_secure: bool,
    /// Trusts the proxy's (Caddy) `X-Forwarded-For` to find the client IP.
    pub trust_proxy: bool,
    pub admin_username: String,
    pub admin_password: Option<String>,
    pub login_max_failures: u32,
    pub login_window: Duration,
    /// Accepts `http://` (gRPC without TLS) routers. A real Prisma speaks mTLS
    /// only; plaintext is for the simulated Prismas (#35).
    pub allow_plaintext: bool,
    /// The directory shared with the updater (#103); absent when no updater runs.
    pub updater_spool: std::path::PathBuf,
    /// GitHub's API, where the releases are read anonymously.
    pub github_api: String,
    /// Whether the catalog of contents refreshes from the Internet by itself (#130).
    pub content_refresh: bool,
    /// Single sign-on (#161): where Google's and Microsoft's discovery documents are read. Unset,
    /// the real providers; set only to point the tests at the simulated provider.
    pub sso_google_issuer: Option<String>,
    pub sso_microsoft_authority: Option<String>,
    /// The charts' long history (#176): how many days its minutes and its hours are kept.
    pub history: crate::history::Retention,
}

impl Config {
    pub fn from_env() -> anyhow::Result<Self> {
        let cfg = Self {
            bind_addr: parse("BIND_ADDR", "[::]:8000")?,
            database_url: required("DATABASE_URL")?,
            tls_dir: var("PRISMA_TLS_DIR").unwrap_or_else(|| "/run/prisma-tls".into()).into(),
            seed_router_url: var("PRISMA_API_URL"),
            session_ttl: Duration::from_secs(parse::<u64>("SESSION_TTL_HOURS", "12")? * 3600),
            cookie_secure: parse("COOKIE_SECURE", "false")?,
            trust_proxy: parse("TRUST_PROXY", "true")?,
            admin_username: var("ADMIN_USERNAME").unwrap_or_else(|| "admin".into()),
            admin_password: var("ADMIN_PASSWORD"),
            login_max_failures: parse("LOGIN_MAX_FAILURES", "10")?,
            login_window: Duration::from_secs(parse::<u64>("LOGIN_WINDOW_MINUTES", "15")? * 60),
            allow_plaintext: parse("PRISMA_ALLOW_PLAINTEXT", "false")?,
            updater_spool: var("UPDATER_SPOOL").unwrap_or_else(|| "/run/prisma-web-updater".into()).into(),
            github_api: var("GITHUB_API_URL").unwrap_or_else(|| "https://api.github.com".into()),
            content_refresh: !matches!(var("CONTENT_REFRESH").as_deref().map(str::to_lowercase).as_deref(), Some("off" | "false" | "0" | "no")),
            sso_google_issuer: var("SSO_GOOGLE_ISSUER").map(|v| v.trim_end_matches('/').to_string()),
            sso_microsoft_authority: var("SSO_MICROSOFT_AUTHORITY").map(|v| v.trim_end_matches('/').to_string()),
            history: crate::history::Retention { minute_days: parse("HISTORY_MINUTE_DAYS", "7")?, hour_days: parse("HISTORY_HOUR_DAYS", "400")? },
        };
        if !(1..=90).contains(&cfg.history.minute_days) || !(1..=3660).contains(&cfg.history.hour_days) {
            bail!("HISTORY_MINUTE_DAYS must be 1 to 90 and HISTORY_HOUR_DAYS 1 to 3660");
        }
        if cfg.session_ttl.is_zero() {
            bail!("SESSION_TTL_HOURS must be greater than zero");
        }
        Ok(cfg)
    }
}

fn var(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.trim().is_empty())
}

fn required(name: &str) -> anyhow::Result<String> {
    var(name).with_context(|| format!("environment variable {name} is required"))
}

fn parse<T: FromStr>(name: &str, default: &str) -> anyhow::Result<T>
where
    T::Err: std::fmt::Display,
{
    let raw = var(name).unwrap_or_else(|| default.to_string());
    raw.parse::<T>()
        .map_err(|e| anyhow::anyhow!("invalid {name}='{raw}': {e}"))
}
