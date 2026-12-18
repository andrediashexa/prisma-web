//! Whose content an address is (#130): a catalog of contents (Google/YouTube, Netflix, Meta, ...)
//! and the prefixes prisma-web learns for each by itself, for any ISP and with no setup: the ranges
//! a provider publishes (Google, Cloudflare, AWS's CloudFront) and the prefixes its autonomous
//! systems announce (RIPEstat), refreshed daily; plus the operator's own prefixes. Learning from the
//! ISP's DNS is phase 2. No subscriber data is involved.
//!
//! When sources disagree the more trusted wins - manual, then DNS, then a published list, then an
//! AS's announcements - then the longest prefix, then a shared CDN (which does not claim a site).

use std::collections::BTreeSet;
use std::net::IpAddr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde_json::Value;
use sqlx::PgPool;
use uuid::Uuid;

/// A published list of ranges a shipped content refreshes from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum List {
    /// `goog.json`: every range Google serves from, Google Cloud's customers included.
    Google,
    /// `cloud.json`: Google Cloud's customers, more specific than `goog.json`'s, so they win.
    GoogleCloud,
    /// `ips-v4` and `ips-v6`.
    Cloudflare,
    /// AWS's `ip-ranges.json`, service CLOUDFRONT.
    CloudFront,
}

impl List {
    pub fn urls(self) -> &'static [&'static str] {
        match self {
            List::Google => &["https://www.gstatic.com/ipranges/goog.json"],
            List::GoogleCloud => &["https://www.gstatic.com/ipranges/cloud.json"],
            List::Cloudflare => &["https://www.cloudflare.com/ips-v4", "https://www.cloudflare.com/ips-v6"],
            List::CloudFront => &["https://ip-ranges.amazonaws.com/ip-ranges.json"],
        }
    }
}

pub struct Builtin {
    pub key: &'static str,
    pub name: &'static str,
    pub color: &'static str,
    pub shared: bool,
    pub asns: &'static [i64],
    pub domains: &'static [&'static str],
    pub list: Option<List>,
}

/// The contents prisma-web ships. Each AS was checked against its holder on RIPEstat.
pub const BUILTIN: &[Builtin] = &[
    Builtin { key: "google", name: "Google / YouTube", color: "#4285f4", shared: false, asns: &[15169, 36040, 43515], domains: &["google.com", "googlevideo.com", "youtube.com", "ytimg.com", "ggpht.com", "gstatic.com", "googleapis.com"], list: Some(List::Google) },
    Builtin { key: "google-cloud", name: "Google Cloud", color: "#34a853", shared: true, asns: &[396982], domains: &[], list: Some(List::GoogleCloud) },
    Builtin { key: "meta", name: "Meta", color: "#0866ff", shared: false, asns: &[32934, 63293], domains: &["facebook.com", "fbcdn.net", "instagram.com", "cdninstagram.com", "whatsapp.net", "whatsapp.com"], list: None },
    Builtin { key: "netflix", name: "Netflix", color: "#e50914", shared: false, asns: &[2906, 40027, 55095], domains: &["netflix.com", "nflxvideo.net", "nflxso.net", "nflxext.com"], list: None },
    Builtin { key: "microsoft", name: "Microsoft", color: "#00a4ef", shared: false, asns: &[8075], domains: &["microsoft.com", "windowsupdate.com", "xboxlive.com", "office.com", "live.com"], list: None },
    Builtin { key: "apple", name: "Apple", color: "#a2aaad", shared: false, asns: &[714, 6185], domains: &["apple.com", "icloud.com", "mzstatic.com", "aaplimg.com"], list: None },
    Builtin { key: "tiktok", name: "TikTok / ByteDance", color: "#fe2c55", shared: false, asns: &[396986, 138699], domains: &["tiktok.com", "tiktokcdn.com", "tiktokv.com", "byteoversea.com"], list: None },
    Builtin { key: "globo", name: "Globo", color: "#ff6a00", shared: false, asns: &[28604], domains: &["globo.com", "glbimg.com", "globoplay.com"], list: None },
    Builtin { key: "valve", name: "Valve / Steam", color: "#66c0f4", shared: false, asns: &[32590], domains: &["steampowered.com", "steamcontent.com", "steamserver.net"], list: None },
    Builtin { key: "riot", name: "Riot Games", color: "#d13639", shared: false, asns: &[6507], domains: &["riotgames.com", "riotcdn.net"], list: None },
    Builtin { key: "akamai", name: "Akamai", color: "#0099cc", shared: true, asns: &[20940, 16625, 21342], domains: &["akamaized.net", "akamaihd.net", "akamaiedge.net"], list: None },
    Builtin { key: "cloudflare", name: "Cloudflare", color: "#f38020", shared: true, asns: &[13335], domains: &[], list: Some(List::Cloudflare) },
    Builtin { key: "cloudfront", name: "Amazon CloudFront", color: "#ff9900", shared: true, asns: &[], domains: &["cloudfront.net"], list: Some(List::CloudFront) },
    Builtin { key: "fastly", name: "Fastly", color: "#ff282d", shared: true, asns: &[54113], domains: &["fastly.net", "fastlylb.net"], list: None },
];

pub fn builtin(key: &str) -> Option<&'static Builtin> {
    BUILTIN.iter().find(|b| b.key == key)
}

/// SQL for the rank of a source, the more trusted first.
pub const SOURCE_RANK: &str = "CASE p.source WHEN 'manual' THEN 0 WHEN 'dns' THEN 1 WHEN 'list' THEN 2 ELSE 3 END";

/// A prefix in canonical form, its host bits cleared: "192.0.2.7/24" is "192.0.2.0/24". An address
/// alone is a host prefix. None for what is not one.
pub fn normalize(text: &str) -> Option<String> {
    let text = text.trim();
    let (addr, len) = match text.split_once('/') {
        Some((a, l)) => (a.parse::<IpAddr>().ok()?, Some(l.parse::<u8>().ok()?)),
        None => (text.parse::<IpAddr>().ok()?, None),
    };
    match addr {
        IpAddr::V4(v4) => {
            let len = len.unwrap_or(32);
            if len > 32 {
                return None;
            }
            let mask = if len == 0 { 0 } else { u32::MAX << (32 - len) };
            Some(format!("{}/{len}", std::net::Ipv4Addr::from(u32::from(v4) & mask)))
        }
        IpAddr::V6(v6) => {
            let len = len.unwrap_or(128);
            if len > 128 {
                return None;
            }
            let mask = if len == 0 { 0 } else { u128::MAX << (128 - len) };
            Some(format!("{}/{len}", std::net::Ipv6Addr::from(u128::from(v6) & mask)))
        }
    }
}

/// What a lookup may be given: an address, or a prefix (a route), whose network must lie inside.
pub fn lookup_key(text: &str) -> Option<String> {
    let t = text.trim();
    if t.contains('/') { normalize(t) } else { t.parse::<IpAddr>().ok().map(|a| a.to_string()) }
}

fn collect(set: &mut BTreeSet<String>, v: Option<&str>) {
    if let Some(p) = v.and_then(normalize) {
        set.insert(p);
    }
}

/// `goog.json` or `cloud.json`: `{"prefixes": [{"ipv4Prefix": ...} | {"ipv6Prefix": ...}]}`.
pub fn parse_google(doc: &Value) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    for p in doc["prefixes"].as_array().into_iter().flatten() {
        collect(&mut out, p["ipv4Prefix"].as_str());
        collect(&mut out, p["ipv6Prefix"].as_str());
    }
    out
}

/// Cloudflare's `ips-v4` / `ips-v6`: one prefix a line.
pub fn parse_lines(text: &str) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    for line in text.lines() {
        collect(&mut out, Some(line));
    }
    out
}

/// AWS's `ip-ranges.json`, only `service`'s ranges.
pub fn parse_aws(doc: &Value, service: &str) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    for (list, field) in [("prefixes", "ip_prefix"), ("ipv6_prefixes", "ipv6_prefix")] {
        for p in doc[list].as_array().into_iter().flatten() {
            if p["service"].as_str() == Some(service) {
                collect(&mut out, p[field].as_str());
            }
        }
    }
    out
}

/// RIPEstat's announced-prefixes: `{"data": {"prefixes": [{"prefix": ...}]}}`.
pub fn parse_ripestat(doc: &Value) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    for p in doc["data"]["prefixes"].as_array().into_iter().flatten() {
        collect(&mut out, p["prefix"].as_str());
    }
    out
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(concat!("prisma-web/", env!("CARGO_PKG_VERSION")))
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())
}

/// Whether an answer is worth asking again: the server's trouble or a limit, not a refusal.
pub fn retryable(status: u16) -> bool {
    status >= 500 || status == 429
}

/// A source's text, tried up to 3 times, 2 s then 6 s apart, on a network error, a 5xx or a 429:
/// RIPEstat answered 502 once on a first refresh in service (#131).
async fn get(http: &reqwest::Client, url: &str) -> Result<String, String> {
    let mut last = String::new();
    for (attempt, wait) in [0u64, 2, 6].into_iter().enumerate() {
        if wait > 0 {
            tokio::time::sleep(Duration::from_secs(wait)).await;
        }
        match http.get(url).send().await {
            Err(e) => last = format!("{url} cannot be reached: {e}"),
            Ok(r) if r.status().is_success() => return r.text().await.map_err(|e| format!("{url}: {e}")),
            Ok(r) => {
                last = format!("{url} answered {}", r.status());
                if !retryable(r.status().as_u16()) {
                    break;
                }
            }
        }
        tracing::debug!(attempt, "{last}");
    }
    Err(last)
}

async fn get_json(http: &reqwest::Client, url: &str) -> Result<Value, String> {
    serde_json::from_str(&get(http, url).await?).map_err(|e| format!("{url} is not JSON: {e}"))
}

async fn fetch_list(http: &reqwest::Client, list: List) -> Result<BTreeSet<String>, String> {
    Ok(match list {
        List::Google | List::GoogleCloud => parse_google(&get_json(http, list.urls()[0]).await?),
        List::Cloudflare => {
            let mut all = BTreeSet::new();
            for url in list.urls() {
                all.extend(parse_lines(&get(http, url).await?));
            }
            all
        }
        List::CloudFront => parse_aws(&get_json(http, list.urls()[0]).await?, "CLOUDFRONT"),
    })
}

/// RIPEstat's base, overridable for a mirror.
fn ripestat() -> String {
    std::env::var("CONTENT_RIPESTAT_URL").ok().filter(|v| !v.is_empty()).unwrap_or_else(|| "https://stat.ripe.net".into())
}

async fn fetch_asns(http: &reqwest::Client, asns: &[i64]) -> Result<BTreeSet<String>, String> {
    let mut all = BTreeSet::new();
    for asn in asns {
        let url = format!("{}/data/announced-prefixes/data.json?resource=AS{asn}&sourceapp=prisma-web", ripestat());
        let got = parse_ripestat(&get_json(http, &url).await?);
        if got.is_empty() {
            return Err(format!("AS{asn} announces no prefix on RIPEstat"));
        }
        all.extend(got);
    }
    Ok(all)
}

/// Replaces a content's prefixes of one source, and records how it went. A failure, or an empty
/// answer, keeps the last good set.
async fn store(db: &PgPool, content: Uuid, source: &str, got: Result<BTreeSet<String>, String>) -> Result<usize, String> {
    let got = got.and_then(|s| if s.is_empty() { Err("the source gave no prefix".into()) } else { Ok(s) });
    match got {
        Ok(set) => {
            let list: Vec<String> = set.into_iter().collect();
            let n = list.len();
            let mut tx = db.begin().await.map_err(|e| e.to_string())?;
            sqlx::query("DELETE FROM content_prefixes WHERE content_id = $1 AND source = $2")
                .bind(content)
                .bind(source)
                .execute(&mut *tx)
                .await
                .map_err(|e| e.to_string())?;
            sqlx::query(
                "INSERT INTO content_prefixes (content_id, prefix, source)
                 SELECT $1, p::cidr, $3 FROM unnest($2::text[]) p ON CONFLICT DO NOTHING",
            )
            .bind(content)
            .bind(&list)
            .bind(source)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
            record(&mut *tx, content, source, true, n, None).await;
            tx.commit().await.map_err(|e| e.to_string())?;
            Ok(n)
        }
        Err(e) => {
            record(db, content, source, false, 0, Some(&e)).await;
            Err(e)
        }
    }
}

async fn record<'e, E: sqlx::PgExecutor<'e>>(db: E, content: Uuid, source: &str, ok: bool, n: usize, error: Option<&str>) {
    let r = sqlx::query(
        "INSERT INTO content_refresh (content_id, source, at, ok, prefixes, error) VALUES ($1, $2, now(), $3, $4, $5)
         ON CONFLICT (content_id, source) DO UPDATE SET at = now(), ok = $3,
                prefixes = CASE WHEN $3 THEN $4 ELSE content_refresh.prefixes END, error = $5",
    )
    .bind(content)
    .bind(source)
    .bind(ok)
    .bind(n as i32)
    .bind(error)
    .execute(db)
    .await;
    if let Err(e) = r {
        tracing::warn!("recording a content refresh: {e}");
    }
}

static REFRESHING: AtomicBool = AtomicBool::new(false);

pub fn refreshing() -> bool {
    REFRESHING.load(Ordering::Relaxed)
}

/// Refreshes every enabled content from its sources. False when one was already running.
pub async fn refresh_all(db: &PgPool) -> bool {
    if REFRESHING.swap(true, Ordering::SeqCst) {
        return false;
    }
    let result = refresh_inner(db).await;
    REFRESHING.store(false, Ordering::SeqCst);
    if let Err(e) = result {
        tracing::warn!("refreshing the contents: {e}");
    }
    true
}

async fn refresh_inner(db: &PgPool) -> Result<(), String> {
    let http = client()?;
    let rows: Vec<(Uuid, Option<String>, Vec<i64>)> = sqlx::query_as("SELECT id, key, asns FROM contents WHERE enabled ORDER BY name")
        .fetch_all(db)
        .await
        .map_err(|e| e.to_string())?;
    let (mut ok, mut failed) = (0, 0);
    for (id, key, asns) in rows {
        if let Some(list) = key.as_deref().and_then(builtin).and_then(|b| b.list) {
            match store(db, id, "list", fetch_list(&http, list).await).await {
                Ok(_) => ok += 1,
                Err(_) => failed += 1,
            }
        }
        if asns.is_empty() {
            sqlx::query("DELETE FROM content_prefixes WHERE content_id = $1 AND source = 'asn'").bind(id).execute(db).await.ok();
            sqlx::query("DELETE FROM content_refresh WHERE content_id = $1 AND source = 'asn'").bind(id).execute(db).await.ok();
        } else {
            match store(db, id, "asn", fetch_asns(&http, &asns).await).await {
                Ok(_) => ok += 1,
                Err(_) => failed += 1,
            }
        }
    }
    tracing::info!(ok, failed, "contents refreshed");
    Ok(())
}

/// Puts the shipped contents in the catalog; one already there is left as the operator keeps it.
pub async fn seed(db: &PgPool) -> anyhow::Result<()> {
    for b in BUILTIN {
        let domains: Vec<String> = b.domains.iter().map(|d| d.to_string()).collect();
        sqlx::query(
            "INSERT INTO contents (key, name, color, shared, asns, domains) VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (key) DO NOTHING",
        )
        .bind(b.key)
        .bind(b.name)
        .bind(b.color)
        .bind(b.shared)
        .bind(b.asns)
        .bind(&domains)
        .execute(db)
        .await?;
    }
    Ok(())
}

/// Daily refresh, from the start when the catalog was never refreshed or a day has passed.
/// `CONTENT_REFRESH=off` turns it off for an installation without the Internet.
pub async fn refresher(db: PgPool, enabled: bool) {
    if !enabled {
        tracing::info!("refreshing the contents is off (CONTENT_REFRESH)");
        return;
    }
    loop {
        // Due when a day has passed since the oldest good read, or, within the hour, while a
        // source of an enabled content has never been read or failed at its last try (#131).
        let due: bool = sqlx::query_scalar(
            "SELECT EXISTS (
                 SELECT 1 FROM contents c
                  WHERE c.enabled
                    AND (cardinality(c.asns) > 0 OR c.key = ANY($1))
                    AND NOT EXISTS (SELECT 1 FROM content_refresh r WHERE r.content_id = c.id AND r.ok AND r.at > now() - interval '24 hours'))
             OR EXISTS (
                 SELECT 1 FROM content_refresh r JOIN contents c ON c.id = r.content_id
                  WHERE c.enabled AND NOT r.ok AND r.at < now() - interval '1 hour')",
        )
        .bind(BUILTIN.iter().filter(|b| b.list.is_some()).map(|b| b.key).collect::<Vec<_>>())
        .fetch_one(&db)
        .await
        .unwrap_or(false);
        if due {
            refresh_all(&db).await;
        }
        tokio::time::sleep(Duration::from_secs(3600)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn prefixes_are_made_canonical() {
        assert_eq!(normalize("192.0.2.7/24").as_deref(), Some("192.0.2.0/24"));
        assert_eq!(normalize(" 198.51.100.1 ").as_deref(), Some("198.51.100.1/32"));
        assert_eq!(normalize("2001:db8::1/32").as_deref(), Some("2001:db8::/32"));
        assert_eq!(normalize("0.0.0.0/0").as_deref(), Some("0.0.0.0/0"));
        assert_eq!(normalize("192.0.2.0/33"), None);
        assert_eq!(normalize("2001:db8::/129"), None);
        assert_eq!(normalize("example.net"), None);
        assert_eq!(normalize(""), None);
        assert_eq!(lookup_key("203.0.113.9").as_deref(), Some("203.0.113.9"));
        assert_eq!(lookup_key("203.0.113.9/24").as_deref(), Some("203.0.113.0/24"));
        assert_eq!(lookup_key("nope"), None);
    }

    #[test]
    fn each_source_is_read() {
        let goog = json!({"syncToken": "1", "prefixes": [{"ipv4Prefix": "192.0.2.0/24"}, {"ipv6Prefix": "2001:db8::/32"}, {"ipv4Prefix": "bad"}]});
        assert_eq!(parse_google(&goog).into_iter().collect::<Vec<_>>(), ["192.0.2.0/24", "2001:db8::/32"]);
        assert_eq!(parse_lines("198.51.100.0/24\n\n2001:db8:1::/48\n").len(), 2);
        let aws = json!({
            "prefixes": [{"ip_prefix": "203.0.113.0/24", "service": "CLOUDFRONT"}, {"ip_prefix": "198.51.100.0/24", "service": "EC2"}],
            "ipv6_prefixes": [{"ipv6_prefix": "2001:db8:2::/48", "service": "CLOUDFRONT"}]
        });
        assert_eq!(parse_aws(&aws, "CLOUDFRONT").into_iter().collect::<Vec<_>>(), ["2001:db8:2::/48", "203.0.113.0/24"]);
        let ripe = json!({"data": {"prefixes": [{"prefix": "192.0.2.0/24", "timelines": []}, {"prefix": "2001:db8::/32"}]}});
        assert_eq!(parse_ripestat(&ripe).len(), 2);
        assert!(parse_ripestat(&json!({"status": "error"})).is_empty());
    }

    #[test]
    fn only_a_servers_trouble_is_asked_again() {
        assert!(retryable(502) && retryable(503) && retryable(500) && retryable(429));
        assert!(!retryable(404) && !retryable(400) && !retryable(403));
    }

    #[test]
    fn the_catalog_is_sound() {
        let mut keys = BTreeSet::new();
        for b in BUILTIN {
            assert!(keys.insert(b.key), "{} twice", b.key);
            assert!(!b.asns.is_empty() || b.list.is_some(), "{} has no source", b.key);
            assert!(b.color.len() == 7 && b.color.starts_with('#'), "{}", b.key);
        }
    }
}
