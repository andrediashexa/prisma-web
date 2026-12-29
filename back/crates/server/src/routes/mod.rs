pub mod bgp_detail;
mod audit;
mod capture;
mod cgnat_screens;
mod content_traffic;
mod contents;
mod auth;
pub mod config;
mod dashboard;
mod log_watch;
mod ops;
mod pppoe;
mod route_table;
mod screens;
mod sso;
pub mod sdwan;
mod system;
pub mod system_update;
pub mod routers;
mod users;

use axum::extract::DefaultBodyLimit;
use axum::routing::{get, patch, post, put};
use axum::{Json, Router};
use serde_json::{json, Value};
use tower_http::trace::TraceLayer;

use crate::AppState;

pub fn router(state: AppState) -> Router {
    let api = Router::new()
        .route("/health", get(health))
        .route("/auth/login", post(auth::login))
        .route("/auth/logout", post(auth::logout))
        .route("/auth/me", get(auth::me))
        .route("/auth/password", post(auth::change_password))
        .route("/auth/sso", get(sso::offered))
        .route("/auth/sso/{provider}/start", get(sso::start))
        .route("/auth/sso/{provider}/callback", get(sso::callback))
        .route("/sso", get(sso::get_config).put(sso::put_settings))
        .route("/sso/{provider}", put(sso::put_provider))
        .route("/users/{id}/identities", axum::routing::delete(sso::unlink))
        .route("/users", get(users::list).post(users::create))
        .route("/users/{id}", patch(users::update).delete(users::delete))
        .route("/users/{id}/access", get(users::access))
        .route("/users/{id}/access/{router_id}", put(users::set_access))
        .route("/audit", get(audit::list))
        // prisma-web's own update (#103), through the updater.
        .route("/system/version", get(system_update::version))
        .route("/system/releases", get(system_update::releases))
        .route("/system/update", get(system_update::current).post(system_update::start))
        .route("/system/update/{id}", get(system_update::stream))
        .route("/system/update/{id}/status", get(system_update::status))
        // Whose content an address is (#130).
        .route("/contents", get(contents::list).post(contents::create))
        .route("/contents/lookup", get(contents::lookup))
        .route("/contents/classify", post(contents::classify))
        .route("/contents/refresh", post(contents::refresh))
        .route("/contents/{id}", patch(contents::update).delete(contents::delete))
        .route("/contents/{id}/prefixes", get(contents::prefixes))
        .route("/contents/{id}/manual", put(contents::set_manual))
        // Traffic by content (#141).
        .route("/content-traffic", get(content_traffic::fleet))
        .route("/routers/{id}/content-traffic", get(content_traffic::router).put(content_traffic::set))
        .route("/dashboard", get(dashboard::get).put(dashboard::put).delete(dashboard::reset))
        .route("/routers", get(routers::list).post(routers::create))
        .route("/routers/status", get(routers::status))
        // The SD-WAN map of the fleet (#108).
        .route("/sdwan/topology", get(sdwan::topology))
        .route("/routers/test", post(routers::test))
        .route("/routers/tls-profiles", get(routers::tls_profiles))
        .route("/routers/{id}", get(routers::get).patch(routers::update).delete(routers::delete))
        // Operational data and telemetry
        .route("/routers/{id}/version", get(ops::version))
        .route("/routers/{id}/system", get(ops::system))
        .route("/routers/{id}/system/load", get(ops::system_load))
        .route("/routers/{id}/interfaces", get(ops::interfaces))
        .route("/routers/{id}/interfaces/drops", get(ops::interface_drops))
        .route("/routers/{id}/pools", get(ops::pools))
        .route("/routers/{id}/subscriber", get(ops::subscriber))
        .route("/routers/{id}/sessions", get(ops::sessions))
        .route("/routers/{id}/bgp", get(ops::bgp))
        .route("/routers/{id}/bgp/neighbor", get(bgp_detail::neighbor))
        .route("/routers/{id}/ospf", get(ops::ospf))
        .route("/routers/{id}/isis", get(ops::isis))
        .route("/routers/{id}/vrrp", get(ops::vrrp))
        .route("/routers/{id}/bundles", get(ops::bundles))
        .route("/routers/{id}/tunnels", get(ops::tunnels))
        // Prisma 0.157.4 (#109): the steering rules and their state.
        .route("/routers/{id}/steering", get(ops::steering))
        // Prisma 0.156.12 (#102): the IPsec certificate store.
        .route("/routers/{id}/ipsec/pki", get(ops::ipsec_pki).post(ops::import_pki))
        .route("/routers/{id}/ipsec/pki/{name}", axum::routing::delete(ops::delete_pki))
        .route("/routers/{id}/show", post(ops::show))
        .route("/routers/{id}/clear", post(ops::clear))
        .route("/routers/{id}/schedule", get(ops::schedule))
        .route("/routers/{id}/cgnat/{screen}", get(cgnat_screens::screen))
        // The capture of one subscriber (Prisma 0.161.0, #140).
        .route("/routers/{id}/captures", get(capture::list).post(capture::start))
        .route("/routers/{id}/captures/{cid}", get(capture::get).delete(capture::delete))
        .route("/routers/{id}/captures/{cid}/stop", post(capture::stop))
        .route("/routers/{id}/captures/{cid}/analysis", get(capture::analysis))
        .route("/routers/{id}/captures/{cid}/pcap", get(capture::pcap))
        // Prisma 0.155.7 (#98): the BNG's PPPoE sessions.
        .route("/routers/{id}/pppoe/sessions", get(pppoe::sessions))
        .route("/routers/{id}/pppoe/sessions/{sid}", get(pppoe::session))
        .route("/routers/{id}/pppoe/summary", get(pppoe::summary))
        .route("/routers/{id}/pppoe/history", get(pppoe::history))
        .route("/routers/{id}/pppoe/verify", get(pppoe::verify))
        .route("/routers/{id}/screens/{name}", get(screens::screen))
        .route("/routers/{id}/segments/{name}/macs", get(screens::segment_macs))
        .route("/routers/{id}/snmp-file", get(screens::snmp_file))
        // Prisma 0.151.14 (#75): `show log`.
        .route("/routers/{id}/events", get(screens::events))
        // Prisma 0.152.2 (#79): `monitor log`.
        .route("/routers/{id}/events/watch", get(screens::watch_events))
        // Prisma 0.151.15 (#76): `show interface transceiver`.
        .route("/routers/{id}/transceivers", get(screens::transceivers))
        // Prisma 0.152.9 (#87): each CPU's load over time.
        .route("/routers/{id}/cpu-history", get(screens::cpu_history))
        .route("/routers/{id}/probe/{tool}", post(screens::probe))
        .route("/routers/{id}/bfd/watch", get(screens::watch_bfd))
        .route("/routers/{id}/system/upgrade", get(system::upgrade_status).post(system::upgrade))
        .route("/routers/{id}/system/{action}", post(system::action))
        .route("/routers/{id}/policies", get(ops::policies))
        .route("/routers/{id}/logging", get(ops::logging))
        .route("/routers/{id}/logging/watch", get(log_watch::watch))
        .route("/routers/{id}/policies/counters", get(ops::policy_counters))
        .route("/routers/{id}/policies/test", post(ops::test_policy))
        .route("/routers/{id}/routes", get(route_table::list))
        .route("/routers/{id}/routes/summary", get(route_table::summary))
        .route("/routers/{id}/metrics/traffic", get(ops::traffic))
        .route("/routers/{id}/metrics/cgnat", get(ops::cgnat))
        // Configuration
        .route("/routers/{id}/config/running", get(config::running))
        .route("/routers/{id}/config/grammar", get(config::grammar))
        .route("/routers/{id}/config/tree", get(config::tree))
        .route("/routers/{id}/config/validate", post(config::validate))
        // The configuration as fields (Prisma 0.149.20/0.149.22, #46).
        .route("/routers/{id}/config/typed", get(config::typed))
        .route("/routers/{id}/config/typed/{cid}/set", post(config::typed_set))
        .route("/routers/{id}/config/typed/{cid}/delete", post(config::typed_delete))
        .route("/routers/{id}/config/revisions", get(config::revisions))
        .route("/routers/{id}/config/pending", get(config::pending))
        .route("/routers/{id}/config/confirm", post(config::confirm))
        .route("/routers/{id}/config/save", post(config::save))
        .route("/routers/{id}/config/candidates", post(config::open))
        .route("/routers/{id}/config/candidates/{cid}", get(config::show_candidate).delete(config::close))
        .route("/routers/{id}/config/candidates/{cid}/edit", post(config::edit))
        .route("/routers/{id}/config/candidates/{cid}/compare", get(config::compare))
        .route("/routers/{id}/config/candidates/{cid}/check", post(config::check))
        .route("/routers/{id}/config/candidates/{cid}/rollback", post(config::rollback))
        .route("/routers/{id}/config/candidates/{cid}/commit", post(config::commit));

    Router::new()
        .nest("/api", api)
        .layer(DefaultBodyLimit::max(64 * 1024))
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

async fn health() -> Json<Value> {
    Json(json!({ "status": "ok", "version": env!("CARGO_PKG_VERSION") }))
}

/// An optional whole number from a query string, also behind `#[serde(flatten)]`, where
/// serde_urlencoded hands every value over as a string (#176).
pub fn opt_u32<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<u32>, D::Error> {
    #[derive(serde::Deserialize)]
    #[serde(untagged)]
    enum N {
        S(String),
        N(u32),
    }
    match <Option<N> as serde::Deserialize>::deserialize(d)? {
        None => Ok(None),
        Some(N::N(n)) => Ok(Some(n)),
        Some(N::S(s)) if s.trim().is_empty() => Ok(None),
        Some(N::S(s)) => s.trim().parse().map(Some).map_err(|_| serde::de::Error::custom(format!("'{s}' is not a whole number"))),
    }
}
