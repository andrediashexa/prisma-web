//! The BNG's configuration as fields (Prisma 0.155.7, #597; prisma-web #99): the `pppoe` block
//! and RADIUS under `aaa` > `radius`, read off their lines and written as the lines that
//! differ, removals first, staged like any typed edit.
//!
//! As on the box: a secret is never read (`password_set`, `secret_set`) and never echoed;
//! empty keeps the one configured and a new user, server or client needs one. A `pppoe`
//! SetConfig with an empty mask leaves the IPv6 fields and the shapers alone unless it sets
//! one (0.155.12, 0.155.15). From 0.156.5 the commit check says the blocks' refusals, so
//! SetConfig answers them (FAILED_PRECONDITION) and stages nothing.

use std::net::{IpAddr, Ipv4Addr};

use prisma_proto::v1::*;

use crate::config::Config;
use crate::typed::{Plan, Usage};

pub const RADIUS_PATH: [&str; 2] = ["aaa", "radius"];

/// The areas `pppoe` and `aaa` exist from 0.155.7.
pub fn typed() -> bool {
    crate::operational::release_at_least((0, 155, 7))
}

/// From 0.156.5 the check SetConfig runs says what a commit of the blocks refuses (#622).
pub fn checked_at_set() -> bool {
    crate::operational::release_at_least((0, 156, 5))
}

fn usage<T>(m: impl Into<String>) -> Result<T, Usage> {
    Err(Usage(m.into()))
}

fn path(p: &[&str]) -> Vec<String> {
    p.iter().map(|s| s.to_string()).collect()
}

/// The blocks a box on 0.155.7 or later starts with: lan0 is the access interface, RADIUS has
/// two servers and a Disconnect/CoA client. The secrets are the lab's own.
pub fn seed(c: &mut Config) {
    if typed() {
        seed_blocks(c);
    }
}

fn seed_blocks(c: &mut Config) {
    let pppoe = [
        "interface lan0",
        "gateway 100.64.0.1",
        "address-pool 100.64.0.0/22",
        "dns 192.0.2.53",
        "session-limit 16000",
        "rate-limit default 50000/25000",
        "local-user lab password lab-secret",
        "ipv6 prefix-pool 2001:db8:100::/40",
        "ipv6 delegated-pool 2001:db8:200::/40 length 56",
    ];
    let radius = [
        "server 192.0.2.10 secret radius-one priority 1",
        "server 192.0.2.11 secret radius-two priority 2",
        "nas-identifier bng-lab",
        "dynamic-authorization listen 192.168.20.1",
        "dynamic-authorization client 192.0.2.20 secret coa-secret",
        "rate-profile PLAN-300M down 300000 up 150000",
    ];
    c.edit(&path(&["pppoe"]), &pppoe.map(String::from)).ok().expect("seed pppoe lines");
    c.edit(&path(&RADIUS_PATH), &radius.map(String::from)).ok().expect("seed radius lines");
}

/// `local-user <n> password <s>`, `server <a> secret <s> …`, `dynamic-authorization client <a>
/// secret <s>`: the secret as `show running-config` prints it.
pub fn mask(line: &str) -> Option<String> {
    let w: Vec<&str> = line.split_whitespace().collect();
    let at = match w.as_slice() {
        ["local-user", _, "password", _, ..] => 3,
        ["server", _, "secret", _, ..] => 3,
        ["dynamic-authorization", "client", _, "secret", _, ..] => 4,
        _ => return None,
    };
    if w[at].starts_with('<') {
        return None;
    }
    let mut out: Vec<&str> = w.clone();
    out[at] = crate::typed::MASKED;
    Some(out.join(" "))
}

fn lines<'a>(c: &'a Config, p: &[&str]) -> &'a [String] {
    c.block(p).map_or(&[], |b| &b.lines)
}

fn after<'a>(w: &[&'a str], key: &str) -> Option<&'a str> {
    w.iter().position(|x| *x == key).and_then(|i| w.get(i + 1)).copied()
}

fn num(v: Option<&str>) -> u32 {
    v.and_then(|v| v.parse().ok()).unwrap_or(0)
}

// --- Reading ------------------------------------------------------------------

pub fn read_pppoe(c: &Config) -> PppoeConfig {
    let mut p = PppoeConfig { configured: c.block(&["pppoe"]).is_some(), ..Default::default() };
    for l in lines(c, &["pppoe"]) {
        let w: Vec<&str> = l.split_whitespace().collect();
        match w.as_slice() {
            ["interface", i] => p.interfaces.push((*i).into()),
            ["gateway", a] => p.gateway = (*a).into(),
            ["address-pool", a] => p.address_pools.push((*a).into()),
            ["dns", a] => p.dns_servers.push((*a).into()),
            ["authentication", m @ ..] => p.authentication = m.iter().map(|x| x.to_string()).collect(),
            ["session-limit", n] => p.session_limit = num(Some(n)),
            ["mtu", n] => p.mtu = num(Some(n)),
            ["tcp-mss", n] => p.tcp_mss = num(Some(n)),
            ["ac-name", n] => p.ac_name = (*n).into(),
            ["rate-limit", "default", r] => {
                let (d, u) = r.split_once('/').unwrap_or((r, "0"));
                p.rate_limit_default_down_kbit = num(Some(d));
                p.rate_limit_default_up_kbit = num(Some(u));
            }
            ["rate-limit", "download", m] => p.rate_limit_download = (*m).into(),
            ["rate-limit", "upload", m] => p.rate_limit_upload = (*m).into(),
            ["local-user", n, ..] => p.local_users.push(PppoeLocalUser { name: (*n).into(), password_set: true, ..Default::default() }),
            ["ipv6", "enable"] => p.ipv6_enable = true,
            ["ipv6", "prefix-pool", a] => p.ipv6_prefix_pools.push((*a).into()),
            ["ipv6", "delegated-pool", a, "length", n] => p.ipv6_delegated_pools.push(PppoeDelegatedPool { prefix: (*a).into(), length: num(Some(n)) }),
            ["ipv6", "dns", a] => p.ipv6_dns_servers.push((*a).into()),
            _ => {}
        }
    }
    p
}

/// A `server` line's settings, the secret taken apart so a change can keep it.
fn server_of(l: &str) -> Option<(RadiusServerConfig, String)> {
    let w: Vec<&str> = l.split_whitespace().collect();
    let ["server", address, ..] = w.as_slice() else { return None };
    let s = RadiusServerConfig {
        address: (*address).into(),
        secret_set: true,
        auth_port: after(&w, "auth-port").map_or(1812, |v| num(Some(v))),
        acct_port: after(&w, "acct-port").map_or(1813, |v| num(Some(v))),
        role: after(&w, "role").unwrap_or("both").into(),
        priority: num(after(&w, "priority")),
        ..Default::default()
    };
    Some((s, after(&w, "secret").unwrap_or_default().into()))
}

fn client_of(l: &str) -> Option<(RadiusClientConfig, String)> {
    let w: Vec<&str> = l.split_whitespace().collect();
    let ["dynamic-authorization", "client", address, ..] = w.as_slice() else { return None };
    Some((RadiusClientConfig { address: (*address).into(), secret_set: true, ..Default::default() }, after(&w, "secret").unwrap_or_default().into()))
}

pub fn read_aaa(c: &Config) -> AaaConfig {
    let configured = c.block(&["aaa"]).is_some() || c.block(&RADIUS_PATH).is_some();
    let mut r = RadiusConfig::default();
    let mut servers = vec![];
    for l in lines(c, &RADIUS_PATH) {
        let w: Vec<&str> = l.split_whitespace().collect();
        let opt = |v: &str| v.parse::<u32>().ok();
        match w.as_slice() {
            ["server", ..] => servers.extend(server_of(l).map(|(s, _)| s)),
            ["mode", m] => r.mode = (*m).into(),
            ["timeout", n] => r.timeout_seconds = opt(n),
            ["retries", n] => r.retries = opt(n),
            ["dead-time", n] => r.dead_time_seconds = opt(n),
            ["nas-identifier", n] => r.nas_identifier = (*n).into(),
            ["interim-interval", n] => r.interim_interval_seconds = opt(n),
            ["dynamic-authorization", "listen", a, ..] => {
                r.dynamic_authorization_listen = (*a).into();
                r.dynamic_authorization_port = after(&w, "port").map_or(3799, |v| num(Some(v)));
            }
            ["dynamic-authorization", "client", ..] => r.dynamic_authorization_clients.extend(client_of(l).map(|(c, _)| c)),
            ["rate-profile", n, "down", d, "up", u] => r.rate_profiles.push(RateProfileConfig { name: (*n).into(), down_kbit: num(Some(d)), up_kbit: num(Some(u)) }),
            _ => {}
        }
    }
    servers.sort_by_key(|s| s.priority);
    r.servers = servers;
    AaaConfig { configured, radius: Some(r) }
}

// --- Writing ------------------------------------------------------------------

/// The lines one SetConfig writes, removals first, as on the box.
#[derive(Default)]
struct Diff {
    removals: Vec<String>,
    additions: Vec<String>,
}

impl Diff {
    /// A statement with one value: "" is no statement.
    fn scalar(&mut self, stmt: &str, old: &str, new: &str) {
        if old == new {
            return;
        }
        if !old.is_empty() {
            self.removals.push(format!("no {stmt}"));
        }
        if !new.is_empty() {
            self.additions.push(format!("{stmt} {new}"));
        }
    }

    /// A statement repeated once per value, in the order given.
    fn list(&mut self, stmt: &str, old: &[String], new: &[String]) {
        for x in old.iter().filter(|x| !new.contains(x)) {
            self.removals.push(format!("no {stmt} {x}"));
        }
        for x in new.iter().filter(|x| !old.contains(x)) {
            self.additions.push(format!("{stmt} {x}"));
        }
    }

    fn plan(self, p: &[&str], new_block: bool) -> Plan {
        let mut lines = self.removals;
        lines.extend(self.additions);
        let shown_head = new_block.then(|| p.join(" > "));
        let mut plan = Plan::at(path(p), lines);
        if let Some(h) = shown_head {
            plan.shown.insert(0, h);
        }
        plan
    }
}

const PPPOE_FIELDS: [&str; 17] = [
    "interfaces", "gateway", "address_pools", "dns_servers", "authentication", "session_limit", "mtu", "tcp_mss", "ac_name",
    "rate_limit_default", "local_users", "ipv6_enable", "ipv6_prefix_pools", "ipv6_delegated_pools", "ipv6_dns_servers",
    "rate_limit_download", "rate_limit_upload",
];
/// Applied by an empty mask only when the request sets one of them (0.155.12, 0.155.15).
const PPPOE_WHEN_SET: [&str; 6] = ["ipv6_enable", "ipv6_prefix_pools", "ipv6_delegated_pools", "ipv6_dns_servers", "rate_limit_download", "rate_limit_upload"];

fn pppoe_mask<'a>(p: &PppoeConfig, fields: &'a [String]) -> Result<Vec<&'a str>, Usage> {
    if let Some(f) = fields.iter().find(|f| !PPPOE_FIELDS.contains(&f.as_str())) {
        return usage(format!("unknown field {f}"));
    }
    if !fields.is_empty() {
        return Ok(fields.iter().map(String::as_str).collect());
    }
    let ipv6 = p.ipv6_enable || !p.ipv6_prefix_pools.is_empty() || !p.ipv6_delegated_pools.is_empty() || !p.ipv6_dns_servers.is_empty();
    let shapers = !p.rate_limit_download.is_empty() || !p.rate_limit_upload.is_empty();
    Ok(PPPOE_FIELDS
        .into_iter()
        .filter(|f| !PPPOE_WHEN_SET.contains(f) || (f.starts_with("ipv6") && ipv6) || (f.starts_with("rate_limit_") && shapers))
        .collect())
}

fn n2s(n: u32) -> String {
    if n == 0 { String::new() } else { n.to_string() }
}

pub fn set_pppoe(c: &Config, p: &PppoeConfig, fields: &[String]) -> Result<Plan, Usage> {
    let named = pppoe_mask(p, fields)?;
    let cur = read_pppoe(c);
    let mut d = Diff::default();
    for f in &named {
        match *f {
            "interfaces" => {
                if p.interfaces.len() > 16 {
                    return usage("% at most 16 access interfaces");
                }
                d.list("interface", &cur.interfaces, &p.interfaces);
            }
            "gateway" => {
                if !p.gateway.is_empty() && p.gateway.parse::<Ipv4Addr>().is_err() {
                    return usage(format!("% '{}' is not an IPv4 address", p.gateway));
                }
                d.scalar("gateway", &cur.gateway, &p.gateway);
            }
            "address_pools" => d.list("address-pool", &cur.address_pools, &p.address_pools),
            "dns_servers" => {
                if p.dns_servers.len() > 2 {
                    return usage("% at most 2 DNS servers");
                }
                d.list("dns", &cur.dns_servers, &p.dns_servers);
            }
            "authentication" => {
                if let Some(m) = p.authentication.iter().find(|m| !["pap", "chap", "mschap-v2"].contains(&m.as_str())) {
                    return usage(format!("% '{m}' is not pap, chap or mschap-v2"));
                }
                d.scalar("authentication", &cur.authentication.join(" "), &p.authentication.join(" "));
            }
            "session_limit" => d.scalar("session-limit", &n2s(cur.session_limit), &n2s(p.session_limit)),
            "mtu" => d.scalar("mtu", &n2s(cur.mtu), &n2s(p.mtu)),
            "tcp_mss" => d.scalar("tcp-mss", &n2s(cur.tcp_mss), &n2s(p.tcp_mss)),
            "ac_name" => d.scalar("ac-name", &cur.ac_name, &p.ac_name),
            "rate_limit_default" => {
                let rate = |x: &PppoeConfig| match (x.rate_limit_default_down_kbit, x.rate_limit_default_up_kbit) {
                    (0, 0) => Ok(String::new()),
                    (0, _) | (_, 0) => usage("% rate-limit default: both rates are set or neither is"),
                    (a, b) => Ok(format!("{a}/{b}")),
                };
                d.scalar("rate-limit default", &rate(&cur)?, &rate(p)?);
            }
            "rate_limit_download" | "rate_limit_upload" => {
                let (way, old, new) = if *f == "rate_limit_download" {
                    ("download", &cur.rate_limit_download, &p.rate_limit_download)
                } else {
                    ("upload", &cur.rate_limit_upload, &p.rate_limit_upload)
                };
                if !["", "shaper", "policer"].contains(&new.as_str()) {
                    return usage(format!("% rate-limit {way}: '{new}' is not shaper or policer"));
                }
                d.scalar(&format!("rate-limit {way}"), old, new);
            }
            "local_users" => {
                for (i, u) in p.local_users.iter().enumerate() {
                    if u.name.is_empty() || u.name.contains(char::is_whitespace) {
                        return usage("% a local user's name is one word");
                    }
                    if p.local_users[..i].iter().any(|x| x.name == u.name) {
                        return usage(format!("% local user {} given twice", u.name));
                    }
                }
                for old in cur.local_users.iter().filter(|o| !p.local_users.iter().any(|u| u.name == o.name)) {
                    d.removals.push(format!("no local-user {}", old.name));
                }
                for u in &p.local_users {
                    let exists = cur.local_users.iter().any(|o| o.name == u.name);
                    match (exists, u.password.is_empty()) {
                        (_, false) => {
                            if exists {
                                d.removals.push(format!("no local-user {}", u.name));
                            }
                            d.additions.push(format!("local-user {} password {}", u.name, u.password));
                        }
                        (false, true) => return usage(format!("% local user {} needs a password", u.name)),
                        (true, true) => {}
                    }
                }
            }
            "ipv6_enable" => {
                match (cur.ipv6_enable, p.ipv6_enable) {
                    (false, true) => d.additions.push("ipv6 enable".into()),
                    (true, false) => d.removals.push("no ipv6 enable".into()),
                    _ => {}
                }
            }
            "ipv6_prefix_pools" => d.list("ipv6 prefix-pool", &cur.ipv6_prefix_pools, &p.ipv6_prefix_pools),
            "ipv6_delegated_pools" => {
                if let Some(x) = p.ipv6_delegated_pools.iter().find(|x| !(16..=64).contains(&x.length)) {
                    return usage(format!("% ipv6 delegated-pool {}: length {} is not 16 to 64", x.prefix, x.length));
                }
                let line = |x: &PppoeDelegatedPool| format!("{} length {}", x.prefix, x.length);
                for x in cur.ipv6_delegated_pools.iter().filter(|x| !p.ipv6_delegated_pools.contains(x)) {
                    d.removals.push(format!("no ipv6 delegated-pool {}", x.prefix));
                }
                for x in p.ipv6_delegated_pools.iter().filter(|x| !cur.ipv6_delegated_pools.contains(x)) {
                    d.additions.push(format!("ipv6 delegated-pool {}", line(x)));
                }
            }
            "ipv6_dns_servers" => {
                if p.ipv6_dns_servers.len() > 2 {
                    return usage("% at most 2 IPv6 DNS servers");
                }
                d.list("ipv6 dns", &cur.ipv6_dns_servers, &p.ipv6_dns_servers);
            }
            _ => unreachable!("checked by pppoe_mask"),
        }
    }
    Ok(d.plan(&["pppoe"], !cur.configured))
}

const AAA_FIELDS: [&str; 10] = [
    "radius.servers", "radius.mode", "radius.timeout_seconds", "radius.retries", "radius.dead_time_seconds", "radius.nas_identifier",
    "radius.interim_interval_seconds", "radius.dynamic_authorization", "radius.dynamic_authorization_clients", "radius.rate_profiles",
];

fn opt(n: Option<u32>) -> String {
    n.map(|n| n.to_string()).unwrap_or_default()
}

pub fn set_aaa(c: &Config, a: &AaaConfig, fields: &[String]) -> Result<Plan, Usage> {
    if let Some(f) = fields.iter().find(|f| !AAA_FIELDS.contains(&f.as_str())) {
        return usage(format!("unknown field {f}"));
    }
    let named: Vec<&str> = if fields.is_empty() { AAA_FIELDS.to_vec() } else { fields.iter().map(String::as_str).collect() };
    let new = a.radius.clone().unwrap_or_default();
    let cur_aaa = read_aaa(c);
    let cur = cur_aaa.radius.unwrap_or_default();
    let raw = lines(c, &RADIUS_PATH);
    let mut d = Diff::default();
    for f in named {
        match f {
            "radius.servers" => {
                if new.servers.len() > 8 {
                    return usage("% at most 8 RADIUS servers");
                }
                let mut next = cur.servers.iter().map(|s| s.priority).max().unwrap_or(0);
                for old in cur.servers.iter().filter(|o| !new.servers.iter().any(|s| s.address == o.address)) {
                    d.removals.push(format!("no server {}", old.address));
                }
                for s in &new.servers {
                    if s.address.parse::<Ipv4Addr>().is_err() {
                        return usage(format!("% '{}' is not an IPv4 address", s.address));
                    }
                    if !["", "both", "auth", "acct"].contains(&s.role.as_str()) {
                        return usage(format!("% role '{}' is not both, auth or acct", s.role));
                    }
                    let held = raw.iter().filter_map(|l| server_of(l)).find(|(o, _)| o.address == s.address);
                    let secret = match (&held, s.secret.is_empty()) {
                        (_, false) => s.secret.clone(),
                        (Some((_, kept)), true) => kept.clone(),
                        (None, true) => return usage(format!("% RADIUS server {} needs a secret", s.address)),
                    };
                    let priority = match (s.priority, &held) {
                        (0, Some((o, _))) => o.priority,
                        (0, None) => {
                            next += 1;
                            next
                        }
                        (p, _) => p,
                    };
                    let (auth, acct) = (if s.auth_port == 0 { 1812 } else { s.auth_port }, if s.acct_port == 0 { 1813 } else { s.acct_port });
                    let role = if s.role.is_empty() { "both" } else { &s.role };
                    let same = held.as_ref().is_some_and(|(o, kept)| {
                        (o.auth_port, o.acct_port, o.role.as_str(), o.priority) == (auth, acct, role, priority) && *kept == secret
                    });
                    if same {
                        continue;
                    }
                    if held.is_some() {
                        d.removals.push(format!("no server {}", s.address));
                    }
                    let mut line = format!("server {} secret {secret}", s.address);
                    if auth != 1812 {
                        line += &format!(" auth-port {auth}");
                    }
                    if acct != 1813 {
                        line += &format!(" acct-port {acct}");
                    }
                    if role != "both" {
                        line += &format!(" role {role}");
                    }
                    line += &format!(" priority {priority}");
                    d.additions.push(line);
                }
            }
            "radius.mode" => {
                if !["", "failover", "round-robin"].contains(&new.mode.as_str()) {
                    return usage(format!("% mode '{}' is not failover or round-robin", new.mode));
                }
                d.scalar("mode", &cur.mode, &new.mode);
            }
            "radius.timeout_seconds" => d.scalar("timeout", &opt(cur.timeout_seconds), &opt(new.timeout_seconds)),
            "radius.retries" => d.scalar("retries", &opt(cur.retries), &opt(new.retries)),
            "radius.dead_time_seconds" => d.scalar("dead-time", &opt(cur.dead_time_seconds), &opt(new.dead_time_seconds)),
            "radius.nas_identifier" => d.scalar("nas-identifier", &cur.nas_identifier, &new.nas_identifier),
            "radius.interim_interval_seconds" => d.scalar("interim-interval", &opt(cur.interim_interval_seconds), &opt(new.interim_interval_seconds)),
            "radius.dynamic_authorization" => {
                let listen = |r: &RadiusConfig| match (r.dynamic_authorization_listen.as_str(), r.dynamic_authorization_port) {
                    ("", _) => String::new(),
                    (a, 0 | 3799) => a.to_string(),
                    (a, p) => format!("{a} port {p}"),
                };
                if !new.dynamic_authorization_listen.is_empty() && new.dynamic_authorization_listen.parse::<Ipv4Addr>().is_err() {
                    return usage(format!("% '{}' is not an IPv4 address", new.dynamic_authorization_listen));
                }
                d.scalar("dynamic-authorization listen", &listen(&cur), &listen(&new));
            }
            "radius.dynamic_authorization_clients" => {
                for old in cur.dynamic_authorization_clients.iter().filter(|o| !new.dynamic_authorization_clients.iter().any(|x| x.address == o.address)) {
                    d.removals.push(format!("no dynamic-authorization client {}", old.address));
                }
                for x in &new.dynamic_authorization_clients {
                    let exists = cur.dynamic_authorization_clients.iter().any(|o| o.address == x.address);
                    match (exists, x.secret.is_empty()) {
                        (_, false) => {
                            if exists {
                                d.removals.push(format!("no dynamic-authorization client {}", x.address));
                            }
                            d.additions.push(format!("dynamic-authorization client {} secret {}", x.address, x.secret));
                        }
                        (false, true) => return usage(format!("% dynamic-authorization client {} needs a secret", x.address)),
                        (true, true) => {}
                    }
                }
            }
            "radius.rate_profiles" => {
                let line = |r: &RateProfileConfig| format!("{} down {} up {}", r.name, r.down_kbit, r.up_kbit);
                for old in cur.rate_profiles.iter().filter(|o| !new.rate_profiles.contains(o)) {
                    d.removals.push(format!("no rate-profile {}", old.name));
                }
                for r in new.rate_profiles.iter().filter(|r| !cur.rate_profiles.contains(r)) {
                    d.additions.push(format!("rate-profile {}", line(r)));
                }
            }
            _ => unreachable!("checked above"),
        }
    }
    Ok(d.plan(&RADIUS_PATH, !cur_aaa.configured))
}

/// DeleteConfig area `pppoe` or `aaa`: the whole block.
pub fn delete(c: &Config, area: &str) -> Result<Plan, Usage> {
    let configured = if area == "pppoe" { read_pppoe(c).configured } else { read_aaa(c).configured };
    if !configured {
        return usage(format!("% the configuration has no {area} block"));
    }
    Ok(Plan::at(vec![], vec![format!("no {area}")]))
}

// --- The commit check ---------------------------------------------------------

fn v4_net(p: &str) -> Option<(u32, u32)> {
    let (a, l) = p.split_once('/')?;
    let (a, l) = (u32::from(a.parse::<Ipv4Addr>().ok()?), l.parse::<u32>().ok().filter(|l| *l <= 32)?);
    let mask = if l == 0 { 0 } else { u32::MAX << (32 - l) };
    Some((a & mask, a | !mask))
}

/// An `address-pool`'s first and last address: a prefix or a range.
fn pool_span(p: &str) -> Option<(u32, u32)> {
    match p.split_once('-') {
        Some((a, b)) => Some((u32::from(a.parse::<Ipv4Addr>().ok()?), u32::from(b.parse::<Ipv4Addr>().ok()?))),
        None => v4_net(p),
    }
}

/// What a commit of `pppoe` and `aaa` refuses, each `pppoe: not applied: <why>` as the box
/// prints it: (path, line, message).
pub fn refusals(c: &Config) -> Vec<(Vec<String>, String, String)> {
    refusals_at(c, checked_at_set())
}

/// `since_0_156_5`: the two refusals #622 added.
fn refusals_at(c: &Config, since_0_156_5: bool) -> Vec<(Vec<String>, String, String)> {
    let mut out = vec![];
    let p = read_pppoe(c);
    let pp = path(&["pppoe"]);
    if p.configured {
        let mut say = |line: String, why: String| out.push((pp.clone(), line, format!("pppoe: not applied: {why}")));
        if p.gateway.is_empty() {
            say("gateway".into(), "no gateway".into());
        }
        if p.interfaces.is_empty() {
            say("interface".into(), "no access interface".into());
        }
        for i in p.interfaces.iter().filter(|i| c.iface(i).is_none()) {
            say(format!("interface {i}"), format!("interface {i} is not a card of the dataplane"));
        }
        if since_0_156_5 {
            // #622: a range no CGNAT pool serving VRF 0 or every VRF covers.
            let inside: Vec<(u32, u32)> = c.pool_names().iter().flat_map(|n| c.pool_side(n, "inside").0).filter_map(|x| v4_net(&x)).collect();
            for pool in &p.address_pools {
                let covered = pool_span(pool).is_some_and(|(a, b)| inside.iter().any(|(x, y)| *x <= a && b <= *y));
                if !covered {
                    say(format!("address-pool {pool}"), format!("address-pool {pool} is not covered by a CGNAT pool serving VRF 0: {pool} not covered"));
                }
            }
        }
    }
    let r = read_aaa(c).radius.unwrap_or_default();
    let rp = path(&RADIUS_PATH);
    let listen = &r.dynamic_authorization_listen;
    if !listen.is_empty() {
        if r.dynamic_authorization_clients.is_empty() {
            out.push((rp.clone(), format!("dynamic-authorization listen {listen}"), "aaa radius: not applied: dynamic-authorization listen with no client".into()));
        }
        let held = c.interfaces.iter().flat_map(|i| i.v4.iter()).any(|a| a.split('/').next() == Some(listen.as_str()));
        if since_0_156_5 && !held && listen.parse::<IpAddr>().is_ok() {
            out.push((rp, format!("dynamic-authorization listen {listen}"), format!("dynamic-authorization listen {listen}: not on this box")));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seeded() -> Config {
        let mut c = Config::seed("t");
        seed_blocks(&mut c);
        c
    }

    fn apply(c: &mut Config, p: &Plan) {
        for (path, lines) in &p.steps {
            c.edit(path, lines).ok().expect("staged");
        }
    }

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn the_blocks_are_read_and_a_secret_never_is() {
        let c = seeded();
        let p = read_pppoe(&c);
        assert!(p.configured);
        assert_eq!((p.interfaces.as_slice(), p.gateway.as_str(), p.rate_limit_default_down_kbit), (&s(&["lan0"])[..], "100.64.0.1", 50_000));
        assert_eq!(p.ipv6_delegated_pools, [PppoeDelegatedPool { prefix: "2001:db8:200::/40".into(), length: 56 }]);
        assert!(p.local_users[0].password_set && p.local_users[0].password.is_empty());
        let r = read_aaa(&c).radius.unwrap();
        assert_eq!(r.servers.iter().map(|s| (s.address.as_str(), s.priority, s.auth_port)).collect::<Vec<_>>(), [("192.0.2.10", 1, 1812), ("192.0.2.11", 2, 1812)]);
        assert_eq!((r.dynamic_authorization_port, r.timeout_seconds), (3799, None));
        let text = format!("{:?}{:?}{}", read_pppoe(&c), read_aaa(&c), c.masked());
        for secret in ["lab-secret", "radius-one", "coa-secret"] {
            assert!(!text.contains(secret), "{secret} is never read");
        }
        assert!(refusals_at(&c, true).is_empty(), "{:?}", refusals_at(&c, true));
    }

    #[test]
    fn a_change_writes_what_differs_and_keeps_a_secret() {
        let mut c = seeded();
        let mut p = read_pppoe(&c);
        p.gateway = "100.64.0.2".into();
        p.local_users.push(PppoeLocalUser { name: "new".into(), ..Default::default() });
        assert!(set_pppoe(&c, &p, &s(&["gateway", "local_users"])).is_err_and(|u| u.0.contains("needs a password")));
        p.local_users[1].password = "pw".into();
        let plan = set_pppoe(&c, &p, &s(&["gateway", "local_users"])).ok().unwrap();
        assert_eq!(plan.steps[0].1, ["no gateway", "gateway 100.64.0.2", "local-user new password pw"]);
        assert_eq!(plan.shown.last().unwrap(), "local-user new password <set, not shown>");
        apply(&mut c, &plan);
        assert_eq!(read_pppoe(&c).local_users.len(), 2);

        // An empty mask leaves IPv6 and the shapers alone unless it sets one.
        let mut whole = read_pppoe(&c);
        whole.ipv6_prefix_pools.clear();
        whole.ipv6_delegated_pools.clear();
        let plan = set_pppoe(&c, &whole, &[]).ok().unwrap();
        assert!(plan.steps[0].1.is_empty(), "{:?}", plan.steps[0].1);

        let mut a = read_aaa(&c);
        let r = a.radius.as_mut().unwrap();
        r.servers[1].auth_port = 1645;
        r.servers.push(RadiusServerConfig { address: "192.0.2.12".into(), ..Default::default() });
        assert!(set_aaa(&c, &a, &s(&["radius.servers"])).is_err_and(|u| u.0.contains("needs a secret")));
        a.radius.as_mut().unwrap().servers[2].secret = "three".into();
        let plan = set_aaa(&c, &a, &s(&["radius.servers"])).ok().unwrap();
        assert_eq!(plan.steps[0].1, ["no server 192.0.2.11", "server 192.0.2.11 secret radius-two auth-port 1645 priority 2", "server 192.0.2.12 secret three priority 3"]);
        assert!(plan.shown.iter().all(|l| !l.contains("radius-two") && !l.contains("three")), "{:?}", plan.shown);
    }

    #[test]
    fn the_commit_check_says_what_a_commit_refuses() {
        let mut c = seeded();
        let mut p = read_pppoe(&c);
        p.gateway.clear();
        p.interfaces = s(&["lan9"]);
        p.address_pools = s(&["10.0.0.0/24"]);
        let plan = set_pppoe(&c, &p, &s(&["gateway", "interfaces", "address_pools"])).ok().unwrap();
        apply(&mut c, &plan);
        let mut a = read_aaa(&c);
        let r = a.radius.as_mut().unwrap();
        r.dynamic_authorization_listen = "192.0.2.99".into();
        r.dynamic_authorization_clients.clear();
        let plan = set_aaa(&c, &a, &s(&["radius.dynamic_authorization", "radius.dynamic_authorization_clients"])).ok().unwrap();
        apply(&mut c, &plan);
        let said: Vec<String> = refusals_at(&c, true).into_iter().map(|(_, _, m)| m).collect();
        assert!(said.contains(&"pppoe: not applied: no gateway".to_string()), "{said:?}");
        assert!(said.iter().any(|m| m.contains("interface lan9 is not a card")));
        assert!(said.iter().any(|m| m.contains("10.0.0.0/24 not covered")));
        assert!(said.iter().any(|m| m.contains("listen with no client")));
        assert!(said.contains(&"dynamic-authorization listen 192.0.2.99: not on this box".to_string()));
        assert!(delete(&c, "pppoe").is_ok());
    }
}
