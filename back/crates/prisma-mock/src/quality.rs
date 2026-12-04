//! A tunnel's path quality (Prisma 0.156.16, #630; prisma-web #105): `quality probe`, `quality
//! threshold`, `quality hold` and `quality hysteresis` under `interface tun<n>`, read as
//! `TunnelConfig.quality_*`, refused by the VTY and `commit check` as the box words it
//! (src/prismash/quality.py), and the prober's figures in `Tunnel.quality_*`.
//!
//! The mock's underlay: every path answers in 12 to 20 ms, except the WAN toward
//! `CONGESTED`, which answers in about 90 ms - the seeded tun2, demoted past its 60 ms. A tunnel
//! that is down answers nothing. The figures move a little every 5 s, the prober's window.

use std::net::IpAddr;

use prisma_proto::v1::*;

use crate::config::{Config, Iface};

/// `quality ...` from 0.156.16.
pub fn enabled() -> bool {
    cfg!(test) || crate::operational::release_at_least((0, 156, 16))
}

/// The far end whose WAN is congested: what crosses it takes about 90 ms.
pub const CONGESTED: &str = "198.51.100.30";

const FIGURES: [&str; 3] = ["loss", "latency", "jitter"];
const MS_MAX: u32 = 60_000;
const USAGE: &str = "quality probe <stamp|icmp> [destination <address>] | quality threshold [loss <%>] [latency <ms>] [jitter <ms>] | quality hold <s> | quality hysteresis <%>";
const THRESHOLD_USAGE: &str = "expected: quality threshold [loss <1-100>] [latency <1-60000>] [jitter <1-60000>]";
/// The prober's window, in seconds: the figures are those of its last 50 probes.
pub const WINDOW: u64 = 5;

/// A tunnel's statements; None is not said.
#[derive(Default, Clone, PartialEq, Debug)]
pub struct Statements {
    pub probe: String,
    pub destination: String,
    pub loss: Option<u32>,
    pub latency: Option<u32>,
    pub jitter: Option<u32>,
    pub hold: Option<u32>,
    pub hysteresis: Option<u32>,
}

impl Statements {
    fn said(&self) -> bool {
        *self != Statements::default()
    }

    fn threshold(&self, k: &str) -> Option<u32> {
        match k {
            "loss" => self.loss,
            "latency" => self.latency,
            _ => self.jitter,
        }
    }

    fn set_threshold(&mut self, k: &str, v: Option<u32>) {
        match k {
            "loss" => self.loss = v,
            "latency" => self.latency = v,
            _ => self.jitter = v,
        }
    }

    /// The lines an interface block carries, in the box's order.
    fn lines(&self) -> Vec<String> {
        let mut out = vec![];
        if !self.probe.is_empty() {
            let dest = if self.destination.is_empty() { String::new() } else { format!(" destination {}", self.destination) };
            out.push(format!("quality probe {}{dest}", self.probe));
        }
        let th: Vec<String> = FIGURES.iter().filter_map(|k| self.threshold(k).map(|v| format!("{k} {v}"))).collect();
        if !th.is_empty() {
            out.push(format!("quality threshold {}", th.join(" ")));
        }
        for (k, v) in [("hold", self.hold), ("hysteresis", self.hysteresis)] {
            if let Some(v) = v {
                out.push(format!("quality {k} {v}"));
            }
        }
        out
    }
}

/// A tunnel's statements, read from its lines.
pub fn statements(i: &Iface) -> Statements {
    let mut q = Statements::default();
    for l in i.extra.iter().filter(|l| l.starts_with("quality ")) {
        let w: Vec<&str> = l.split_whitespace().collect();
        let _ = statement(&mut q, &w, false);
    }
    q
}

fn int_in(v: &str, lo: u32, hi: u32) -> Option<u32> {
    v.parse::<u32>().ok().filter(|n| (lo..=hi).contains(n))
}

/// One statement into `q`; Err is why it is not taken (quality.py `quality_statement`).
fn statement(q: &mut Statements, w: &[&str], no: bool) -> Result<(), String> {
    let (what, val) = match w {
        [_, what, val @ ..] => (*what, val),
        _ => ("", &[][..]),
    };
    if no && what.is_empty() {
        *q = Statements::default();
        return Ok(());
    }
    match what {
        "probe" if no => {
            q.probe.clear();
            q.destination.clear();
        }
        "probe" => {
            let usage = || "expected: quality probe <stamp|icmp> [destination <address>]".to_string();
            let dest = match val {
                [p] if matches!(*p, "stamp" | "icmp") => String::new(),
                [p, "destination", a] if matches!(*p, "stamp" | "icmp") => match a.parse::<IpAddr>() {
                    Ok(ip) if !ip.is_multicast() && !ip.is_unspecified() => ip.to_string(),
                    _ => return Err(format!("{a}: expected a unicast address")),
                },
                _ => return Err(usage()),
            };
            q.probe = val[0].into();
            q.destination = dest;
        }
        "threshold" if no => {
            let ks: Vec<&str> = if val.is_empty() { FIGURES.to_vec() } else { val.to_vec() };
            if ks.iter().any(|k| !FIGURES.contains(k)) {
                return Err("expected: no quality threshold [loss|latency|jitter]".into());
            }
            for k in ks {
                q.set_threshold(k, None);
            }
        }
        "threshold" => {
            if val.is_empty() || val.len() % 2 == 1 {
                return Err(THRESHOLD_USAGE.into());
            }
            let mut got: Vec<(&str, u32)> = vec![];
            for kv in val.chunks(2) {
                let (k, v) = (kv[0], kv[1]);
                if !FIGURES.contains(&k) || got.iter().any(|(g, _)| *g == k) {
                    return Err(THRESHOLD_USAGE.into());
                }
                let (top, unit) = if k == "loss" { (100, "percent") } else { (MS_MAX, "ms") };
                let Some(n) = int_in(v, 1, top) else { return Err(format!("quality threshold {k} {v}: expected 1-{top} ({unit})")) };
                got.push((k, n));
            }
            for (k, n) in got {
                q.set_threshold(k, Some(n));
            }
        }
        "hold" | "hysteresis" if no => {
            if what == "hold" {
                q.hold = None;
            } else {
                q.hysteresis = None;
            }
        }
        "hold" | "hysteresis" => {
            let (top, unit) = if what == "hold" { (3600, "seconds") } else { (90, "percent") };
            let n = match val {
                [v] => int_in(v, 0, top),
                _ => None,
            };
            let Some(n) = n else { return Err(format!("expected: quality {what} <0-{top}> ({unit})")) };
            if what == "hold" {
                q.hold = Some(n);
            } else {
                q.hysteresis = Some(n);
            }
        }
        _ => return Err(format!("expected: {USAGE}")),
    }
    Ok(())
}

/// One `[no] quality ...` line of an interface; Err is the VTY's refusal.
pub fn edit_line(i: &mut Iface, line: &str) -> Result<(), String> {
    if !crate::tunnels::is_tunnel(&i.name) {
        return Err("only a tun<n> tunnel takes quality statements".into());
    }
    let (no, body) = match line.strip_prefix("no ") {
        Some(b) => (true, b.trim()),
        None => (false, line.trim()),
    };
    let w: Vec<&str> = body.split_whitespace().collect();
    let mut q = statements(i);
    statement(&mut q, &w, no).map_err(|why| format!("quality: not taken: {why}"))?;
    let at = i.extra.iter().position(|l| l.starts_with("quality ")).unwrap_or(i.extra.len());
    i.extra.retain(|l| !l.starts_with("quality "));
    let at = at.min(i.extra.len());
    i.extra.splice(at..at, q.lines());
    Ok(())
}

/// The other address of the /30 or /31 (/126 or /127) `address` is on: where a probe goes when
/// it names no destination.
fn far_end(address: &str) -> Option<IpAddr> {
    let (a, len) = address.split_once('/')?;
    let ip: IpAddr = a.parse().ok()?;
    let len: u32 = len.parse().ok()?;
    let bits = if ip.is_ipv4() { 32 } else { 128 };
    let host = bits - len;
    let n: u128 = match ip {
        IpAddr::V4(v) => u32::from(v).into(),
        IpAddr::V6(v) => v.into(),
    };
    let net = n >> host << host;
    let other = match host {
        1 => net + 1 - (n - net),
        // A /30's two hosts, a /126's ::1 and ::2.
        2 if (net + 1..=net + 2).contains(&n) => net + 3 - (n - net),
        _ => return None,
    };
    Some(match ip {
        IpAddr::V4(_) => IpAddr::V4((other as u32).into()),
        IpAddr::V6(_) => IpAddr::V6(other.into()),
    })
}

/// (source, destination) of a tunnel's probes (quality.py `path_ends`).
fn path_ends(q: &Statements, i: &Iface) -> (String, String) {
    let addresses: Vec<&String> = i.v4.iter().chain(&i.v6).collect();
    let dest = if q.destination.is_empty() {
        addresses.iter().find_map(|a| far_end(a)).map(|a| a.to_string()).unwrap_or_default()
    } else {
        q.destination.clone()
    };
    let Ok(d) = dest.parse::<IpAddr>() else { return (String::new(), String::new()) };
    let src = addresses
        .iter()
        .filter_map(|a| a.split('/').next())
        .find(|a| a.parse::<IpAddr>().is_ok_and(|x| x.is_ipv4() == d.is_ipv4()) && *a != dest)
        .unwrap_or_default();
    (src.to_string(), dest)
}

/// What `commit check` refuses of a tunnel's statements, as (line, verdict), or None
/// (quality.py `quality_error`).
pub fn refusal(i: &Iface) -> Option<(String, String)> {
    let q = statements(i);
    if !q.said() {
        return None;
    }
    let first = i.extra.iter().find(|l| l.starts_with("quality ")).cloned().unwrap_or_default();
    if q.probe.is_empty() {
        return Some((first, "quality without a probe".into()));
    }
    let probe = q.lines().remove(0);
    let (src, dest) = path_ends(&q, i);
    if dest.is_empty() {
        return Some((probe, "no address to probe; on a wider subnet say 'quality probe <kind> destination <address>'".into()));
    }
    if src.is_empty() {
        let v = if dest.contains(':') { 6 } else { 4 };
        return Some((probe, format!("nothing to probe from: {dest} is IPv{v}, and this tunnel holds no address of that family")));
    }
    None
}

/// The statements as `TunnelConfig` carries them.
pub fn config(i: &Iface, t: &mut TunnelConfig) {
    let q = statements(i);
    t.quality_probe = q.probe.clone();
    t.quality_destination = q.destination.clone();
    t.quality_loss = q.loss.unwrap_or(0);
    t.quality_latency = q.latency.unwrap_or(0);
    t.quality_jitter = q.jitter.unwrap_or(0);
    t.quality_hold = q.hold.map_or(-1, |v| v as i32);
    t.quality_hysteresis = q.hysteresis.map_or(-1, |v| v as i32);
}

/// The prober's last window over one path: (loss %, latency ms, jitter ms), None when nothing
/// answered.
fn figures(t: &Tunnel, uptime: u64) -> Option<(f64, f64, f64)> {
    if t.state != "up" {
        return None;
    }
    let n = t.name.trim_start_matches("tun").parse::<u64>().unwrap_or(0);
    // A step every window, the same within it.
    let wobble = ((uptime / WINDOW + n) % 5) as f64 * 0.3;
    if t.destination == CONGESTED {
        return Some((0.0, 90.2 + wobble, 6.1 + wobble / 2.0));
    }
    Some((0.0, 12.4 + (n % 6) as f64 * 1.3 + wobble, 3.6 + wobble / 3.0))
}

fn show(k: &str, v: f64) -> String {
    if k == "loss" {
        format!("loss {v}%")
    } else {
        format!("{k} {v:.1} ms")
    }
}

fn round(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

/// The measured paths' figures into `tunnels` (ListTunnels): the state, why a path is demoted,
/// and what each demotion did - local preference 99 for the least bad of the demoted, 98 the
/// next, and a prepend that grows the same way.
pub fn measure(c: &Config, tunnels: &mut [Tunnel], uptime: u64) {
    let mut demoted: Vec<(f64, usize)> = vec![];
    for (k, t) in tunnels.iter_mut().enumerate() {
        let Some(i) = c.iface(&t.name) else { continue };
        let q = statements(i);
        if q.probe.is_empty() {
            continue;
        }
        let (_, dest) = path_ends(&q, i);
        let stamp = q.probe == "stamp";
        t.quality_probe = q.probe.clone();
        t.quality_destination = dest;
        t.quality_since_seconds = (uptime % 900) as i64;
        let unset = |t: &mut Tunnel| {
            t.quality_loss_percent = -1.0;
            t.quality_latency_ms = -1.0;
            t.quality_jitter_ms = -1.0;
            t.quality_out_loss_percent = -1.0;
            t.quality_back_loss_percent = -1.0;
            t.quality_out_jitter_ms = -1.0;
            t.quality_back_jitter_ms = -1.0;
        };
        unset(t);
        if uptime < WINDOW {
            t.quality_state = "measuring".into();
            t.quality_since_seconds = uptime as i64;
            continue;
        }
        let fig = figures(t, uptime);
        t.quality_probes = 50;
        let over: Vec<(String, f64)> = match fig {
            None => {
                t.quality_loss_percent = 100.0;
                vec![(format!("no probe answered in {WINDOW} s"), 10.0)]
            }
            Some((loss, latency, jitter)) => {
                t.quality_loss_percent = loss;
                t.quality_latency_ms = round(latency);
                t.quality_jitter_ms = round(jitter);
                if stamp {
                    t.quality_out_loss_percent = loss;
                    t.quality_back_loss_percent = loss;
                    t.quality_out_jitter_ms = round(jitter * 1.1);
                    t.quality_back_jitter_ms = round(jitter * 0.9);
                }
                [("loss", loss), ("latency", round(latency)), ("jitter", round(jitter))]
                    .into_iter()
                    .filter_map(|(k, v)| {
                        let th = q.threshold(k)?;
                        let unit = if k == "loss" { "%" } else { " ms" };
                        (v > f64::from(th)).then(|| (format!("{} over {th}{unit}", show(k, v)), v / f64::from(th)))
                    })
                    .collect()
            }
        };
        if over.is_empty() {
            t.quality_state = "good".into();
        } else {
            t.quality_state = "demoted".into();
            t.quality_reason = over.iter().map(|(w, _)| w.as_str()).collect::<Vec<_>>().join(", ");
            demoted.push((over.iter().map(|(_, s)| *s).fold(0.0, f64::max), k));
        }
    }
    demoted.sort_by(|a, b| a.0.total_cmp(&b.0));
    for (place, (_, k)) in demoted.into_iter().enumerate() {
        tunnels[k].quality_local_preference = 99u32.saturating_sub(place as u32).max(1);
        tunnels[k].quality_prepend = (place as u32 + 1).min(10);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    fn tunnel(c: &mut Config, name: &str, dest: &str, address: &str) {
        c.edit(&p(&[&format!("interface {name}")]), &p(&["tunnel mode gre", "tunnel source 203.0.113.10", &format!("tunnel destination {dest}"), &format!("ipv4 address {address}")])).ok().unwrap();
    }

    #[test]
    fn the_statements_are_kept_as_the_box_writes_them() {
        let mut c = Config::seed("x");
        tunnel(&mut c, "tun5", "198.51.100.5", "172.16.5.1/30");
        let at = p(&["interface tun5"]);
        c.edit(&at, &p(&["quality probe stamp", "quality threshold latency 60", "quality threshold loss 5", "quality hold 5"])).ok().unwrap();
        let i = c.iface("tun5").unwrap();
        assert_eq!(i.extra.iter().filter(|l| l.starts_with("quality ")).collect::<Vec<_>>(), ["quality probe stamp", "quality threshold loss 5 latency 60", "quality hold 5"]);
        let t = crate::tunnels::read(&c).into_iter().find(|t| t.name == "tun5").unwrap();
        assert_eq!((t.quality_probe.as_str(), t.quality_loss, t.quality_latency, t.quality_jitter, t.quality_hold, t.quality_hysteresis), ("stamp", 5, 60, 0, 5, -1));
        for (line, why) in [
            ("quality threshold loss 101", "quality: not taken: quality threshold loss 101: expected 1-100 (percent)"),
            ("quality hysteresis 91", "quality: not taken: expected: quality hysteresis <0-90> (percent)"),
            ("quality probe twamp", "quality: not taken: expected: quality probe <stamp|icmp> [destination <address>]"),
            ("quality probe icmp destination 224.0.0.1", "quality: not taken: 224.0.0.1: expected a unicast address"),
        ] {
            let e = c.edit(&at, &p(&[line])).err().unwrap();
            assert!(e.message.contains(why), "{line}: {}", e.message);
        }
        let e = c.edit(&p(&["interface lan0"]), &p(&["quality probe icmp"])).err().unwrap();
        assert!(e.message.contains("only a tun<n> tunnel takes quality statements"));
        c.edit(&at, &p(&["no quality threshold loss"])).ok().unwrap();
        assert_eq!(statements(c.iface("tun5").unwrap()).latency, Some(60));
        c.edit(&at, &p(&["no quality probe"])).ok().unwrap();
        assert!(crate::tunnels::refusals(&c).iter().any(|r| r.2 == "error: interface tun5: quality without a probe"));
        c.edit(&at, &p(&["no quality"])).ok().unwrap();
        assert!(!c.iface("tun5").unwrap().extra.iter().any(|l| l.starts_with("quality ")));
    }

    #[test]
    fn a_path_is_probed_at_its_far_end_or_where_it_is_told() {
        assert_eq!(far_end("172.16.5.1/30").unwrap().to_string(), "172.16.5.2");
        assert_eq!(far_end("172.16.255.5/31").unwrap().to_string(), "172.16.255.4");
        assert_eq!(far_end("2001:db8::1/126").unwrap().to_string(), "2001:db8::2");
        assert!(far_end("172.16.5.1/24").is_none());
        let mut c = Config::seed("x");
        tunnel(&mut c, "tun6", "198.51.100.6", "172.16.6.1/24");
        c.edit(&p(&["interface tun6"]), &p(&["quality probe icmp"])).ok().unwrap();
        assert!(crate::tunnels::refusals(&c).iter().any(|r| r.2.starts_with("error: interface tun6: no address to probe")));
        c.edit(&p(&["interface tun6"]), &p(&["quality probe icmp destination 2001:db8::6"])).ok().unwrap();
        assert!(crate::tunnels::refusals(&c).iter().any(|r| r.2.starts_with("error: interface tun6: nothing to probe from: 2001:db8::6 is IPv6")));
        c.edit(&p(&["interface tun6"]), &p(&["quality probe icmp destination 172.16.6.9"])).ok().unwrap();
        assert!(crate::tunnels::refusals(&c).is_empty());
    }

    #[test]
    fn a_path_past_its_threshold_is_demoted_and_says_why() {
        let mut c = Config::seed("x");
        tunnel(&mut c, "tun7", "198.51.100.7", "172.16.7.1/30");
        tunnel(&mut c, "tun8", CONGESTED, "172.16.8.1/30");
        tunnel(&mut c, "tun9", "198.51.100.9", "172.16.9.1/30");
        c.edit(&p(&["interface tun7"]), &p(&["quality probe stamp", "quality threshold latency 60"])).ok().unwrap();
        c.edit(&p(&["interface tun8"]), &p(&["quality probe stamp", "quality threshold latency 60 jitter 30"])).ok().unwrap();
        c.edit(&p(&["interface tun9"]), &p(&["quality probe icmp", "quality threshold latency 10"])).ok().unwrap();
        let mut l = crate::tunnels::list(&c, "", 100);
        measure(&c, &mut l, 100);
        let of = |n: &str| l.iter().find(|t| t.name == n).unwrap();
        let (good, bad, icmp) = (of("tun7"), of("tun8"), of("tun9"));
        assert_eq!((good.quality_state.as_str(), good.quality_destination.as_str(), good.quality_local_preference), ("good", "172.16.7.2", 0));
        assert!(good.quality_out_jitter_ms >= 0.0, "STAMP gives each direction");
        assert_eq!(bad.quality_state, "demoted");
        assert!(bad.quality_reason.starts_with("latency 9") && bad.quality_reason.ends_with("ms over 60 ms"), "{}", bad.quality_reason);
        assert_eq!(icmp.quality_state, "demoted");
        assert_eq!((icmp.quality_out_loss_percent, icmp.quality_back_jitter_ms), (-1.0, -1.0), "ICMP has no one-way figure");
        // The least bad of the demoted first: tun8 is 1.5x its threshold, tun9 more.
        assert_eq!((bad.quality_local_preference, bad.quality_prepend, icmp.quality_local_preference, icmp.quality_prepend), (99, 1, 98, 2));
        let mut early = crate::tunnels::list(&c, "tun7", 2);
        measure(&c, &mut early, 2);
        assert_eq!(early[0].quality_state, "measuring");
    }
}
