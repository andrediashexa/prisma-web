//! Tunnels (Prisma 0.156.10, #626; WireGuard 0.156.11, #627; prisma-web #101; IPsec 0.156.12,
//! #628, prisma-web #102): `interface tun<n>`
//! with its `tunnel` statements, read as fields (GetConfig area `tunnels`), written as lines
//! through Edit, listed as the dataplane has them (`ListTunnels`) and refused by the commit check
//! as the box words it.
//!
//! As on the box: a WireGuard private or preshared key is never read, only whether one is set;
//! `generate` makes one on the box and its public key is read. The rest of a tunnel - addresses,
//! vrf, mtu, tcp-mss, shutdown - is its interface's.
//!
//! IPsec's preshared key is as write-only; a certificate and its private key are never in the
//! configuration but in a store (`ListIpsecPki`, `ImportIpsecPki`, `DeleteIpsecPki`), which a
//! tunnel names.

use std::net::IpAddr;
use std::sync::Mutex;

use prisma_proto::v1::*;
use rand::RngCore;

use crate::config::{Config, Iface};

/// `interface tun<n>` and the area `tunnels` exist from 0.156.10.
/// The mock's own tests run as an older release: they see tunnels anyway (none is seeded there).
pub fn typed() -> bool {
    cfg!(test) || crate::operational::release_at_least((0, 156, 10))
}

/// `tunnel mode wireguard` from 0.156.11.
pub fn wireguard() -> bool {
    cfg!(test) || crate::operational::release_at_least((0, 156, 11))
}

/// `tunnel mode ipsec`, `tunnel protection ipsec` and the certificate store from 0.156.12.
pub fn ipsec() -> bool {
    cfg!(test) || crate::operational::release_at_least((0, 156, 12))
}

/// tun0 to tun1023.
pub fn is_tunnel(name: &str) -> bool {
    name.strip_prefix("tun")
        .filter(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()) && (n.len() == 1 || !n.starts_with('0')))
        .and_then(|n| n.parse::<u32>().ok())
        .is_some_and(|n| n <= 1023)
}

const WG_PORT: u32 = 51820;

/// Two tunnels a box on 0.156.10 starts with: a GRE one to a branch, and from 0.156.11 a
/// WireGuard one. Documentation addresses only.
pub fn seed(c: &mut Config) {
    if !typed() {
        return;
    }
    // The SD-WAN map's branch (#108): its tunnels are the far ends of the hub's.
    if std::env::var("MOCK_SDWAN").as_deref() == Ok("branch") {
        return seed_branch(c);
    }
    let gre = ["tunnel mode gre", "tunnel source 203.0.113.10", "tunnel destination 198.51.100.9", "description Branch office", "ipv4 address 172.16.255.1/30", "tcp-mss 1436"];
    edit(c, "tun0", &gre);
    if wireguard() {
        let key = key_of(b"seeded tun1 private key, the lab");
        let peer = public_of(&key_of(b"seeded tun1 peer key, the lab"));
        let wg = [
            "tunnel mode wireguard".to_string(),
            "tunnel source 203.0.113.10".into(),
            "tunnel destination 198.51.100.20".into(),
            format!("tunnel wireguard private-key {key}"),
            format!("tunnel wireguard peer-public-key {peer}"),
            "tunnel wireguard allowed-prefix 10.20.0.0/16".into(),
            "tunnel wireguard keepalive 25".into(),
            "description Remote site".into(),
            "ipv4 address 172.16.255.5/31".into(),
        ];
        edit(c, "tun1", &wg.iter().map(String::as_str).collect::<Vec<_>>());
    }
    if ipsec() {
        let ipsec = [
            "tunnel mode ipsec",
            "tunnel source 203.0.113.10",
            "tunnel destination 198.51.100.30",
            "tunnel ipsec preshared-key Zk3x9pQ2-vB7sT4mN8wR1yC6dF0hJ5aL",
            "tunnel ipsec remote-id branch2.example",
            "description Branch 2, IPsec",
            "ipv4 address 172.16.255.9/30",
            "mtu 1400",
        ];
        edit(c, "tun2", &ipsec);
    }
    // From 0.156.16 (#630) the paths are measured: tun0 by STAMP and good, tun1 by ICMP (its far
    // end is not a Prisma) with no threshold, tun2 by STAMP over the congested WAN, demoted.
    if crate::quality::enabled() {
        edit(c, "tun0", &["quality probe stamp", "quality threshold loss 5 latency 60 jitter 30", "quality hold 5"]);
        edit(c, "tun1", &["quality probe icmp"]);
        edit(c, "tun2", &["quality probe stamp", "quality threshold loss 5 latency 60 jitter 30", "quality hold 5"]);
    }
}

/// A branch of the seeded hub (`prisma-mock`), for the SD-WAN map (#108): tun0 is the far end of
/// the hub's GRE tun0 (the same /30, the ends swapped) and tun1 of its WireGuard tun1, each key
/// the one the other side holds as its peer's; eBGP to the hub runs over tun0.
fn seed_branch(c: &mut Config) {
    let gre = [
        "tunnel mode gre",
        "tunnel source 198.51.100.9",
        "tunnel destination 203.0.113.10",
        "description Hub, GRE",
        "ipv4 address 172.16.255.2/30",
        "tcp-mss 1436",
    ];
    edit(c, "tun0", &gre);
    let key = key_of(b"seeded tun1 peer key, the lab");
    let peer = public_of(&key_of(b"seeded tun1 private key, the lab"));
    let wg = [
        "tunnel mode wireguard".to_string(),
        "tunnel source 198.51.100.20".into(),
        "tunnel destination 203.0.113.10".into(),
        format!("tunnel wireguard private-key {key}"),
        format!("tunnel wireguard peer-public-key {peer}"),
        "tunnel wireguard keepalive 25".into(),
        "description Hub, WireGuard".into(),
        "ipv4 address 172.16.255.4/31".into(),
    ];
    edit(c, "tun1", &wg.iter().map(String::as_str).collect::<Vec<_>>());
    if crate::quality::enabled() {
        edit(c, "tun0", &["quality probe stamp", "quality threshold loss 5 latency 60 jitter 30", "quality hold 5"]);
        edit(c, "tun1", &["quality probe icmp"]);
    }
    let bgp = vec![crate::config::BGP_PATH[0].to_string()];
    let lines: Vec<String> = ["neighbor 172.16.255.1 remote-as 65000", "neighbor 172.16.255.1 description Hub over tun0"].iter().map(|l| l.to_string()).collect();
    c.edit(&bgp, &lines).ok().expect("seed the branch's session to the hub");
}

fn edit(c: &mut Config, name: &str, lines: &[&str]) {
    let path = vec![format!("interface {name}")];
    let lines: Vec<String> = lines.iter().map(|l| l.to_string()).collect();
    c.edit(&path, &lines).ok().expect("seed tunnel lines");
}

// --- Keys --------------------------------------------------------------------

fn base64(bytes: &[u8]) -> String {
    const A: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        for i in 0..4 {
            if i <= chunk.len() {
                out.push(A[(n >> (18 - 6 * i) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

/// A key as WireGuard writes one: 32 bytes, 44 characters of base64.
pub fn is_key(k: &str) -> bool {
    k.len() == 44 && k.ends_with('=') && k[..43].bytes().all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/')
}

fn key_of(seed: &[u8]) -> String {
    let mut b = [0u8; 32];
    for (i, x) in seed.iter().enumerate() {
        b[i % 32] = b[i % 32].wrapping_mul(31).wrapping_add(*x);
    }
    base64(&b)
}

/// The mock's stand-in for Curve25519: a public key that follows from the private one.
fn public_of(private: &str) -> String {
    key_of(&private.bytes().rev().chain(*b"public").collect::<Vec<_>>())
}

fn generated() -> String {
    let mut b = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut b);
    base64(&b)
}

// --- Editing -----------------------------------------------------------------

/// The statements with one value each: a new line replaces the old one.
const SINGLE: [&[&str]; 20] = [
    &["mode"],
    &["source"],
    &["destination"],
    &["underlay", "vrf"],
    &["wireguard", "listen-port"],
    &["wireguard", "private-key"],
    &["wireguard", "peer-public-key"],
    &["wireguard", "peer-port"],
    &["wireguard", "keepalive"],
    &["wireguard", "preshared-key"],
    &["protection"],
    &["ipsec", "preshared-key"],
    &["ipsec", "certificate"],
    &["ipsec", "ca"],
    &["ipsec", "local-id"],
    &["ipsec", "remote-id"],
    &["ipsec", "ike-version"],
    &["ipsec", "ike-lifetime"],
    &["ipsec", "sa-lifetime"],
    &["ipsec", "dpd"],
];

/// The statements that repeat: each line is one more.
const MULTI: [&[&str]; 5] = [
    &["wireguard", "allowed-prefix"],
    &["ipsec", "ike-proposal"],
    &["ipsec", "esp-proposal"],
    &["ipsec", "local-selector"],
    &["ipsec", "remote-selector"],
];

/// One `tunnel ...` line of `interface tun<n>`, kept in the interface's lines. Err is the VTY's
/// refusal.
pub fn edit_line(i: &mut Iface, line: &str) -> Result<(), String> {
    let (no, body) = match line.strip_prefix("no ") {
        Some(b) => (true, b.trim()),
        None => (false, line.trim()),
    };
    let w: Vec<&str> = body.split_whitespace().collect();
    let unknown = || format!("unknown command: {line}");
    if !is_tunnel(&i.name) || w.first() != Some(&"tunnel") {
        return Err(unknown());
    }
    let rest = &w[1..];
    let multi = MULTI.iter().find(|h| rest.starts_with(h));
    let head: &[&str] = match (SINGLE.iter().find(|h| rest.starts_with(h)), multi) {
        (Some(h), _) | (None, Some(h)) => h,
        (None, None) => return Err(unknown()),
    };
    let multi = multi.is_some();
    if head[0] == "wireguard" && !wireguard() || matches!(head[0], "ipsec" | "protection") && !ipsec() {
        return Err(unknown());
    }
    let value = &rest[head.len()..];
    let port = |v: &str| v.parse::<u32>().is_ok_and(|n| (1..=65535).contains(&n));
    if !(no && value.is_empty()) {
        let ok = match (head, value) {
            (["mode"], [m]) => matches!(*m, "gre" | "ipip") || (*m == "wireguard" && wireguard()) || (*m == "ipsec" && ipsec()),
            (["destination"], [a]) => a.parse::<IpAddr>().is_ok(),
            // An interface whose address the source follows from 0.156.14 (#631).
            (["source"], [a]) => a.parse::<IpAddr>().is_ok() || crate::wan::dhcp() && is_interface_name(a),
            (["underlay", "vrf"], [v]) => v.parse::<u32>().is_ok(),
            (["wireguard", "listen-port" | "peer-port" | "keepalive"], [v]) => port(v),
            (["wireguard", "private-key" | "preshared-key"], [k]) => *k == "generate" || is_key(k),
            (["wireguard", "peer-public-key"], [k]) => is_key(k),
            (["wireguard", "allowed-prefix"], [p]) => crate::config::valid_cidr(p, p.contains(':')),
            (["protection"], [v]) => *v == "ipsec",
            (["ipsec", word], [v]) => match ipsec_value(word, v) {
                Some(why) => return Err(why),
                None => true,
            },
            _ => false,
        };
        if !ok {
            return Err(format!("invalid value: {line}"));
        }
    }
    let key = |l: &str| l.split_whitespace().skip(1).take(head.len()).eq(head.iter().copied());
    if no {
        let before = i.extra.len();
        // A key is removed whatever it is (`no tunnel wireguard private-key <key>`): the line is
        // read with it blanked.
        let any = value.is_empty() || matches!(head[0], "wireguard" | "ipsec") && head[1].ends_with("-key");
        i.extra.retain(|l| !(key(l) && (any || *l == body)));
        if i.extra.len() == before {
            return Err(format!("{body} is not configured on {}", i.name));
        }
        return Ok(());
    }
    let mut body = body.to_string();
    if value == ["generate"] {
        body = format!("tunnel {} {}", head.join(" "), generated());
    }
    if multi {
        if !i.extra.contains(&body) {
            i.extra.push(body);
        }
    } else if let Some(l) = i.extra.iter_mut().find(|l| key(l)) {
        *l = body;
    } else {
        i.extra.push(body);
    }
    Ok(())
}

/// Why the box takes no `tunnel ipsec <word> <v>`, in its words (src/prismash/ipsec.py), or None.
/// A weak proposal and `ike-version 1` are taken: the commit check refuses them, saying why.
fn ipsec_value(word: &str, v: &str) -> Option<String> {
    let number = |lo: u32, hi: u32| match v.parse::<u32>() {
        Ok(n) if (lo..=hi).contains(&n) => None,
        _ => Some(format!("expected: tunnel ipsec {word} <{lo}-{hi}>")),
    };
    match word {
        "ike-version" => number(1, 2),
        "ike-lifetime" => number(60, 86400),
        "sa-lifetime" => number(20, 86400),
        "dpd" => number(0, 3600),
        "preshared-key" if v == "generate" => Some("'tunnel ipsec preshared-key generate' is typed at the prompt; a file carries the key".into()),
        "preshared-key" => psk_error(v),
        "certificate" | "ca" => (!is_store_name(v)).then(|| format!("expected: tunnel ipsec {word} <name>, a name from 'show ipsec pki'")),
        "local-id" | "remote-id" => {
            let ok = (1..=128).contains(&v.len()) && v.bytes().all(|b| b.is_ascii_alphanumeric() || b"@._:=,*/-".contains(&b));
            (!ok).then(|| "an identity is an address, a name or user@name, of letters, digits and @ . _ : = , * / -".into())
        }
        "local-selector" | "remote-selector" => (!crate::config::valid_cidr(v, v.contains(':'))).then(|| format!("expected: tunnel ipsec {word} <prefix>")),
        _ => proposal_tokens_error(v),
    }
}

/// A preshared key: 16 to 128 printable characters, no space, quote or backslash, not 0x or 0s.
pub fn psk_error(v: &str) -> Option<String> {
    if !(16..=128).contains(&v.len()) {
        return Some("a preshared key is 16 to 128 characters".into());
    }
    if v.bytes().any(|b| !(33..=126).contains(&b) || b == b'"' || b == b'\\') {
        return Some("a preshared key is printable ASCII with no space, quote or backslash".into());
    }
    if v.starts_with("0x") || v.starts_with("0s") {
        return Some("a preshared key may not start with 0x or 0s, which strongSwan reads as hex or base64".into());
    }
    None
}

fn is_store_name(v: &str) -> bool {
    let b = v.as_bytes();
    (1..=63).contains(&b.len()) && b[0].is_ascii_alphanumeric() && b.iter().all(|c| c.is_ascii_alphanumeric() || b"_.-".contains(c))
}

const ENCRYPTION: [&str; 8] = ["aes128", "aes192", "aes256", "aes128gcm16", "aes192gcm16", "aes256gcm16", "aes128gcm128", "aes256gcm128"];
const INTEGRITY: [&str; 3] = ["sha256", "sha384", "sha512"];
const PRF: [&str; 3] = ["prfsha256", "prfsha384", "prfsha512"];
const DH: [&str; 15] = ["modp2048", "modp3072", "modp4096", "modp6144", "modp8192", "ecp256", "ecp384", "ecp521", "ecp256bp", "ecp384bp", "ecp512bp", "curve25519", "x25519", "curve448", "x448"];
const ESN: [&str; 2] = ["esn", "noesn"];
/// Known and refused at the commit check, with the reason it is said with.
const WEAK: [(&str, &str); 18] = [
    ("des", "DES is a 56-bit key: broken (RFC 8221: MUST NOT)"),
    ("3des", "3DES is a 64-bit block cipher (RFC 8221: SHOULD NOT; refused here)"),
    ("cast128", "CAST is a 64-bit block cipher"),
    ("blowfish", "Blowfish is a 64-bit block cipher"),
    ("null", "NULL encryption carries the traffic in clear"),
    ("md5", "MD5 is broken (RFC 8221: MUST NOT)"),
    ("sha1", "SHA-1 is refused: docs/sdwan.md 4 allows SHA-2 only"),
    ("sha", "SHA-1 is refused: docs/sdwan.md 4 allows SHA-2 only"),
    ("prfsha1", "SHA-1 is refused: docs/sdwan.md 4 allows SHA-2 only"),
    ("prfmd5", "MD5 is broken (RFC 8247: MUST NOT)"),
    ("aesxcbc", "AES-XCBC is not SHA-2, which is what is allowed"),
    ("modp768", "DH group 1 is 768 bits (RFC 8247: MUST NOT)"),
    ("modp1024", "DH group 2 is 1024 bits (RFC 8247: SHOULD NOT; refused here)"),
    ("modp1536", "DH group 5 is 1536 bits (RFC 8247: SHOULD NOT; refused here)"),
    ("modp1024s160", "DH group 22 is 1024 bits (RFC 8247: SHOULD NOT)"),
    ("modp2048s224", "DH group 23 has a 224-bit subgroup (RFC 8247: SHOULD NOT)"),
    ("modp2048s256", "DH group 24 has a 256-bit subgroup (RFC 8247: SHOULD NOT)"),
    ("chacha20poly1305", "ChaCha20-Poly1305 is not offered for IPsec here: AES-GCM or AES-CBC with SHA-2 only"),
];

fn proposal_tokens_error(v: &str) -> Option<String> {
    let token = |t: &str| !t.is_empty() && t.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit());
    if !v.split('-').all(token) {
        return Some("a proposal is algorithms joined by '-', e.g. aes256gcm16-prfsha384-ecp384".into());
    }
    let known = |t: &str| [&ENCRYPTION[..], &INTEGRITY, &PRF, &DH, &ESN].iter().any(|l| l.contains(&t)) || WEAK.iter().any(|(w, _)| *w == t);
    v.split('-').find(|t| !known(t)).map(|t| format!("'{t}' is not an algorithm this box knows"))
}

/// Why a proposal is refused for `kind` ("ike" or "esp") at the commit check, or None.
fn proposal_error(v: &str, kind: &str) -> Option<String> {
    let toks: Vec<&str> = v.split('-').collect();
    if let Some((t, _)) = toks.iter().find_map(|t| WEAK.iter().find(|(w, _)| w == t)) {
        return Some(format!("{t} is refused in an {kind}-proposal"));
    }
    let enc: Vec<&&str> = toks.iter().filter(|t| ENCRYPTION.contains(t)).collect();
    if enc.is_empty() {
        return Some(format!("an {kind}-proposal has no cipher"));
    }
    if enc.iter().any(|t| !t.contains("gcm")) && !toks.iter().any(|t| INTEGRITY.contains(t)) {
        return Some(format!("an {kind}-proposal has AES-CBC and no integrity"));
    }
    if kind == "ike" && !toks.iter().any(|t| DH.contains(t)) {
        return Some("an ike-proposal has no DH group".into());
    }
    if kind == "ike" && toks.iter().any(|t| ESN.contains(t)) {
        return Some("an ike-proposal says esn".into());
    }
    None
}

// --- Reading -----------------------------------------------------------------

fn is_interface_name(a: &str) -> bool {
    a.starts_with(|c: char| c.is_ascii_lowercase()) && a.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

/// `tunnel source <interface>` (0.156.14, #631): the interface the source follows.
pub fn source_interface(i: &Iface) -> Option<&str> {
    value(i, "source").filter(|v| v.parse::<IpAddr>().is_err())
}

/// The box's placeholder source while the interface it follows has no address: in 0.0.0.0/8, or
/// 100::/64 toward an IPv6 destination.
pub fn is_placeholder(source: &str) -> bool {
    source.starts_with("0.0.0.") || source.starts_with("100::")
}

/// A tunnel's configuration with a followed source resolved: the interface's address of the
/// destination's family, its lease's, or the placeholder.
pub fn resolved(c: &Config, i: &Iface) -> TunnelConfig {
    let mut t = config(i);
    if t.source_interface.is_empty() {
        return t;
    }
    let v6 = t.destination.contains(':');
    let host = |a: &String| a.split('/').next().unwrap_or_default().to_string();
    let found = c.iface(&t.source_interface).and_then(|o| {
        if v6 {
            o.v6.first().map(host)
        } else {
            o.v4.first().map(host).or_else(|| crate::wan::dynamic_address(c, o).as_ref().map(host))
        }
    });
    t.source = found.unwrap_or_else(|| if v6 { "100::1".into() } else { "0.0.0.1".into() });
    t
}

fn value<'a>(i: &'a Iface, head: &str) -> Option<&'a str> {
    i.extra.iter().find_map(|l| l.strip_prefix("tunnel ").and_then(|r| r.strip_prefix(head)).and_then(|r| r.strip_prefix(' ')))
}

fn num(v: Option<&str>) -> u32 {
    v.and_then(|v| v.parse().ok()).unwrap_or(0)
}

/// The area `tunnels`: each tunnel's own statements, its keys only as set or not.
pub fn config(i: &Iface) -> TunnelConfig {
    let mode = value(i, "mode").unwrap_or_default().to_string();
    let private = value(i, "wireguard private-key");
    let protection = value(i, "protection").unwrap_or_default().to_string();
    let all = |head: &str| i.extra.iter().filter_map(|l| l.strip_prefix("tunnel ").and_then(|r| r.strip_prefix(head)).and_then(|r| r.strip_prefix(' '))).map(str::to_string).collect::<Vec<_>>();
    let mut t = TunnelConfig {
        name: i.name.clone(),
        encrypted: mode == "wireguard" || mode == "ipsec" || (mode == "gre" && protection == "ipsec"),
        ike_preshared_key_set: value(i, "ipsec preshared-key").is_some(),
        ike_certificate: value(i, "ipsec certificate").unwrap_or_default().into(),
        ike_ca: value(i, "ipsec ca").unwrap_or_default().into(),
        ike_local_id: value(i, "ipsec local-id").unwrap_or_default().into(),
        ike_remote_id: value(i, "ipsec remote-id").unwrap_or_default().into(),
        ike_proposals: all("ipsec ike-proposal"),
        esp_proposals: all("ipsec esp-proposal"),
        ike_lifetime: num(value(i, "ipsec ike-lifetime")),
        sa_lifetime: num(value(i, "ipsec sa-lifetime")),
        dpd: value(i, "ipsec dpd").and_then(|v| v.parse().ok()).unwrap_or(-1),
        ike_local_selectors: all("ipsec local-selector"),
        ike_remote_selectors: all("ipsec remote-selector"),
        protection,
        mode,
        source: value(i, "source").filter(|v| v.parse::<IpAddr>().is_ok()).unwrap_or_default().into(),
        source_interface: source_interface(i).unwrap_or_default().into(),
        destination: value(i, "destination").unwrap_or_default().into(),
        underlay_vrf: num(value(i, "underlay vrf")),
        listen_port: num(value(i, "wireguard listen-port")),
        peer_public_key: value(i, "wireguard peer-public-key").unwrap_or_default().into(),
        peer_port: num(value(i, "wireguard peer-port")),
        allowed_prefixes: i.extra.iter().filter_map(|l| l.strip_prefix("tunnel wireguard allowed-prefix ")).map(str::to_string).collect(),
        keepalive: num(value(i, "wireguard keepalive")),
        private_key_set: private.is_some(),
        preshared_key_set: value(i, "wireguard preshared-key").is_some(),
        public_key: private.map(public_of).unwrap_or_default(),
        ..Default::default()
    };
    crate::quality::config(i, &mut t);
    t
}

pub fn read(c: &Config) -> Vec<TunnelConfig> {
    c.interfaces.iter().filter(|i| is_tunnel(&i.name)).map(|i| resolved(c, i)).collect()
}

/// What a tunnel adds to every packet on the underlay: GRE's own and ESP's in transport mode
/// when IPsec protects it.
fn overhead(mode: &str, protected: bool, v6: bool) -> u32 {
    match (mode, v6) {
        ("gre", false) if protected => 64,
        ("gre", true) if protected => 84,
        ("ipsec", false) => 65,
        ("ipsec", true) => 85,
        ("gre", false) => 24,
        ("gre", true) => 44,
        ("ipip", false) => 20,
        ("ipip", true) => 40,
        ("wireguard", false) => 60,
        _ => 80,
    }
}

/// `show tunnel`: the tunnels the dataplane has, the running configuration's complete ones.
pub fn list(c: &Config, name: &str, uptime: u64) -> Vec<Tunnel> {
    c.interfaces
        .iter()
        .filter(|i| is_tunnel(&i.name) && (name.is_empty() || i.name == name) && refusals_of(c, i).is_empty())
        .map(|i| {
            let t = resolved(c, i);
            // Made from the placeholder, it waits for the address of the interface it follows.
            let waiting = is_placeholder(&t.source);
            let v6 = t.source.contains(':');
            let protected = is_protected(&t);
            let over = overhead(&t.mode, protected, v6);
            let ike = protected.then(|| ike_state(&t, i.shutdown, uptime)).unwrap_or_default();
            let wg = t.mode == "wireguard";
            let reached = wg && !t.destination.is_empty() && !i.shutdown;
            let port = if t.peer_port == 0 { WG_PORT } else { t.peer_port };
            let endpoint = match (reached, v6) {
                (false, _) => String::new(),
                (true, false) => format!("{}:{port}", t.destination),
                (true, true) => format!("[{}]:{port}", t.destination),
            };
            let bytes = if reached { uptime * 1_700 } else { 0 };
            Tunnel {
                name: i.name.clone(),
                state: if i.shutdown || waiting { "down" } else { "up" }.into(),
                addresses: i.v4.iter().chain(&i.v6).cloned().collect(),
                mtu: if i.mtu == 1500 { 1500 - over } else { i.mtu },
                overhead_bytes: over,
                tcp_mss: num(i.extra.iter().find_map(|l| l.strip_prefix("tcp-mss "))),
                linux_name: i.name.clone(),
                cgnat_translates: !c.pool_names().is_empty(),
                public_key: if wg { t.public_key.clone() } else { String::new() },
                listen_port: match (wg, t.listen_port) {
                    (false, _) => 0,
                    (true, 0) => WG_PORT,
                    (true, p) => p,
                },
                peer_public_key: t.peer_public_key.clone(),
                peer_endpoint: endpoint,
                peer_state: match (wg, reached) {
                    (false, _) => "",
                    (true, true) => "established",
                    (true, false) => "handshaking",
                }
                .into(),
                handshake_age_seconds: if reached { 37 } else { -1 },
                last_received_seconds: if reached { 3 } else { -1 },
                rx_bytes: bytes,
                tx_bytes: bytes / 2,
                rx_packets: bytes / 600,
                tx_packets: bytes / 1_200,
                keepalive: t.keepalive,
                allowed_prefixes: t.allowed_prefixes.clone(),
                mode: t.mode,
                source: t.source,
                source_interface: t.source_interface,
                destination: t.destination,
                underlay_vrf: t.underlay_vrf,
                encrypted: t.encrypted,
                ..ike
            }
        })
        .collect()
}

pub fn is_protected(t: &TunnelConfig) -> bool {
    t.mode == "ipsec" || t.mode == "gre" && t.protection == "ipsec"
}

/// What the IKE daemon has of a protected tunnel: one IKE SA and its CHILD SA once a peer is
/// there - the one at `destination`; a hub's tunnel (no destination) waits for its branch.
fn ike_state(t: &TunnelConfig, shutdown: bool, uptime: u64) -> Tunnel {
    // The seeded tunnel's key was mistyped at the branch once, before the daemon agreed.
    let failure = (t.name == "tun2").then(|| ("AUTHENTICATION_FAILED: the peer's AUTH payload did not verify (198.51.100.30)".to_string(), "2026-12-01 10:00:00".to_string()));
    let (last_failure, last_failure_at) = failure.unwrap_or_default();
    let mut out = Tunnel { last_failure, last_failure_at, ike_established_seconds: -1, ..Default::default() };
    if t.destination.is_empty() || shutdown {
        return out;
    }
    let age = uptime.min(14_000) as i64;
    let bytes = uptime * 900;
    out.ike_state = "ESTABLISHED".into();
    out.ike_peer = if t.destination.contains(':') { format!("[{}]:500", t.destination) } else { format!("{}:500", t.destination) };
    out.ike_established_seconds = age;
    out.ike_suite = "AES_GCM_16-256/PRF_HMAC_SHA2_384/ECP_384".into();
    let n = t.name.trim_start_matches("tun").parse::<u32>().unwrap_or(0);
    let child_age = (uptime % 3_000) as i64;
    out.child_sas = vec![IpsecChildSa {
        spi_in: format!("c{:07x}", 0x6db95d + n),
        spi_out: format!("c{:07x}", 0xdec115 + n),
        state: "INSTALLED".into(),
        age_seconds: child_age,
        rekey_in_seconds: 3_300 - child_age,
        suite: "AES_GCM_16-256".into(),
        bytes_in: bytes,
        bytes_out: bytes * 9 / 10,
        packets_in: bytes / 700,
        packets_out: bytes / 760,
    }];
    out
}

// --- The commit check --------------------------------------------------------

fn family(a: &str) -> Option<bool> {
    a.parse::<IpAddr>().ok().map(|a| a.is_ipv6())
}

/// What `commit check` refuses of one tunnel, as (line, message).
fn refusals_of(c: &Config, i: &Iface) -> Vec<(String, String)> {
    let t = resolved(c, i);
    let n = &i.name;
    let mut out = vec![];
    let mut say = |line: &str, m: String| out.push((line.to_string(), format!("error: interface {n}: {m}")));
    let wg = t.mode == "wireguard";
    if t.mode.is_empty() {
        say("tunnel mode", "a tunnel needs tunnel mode".into());
    }
    if t.source.is_empty() {
        say("tunnel source", "a tunnel needs tunnel source".into());
    }
    // A source that follows an interface needs one with something to follow (0.156.14, #631).
    if let Some(x) = source_interface(i) {
        match c.iface(x) {
            None => say(&format!("tunnel source {x}"), format!("tunnel source {x}: no interface {x}")),
            Some(o) if o.v4.is_empty() && o.v6.is_empty() && !crate::wan::is_dhcp(o) && !crate::wan::is_pppoe(o) => say(&format!("tunnel source {x}"), format!("tunnel source {x}: {x} has no address to follow")),
            _ => {}
        }
    }
    // An IPsec tunnel with no destination accepts any peer that authenticates: a hub's.
    if t.destination.is_empty() && !wg && t.mode != "ipsec" {
        say("tunnel destination", "a tunnel needs tunnel destination".into());
    }
    if !t.source.is_empty() && !t.destination.is_empty() && !is_placeholder(&t.source) {
        if family(&t.source) != family(&t.destination) {
            say("tunnel destination", "tunnel source and destination are of two families".into());
        } else if t.source == t.destination {
            say("tunnel destination", "one address as both ends".into());
        }
    }
    if wg {
        if !t.private_key_set {
            say("tunnel mode wireguard", "a WireGuard tunnel needs tunnel wireguard private-key".into());
        }
        if t.peer_public_key.is_empty() {
            say("tunnel mode wireguard", "a WireGuard tunnel needs tunnel wireguard peer-public-key".into());
        }
        if t.underlay_vrf != 0 {
            say(&format!("tunnel underlay vrf {}", t.underlay_vrf), "WireGuard does not take tunnel underlay vrf".into());
        }
        for a in i.v4.iter().chain(&i.v6) {
            let len = a.split_once('/').map(|(_, l)| l).unwrap_or_default();
            let ok = if a.contains(':') { matches!(len, "126" | "127") } else { matches!(len, "30" | "31") };
            if !ok {
                say(&format!("ipv4 address {a}"), format!("a WireGuard tunnel's address is a /30, /31, /126 or /127, not {a}"));
            }
        }
    }
    // A measured path needs a probe, somewhere to send it and an address to send it from
    // (0.156.16, #630).
    if let Some((line, m)) = crate::quality::refusal(i) {
        say(&line, m);
    }
    if !t.protection.is_empty() && t.mode != "gre" {
        say("tunnel protection ipsec", "tunnel protection ipsec is a GRE tunnel's".into());
    }
    if is_protected(&t) {
        if let Some((line, m)) = ipsec_error(i, &t) {
            say(&line, m);
        }
    }
    // Another tunnel before this one with the same ends, or WireGuard's port or peer key, or an
    // IPsec one the IKE daemon could not tell apart.
    for o in c.interfaces.iter().take_while(|o| o.name != *n).filter(|o| is_tunnel(&o.name)) {
        let u = resolved(c, o);
        if u.mode == t.mode && matches!(t.mode.as_str(), "gre" | "ipip") && (u.source.as_str(), u.destination.as_str(), u.underlay_vrf) == (t.source.as_str(), t.destination.as_str(), t.underlay_vrf) {
            say("tunnel destination", "a tunnel already made".into());
        }
        if is_protected(&t) && is_protected(&u) && (u.source.as_str(), u.destination.as_str(), u.ike_remote_id.as_str()) == (t.source.as_str(), t.destination.as_str(), t.ike_remote_id.as_str()) {
            say("tunnel ipsec remote-id", format!("an IPsec tunnel already made: {} has the same source, destination and remote-id", o.name));
        }
        if wg && u.mode == "wireguard" {
            let port = |p: u32| if p == 0 { WG_PORT } else { p };
            if port(u.listen_port) == port(t.listen_port) {
                say("tunnel wireguard listen-port", format!("listen-port {} is {}'s", port(t.listen_port), o.name));
            }
            if !t.peer_public_key.is_empty() && u.peer_public_key == t.peer_public_key {
                say("tunnel wireguard peer-public-key", format!("the peer's key is {}'s", o.name));
            }
        }
    }
    out
}

/// Why the commit check refuses an IPsec-protected tunnel, as (line, verdict), or None: in the
/// box's order (src/prismash/ipsec.py `ipsec_error`).
fn ipsec_error(i: &Iface, t: &TunnelConfig) -> Option<(String, String)> {
    if value(i, "ipsec ike-version") == Some("1") {
        return Some(("tunnel ipsec ike-version 1".into(), "IKEv1 is refused".into()));
    }
    for (list, kind) in [(&t.ike_proposals, "ike"), (&t.esp_proposals, "esp")] {
        if let Some((p, why)) = list.iter().find_map(|p| proposal_error(p, kind).map(|w| (p, w))) {
            return Some((format!("tunnel ipsec {kind}-proposal {p}"), why));
        }
    }
    let (psk, cert) = (t.ike_preshared_key_set, !t.ike_certificate.is_empty());
    if !psk && !cert {
        return Some(("tunnel mode ipsec".into(), "no tunnel ipsec preshared-key or certificate".into()));
    }
    if psk && cert {
        return Some(("tunnel ipsec certificate".into(), "both a preshared key and a certificate".into()));
    }
    if cert && t.ike_ca.is_empty() {
        return Some(("tunnel ipsec certificate".into(), "a certificate and no tunnel ipsec ca".into()));
    }
    for (name, kind) in [(&t.ike_certificate, "certificate"), (&t.ike_ca, "ca")] {
        if !name.is_empty() && !pki_list().iter().any(|p| p.name == *name && p.kind == kind) {
            return Some((format!("tunnel ipsec {kind} {name}"), format!("a certificate this box does not hold: {name}; import it with 'ipsec pki import {kind} {name}'")));
        }
    }
    if t.mode == "gre" && t.destination.is_empty() {
        return Some(("tunnel protection ipsec".into(), "GRE over IPsec has no destination".into()));
    }
    if t.mode == "gre" && (!t.ike_local_selectors.is_empty() || !t.ike_remote_selectors.is_empty()) {
        return Some(("tunnel protection ipsec".into(), "selectors on GRE over IPsec".into()));
    }
    if t.underlay_vrf != 0 {
        return Some((format!("tunnel underlay vrf {}", t.underlay_vrf), "tunnel underlay vrf on an IPsec tunnel".into()));
    }
    None
}

// --- The certificate store ---------------------------------------------------

/// What `show ipsec pki` holds: outside the configuration, so a commit or a rollback leaves it.
static PKI: Mutex<Option<Vec<IpsecPkiItem>>> = Mutex::new(None);

fn seeded_pki() -> Vec<IpsecPkiItem> {
    vec![
        IpsecPkiItem {
            name: "hub".into(),
            kind: "certificate".into(),
            subject: "CN=hub.example".into(),
            issuer: "CN=Lab CA".into(),
            not_after: "Dec  3 17:26:10 2027 GMT".into(),
            sha256_fingerprint: "1A:12:E7:A2:68:58:FE:16:63:C7:F7:D0:0B:0E:21:E4:90:D9:F5:EB:FD:BD:96:1F:EB:79:DD:1E:1F:6E:28:95".into(),
            key_held: true,
        },
        IpsecPkiItem {
            name: "lab-ca".into(),
            kind: "ca".into(),
            subject: "CN=Lab CA".into(),
            issuer: "CN=Lab CA".into(),
            not_after: "Dec  3 17:26:10 2027 GMT".into(),
            sha256_fingerprint: "DA:68:C2:50:42:0C:1C:88:63:F0:05:3E:A7:31:23:83:C5:44:3C:CB:2B:25:1A:F9:09:54:6F:93:58:9C:80:F7".into(),
            key_held: false,
        },
    ]
}

pub fn pki_list() -> Vec<IpsecPkiItem> {
    PKI.lock().unwrap().get_or_insert_with(seeded_pki).clone()
}

/// `ipsec pki import certificate|ca <name>`: the item, or the VTY's reason. The private key is
/// checked for and dropped: the mock keeps nothing of it.
pub fn pki_import(kind: &str, name: &str, pem: &str) -> Result<IpsecPkiItem, String> {
    if kind != "certificate" && kind != "ca" {
        return Err("expected: ipsec pki import certificate|ca <name>".into());
    }
    if !is_store_name(name) {
        return Err("a name is letters, digits, '_', '.' and '-', up to 63, starting with a letter or a digit".into());
    }
    let blocks: Vec<&str> = pem.lines().filter_map(|l| l.trim().strip_prefix("-----BEGIN ").and_then(|r| r.strip_suffix("-----"))).collect();
    let certs = blocks.iter().filter(|b| **b == "CERTIFICATE").count();
    let keys = blocks.iter().filter(|b| b.ends_with("PRIVATE KEY")).count();
    if blocks.iter().any(|b| *b == "ENCRYPTED PRIVATE KEY") || pem.contains("Proc-Type: 4,ENCRYPTED") {
        return Err("the private key is encrypted: import it without its passphrase (openssl pkey -in key.pem)".into());
    }
    match (kind, certs, keys) {
        ("ca", 1, 0) | ("certificate", 1, 1) => {}
        ("ca", _, _) => return Err("a CA is one CERTIFICATE block and no key".into()),
        _ => return Err("a certificate is one CERTIFICATE block and its PRIVATE KEY".into()),
    }
    let der = pem_der(pem, "CERTIFICATE").ok_or("the CERTIFICATE block is not base64")?;
    let (_, x) = x509_parser::parse_x509_certificate(&der).map_err(|_| "the CERTIFICATE block is not an X.509 certificate".to_string())?;
    use sha2::Digest;
    let fp = sha2::Sha256::digest(&der).iter().map(|b| format!("{b:02X}")).collect::<Vec<_>>().join(":");
    let item = IpsecPkiItem {
        name: name.into(),
        kind: kind.into(),
        subject: x.subject().to_string(),
        issuer: x.issuer().to_string(),
        not_after: chrono::DateTime::from_timestamp(x.validity().not_after.timestamp(), 0).map(|d| d.format("%b %e %H:%M:%S %Y GMT").to_string()).unwrap_or_default(),
        sha256_fingerprint: fp,
        key_held: kind == "certificate",
    };
    let mut store = PKI.lock().unwrap();
    let store = store.get_or_insert_with(seeded_pki);
    store.retain(|p| p.name != name);
    store.push(item.clone());
    store.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(item)
}

fn pem_der(pem: &str, label: &str) -> Option<Vec<u8>> {
    let begin = format!("-----BEGIN {label}-----");
    let end = format!("-----END {label}-----");
    let body: String = pem.split(&begin).nth(1)?.split(&end).next()?.split_whitespace().collect();
    unbase64(&body)
}

fn unbase64(s: &str) -> Option<Vec<u8>> {
    const A: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = vec![];
    let (mut acc, mut bits) = (0u32, 0);
    for c in s.bytes().take_while(|c| *c != b'=') {
        acc = (acc << 6) | A.iter().position(|a| *a == c)? as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    Some(out)
}

/// `ipsec pki delete <name>`: refused while a running tunnel names it.
pub fn pki_delete(c: &Config, name: &str) -> Result<IpsecPkiItem, (bool, String)> {
    if let Some(t) = read(c).into_iter().find(|t| t.ike_certificate == name || t.ike_ca == name) {
        return Err((false, format!("{name} is in use: {} names it", t.name)));
    }
    let mut store = PKI.lock().unwrap();
    let store = store.get_or_insert_with(seeded_pki);
    let at = store.iter().position(|p| p.name == name).ok_or((true, format!("no certificate {name} in the store")))?;
    Ok(store.remove(at))
}

/// Every tunnel's refusals, as `Config::list_refusals` gives them: (path, line, message).
pub fn refusals(c: &Config) -> Vec<(Vec<String>, String, String)> {
    c.interfaces
        .iter()
        .filter(|i| is_tunnel(&i.name))
        .flat_map(|i| refusals_of(c, i).into_iter().map(|(l, m)| (vec![format!("interface {}", i.name)], l, m)))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn a_tunnel_is_an_interface_with_its_own_statements() {
        assert!(is_tunnel("tun0") && is_tunnel("tun1023") && !is_tunnel("tun1024") && !is_tunnel("tun01") && !is_tunnel("tun"));
        let mut c = Config::seed("x");
        c.edit(&p(&["interface tun3"]), &p(&["tunnel mode gre", "tunnel source 203.0.113.10", "tunnel destination 198.51.100.3", "ipv4 address 172.16.0.1/30"])).ok().unwrap();
        let t = read(&c).into_iter().find(|t| t.name == "tun3").unwrap();
        assert_eq!((t.mode.as_str(), t.source.as_str(), t.destination.as_str(), t.encrypted), ("gre", "203.0.113.10", "198.51.100.3", false));
        let l = list(&c, "tun3", 100);
        assert_eq!((l[0].overhead_bytes, l[0].mtu, l[0].state.as_str()), (24, 1476, "up"));
        assert!(c.edit(&p(&["interface tun3"]), &p(&["tunnel mode vxlan"])).is_err());
        c.edit(&p(&["interface tun3"]), &p(&["no tunnel destination"])).ok().unwrap();
        assert!(list(&c, "tun3", 100).is_empty(), "the dataplane has only what a commit would take");
        assert!(refusals(&c).iter().any(|r| r.2 == "error: interface tun3: a tunnel needs tunnel destination"));
    }

    #[test]
    fn the_sdwan_branch_is_the_far_end_of_the_hubs_tunnels() {
        let mut hub = Config::seed("hub");
        seed(&mut hub);
        let mut branch = Config::seed("branch");
        seed_branch(&mut branch);
        let (h, b) = (read(&hub), read(&branch));
        let of = |v: &[TunnelConfig], n: &str| v.iter().find(|t| t.name == n).cloned().unwrap();
        let (h0, b0) = (of(&h, "tun0"), of(&b, "tun0"));
        assert_eq!((b0.source.as_str(), b0.destination.as_str()), (h0.destination.as_str(), h0.source.as_str()), "the ends swapped");
        let (h1, b1) = (of(&h, "tun1"), of(&b, "tun1"));
        assert_eq!((h1.peer_public_key.as_str(), b1.peer_public_key.as_str()), (b1.public_key.as_str(), h1.public_key.as_str()), "each holds the other's key");
        assert!(branch.bgp_neighbors().iter().any(|(p, _)| p == "172.16.255.1"), "BGP to the hub over tun0");
    }

    #[test]
    fn a_source_follows_an_interface_and_waits_for_its_address() {
        let mut c = Config::seed("x");
        c.edit(&p(&["interface lan0.20"]), &p(&["no ipv4 address 192.168.20.1/24", "ipv4 address dhcp"])).ok().unwrap();
        c.edit(&p(&["interface tun30"]), &p(&["tunnel mode gre", "tunnel source lan0.20", "tunnel destination 198.51.100.31", "ipv4 address 172.16.30.1/30"])).ok().unwrap();
        let t = read(&c).into_iter().find(|t| t.name == "tun30").unwrap();
        let leased = crate::wan::leased(&c, c.iface("lan0.20").unwrap()).unwrap();
        assert_eq!((t.source_interface.as_str(), t.source.as_str()), ("lan0.20", leased.split('/').next().unwrap()));
        assert_eq!(crate::wan::lease(&c, c.iface("lan0.20").unwrap(), 0).unwrap().followed_by, ["tun30"]);
        c.edit(&p(&["interface lan0.20"]), &p(&["shutdown"])).ok().unwrap();
        let l = list(&c, "tun30", 100);
        assert_eq!((l[0].source.as_str(), l[0].state.as_str(), l[0].source_interface.as_str()), ("0.0.0.1", "down", "lan0.20"), "made from the placeholder");
        c.edit(&p(&["interface tun31"]), &p(&["tunnel mode ipip", "tunnel source wan9", "tunnel destination 198.51.100.32"])).ok().unwrap();
        assert!(refusals(&c).iter().any(|r| r.2 == "error: interface tun31: tunnel source wan9: no interface wan9"), "{:?}", refusals(&c));
        assert!(c.edit(&p(&["interface tun31"]), &p(&["tunnel source 9wan"])).is_err());
    }

    #[test]
    fn a_wireguard_key_is_generated_on_the_box_and_never_read() {
        let mut c = Config::seed("x");
        let peer = public_of(&key_of(b"peer"));
        c.edit(
            &p(&["interface tun4"]),
            &p(&["tunnel mode wireguard", "tunnel source 203.0.113.10", "tunnel wireguard private-key generate", &format!("tunnel wireguard peer-public-key {peer}"), "ipv4 address 172.16.0.9/31"]),
        )
        .ok()
        .unwrap();
        let t = read(&c).into_iter().find(|t| t.name == "tun4").unwrap();
        assert!(t.encrypted && t.private_key_set && !t.preshared_key_set && is_key(&t.public_key));
        assert!(!format!("{t:?}").contains("generate"));
        let text = c.render();
        let key = text.lines().find_map(|l| l.trim().strip_prefix("tunnel wireguard private-key ")).unwrap();
        assert!(is_key(key), "the text holds the key the box made");
        assert!(!format!("{t:?}").contains(key), "the typed read never does");
        let l = list(&c, "tun4", 100);
        assert_eq!((l[0].peer_state.as_str(), l[0].handshake_age_seconds, l[0].listen_port), ("handshaking", -1, 51820), "no endpoint: the peer is waited for");
        // As the back end sends it back: the masked line given its key again (#100).
        let key = key.to_string();
        c.edit(&p(&["interface tun4"]), &p(&[&format!("no tunnel wireguard private-key {key}")])).ok().unwrap();
        assert!(refusals(&c).iter().any(|r| r.2.ends_with("needs tunnel wireguard private-key")));
    }

    #[test]
    fn the_commit_check_refuses_what_a_tunnel_cannot_be() {
        let mut c = Config::seed("x");
        let peer = public_of(&key_of(b"peer"));
        let key = key_of(b"mine");
        c.edit(&p(&["interface tun5"]), &p(&["tunnel mode ipip", "tunnel source 203.0.113.10", "tunnel destination 2001:db8::1"])).ok().unwrap();
        c.edit(&p(&["interface tun6"]), &p(&["tunnel mode wireguard", "tunnel source 203.0.113.10", &format!("tunnel wireguard private-key {key}"), &format!("tunnel wireguard peer-public-key {peer}"), "tunnel underlay vrf 5", "ipv4 address 172.16.0.0/24"])).ok().unwrap();
        c.edit(&p(&["interface tun7"]), &p(&["tunnel mode wireguard", "tunnel source 203.0.113.10", &format!("tunnel wireguard private-key {key}"), &format!("tunnel wireguard peer-public-key {peer}")])).ok().unwrap();
        let said: Vec<String> = refusals(&c).into_iter().map(|r| r.2).collect();
        for m in [
            "error: interface tun5: tunnel source and destination are of two families",
            "error: interface tun6: WireGuard does not take tunnel underlay vrf",
            "error: interface tun6: a WireGuard tunnel's address is a /30, /31, /126 or /127, not 172.16.0.0/24",
            "error: interface tun7: listen-port 51820 is tun6's",
            "error: interface tun7: the peer's key is tun6's",
        ] {
            assert!(said.iter().any(|s| s == m), "{m} in {said:?}");
        }
    }

    #[test]
    fn an_ipsec_tunnel_negotiates_and_its_key_is_never_read() {
        let mut c = Config::seed("x");
        let psk = "a-long-enough-key-for-ike-2026";
        c.edit(&p(&["interface tun8"]), &p(&["tunnel mode ipsec", "tunnel source 203.0.113.10", "tunnel destination 198.51.100.40", &format!("tunnel ipsec preshared-key {psk}"), "tunnel ipsec dpd 0", "ipv4 address 172.16.8.1/30"])).ok().unwrap();
        let t = read(&c).into_iter().find(|t| t.name == "tun8").unwrap();
        assert!(t.encrypted && t.ike_preshared_key_set && t.dpd == 0 && t.ike_lifetime == 0);
        assert!(!format!("{t:?}").contains(psk), "the typed read never has the key");
        assert!(c.render().contains(psk), "the text the box holds does");
        assert!(!crate::config::masked(&c.render()).contains(psk), "Compare blanks it");
        let l = list(&c, "tun8", 100);
        assert_eq!((l[0].ike_state.as_str(), l[0].ike_peer.as_str(), l[0].child_sas.len(), l[0].overhead_bytes), ("ESTABLISHED", "198.51.100.40:500", 1, 65));
        // A hub's tunnel: no destination, any peer that authenticates; it waits.
        c.edit(&p(&["interface tun9"]), &p(&["tunnel mode ipsec", "tunnel source 203.0.113.11", "tunnel ipsec certificate hub", "tunnel ipsec ca lab-ca", "ipv4 address 172.16.9.1/30"])).ok().unwrap();
        assert!(refusals(&c).is_empty(), "{:?}", refusals(&c));
        let l = list(&c, "tun9", 100);
        assert_eq!((l[0].ike_state.as_str(), l[0].ike_established_seconds), ("", -1));
        // GRE over IPsec.
        c.edit(&p(&["interface tun10"]), &p(&["tunnel mode gre", "tunnel source 203.0.113.10", "tunnel destination 198.51.100.40", "tunnel protection ipsec", &format!("tunnel ipsec preshared-key {psk}"), "tunnel ipsec remote-id gre-peer"])).ok().unwrap();
        assert!(read(&c).iter().any(|t| t.name == "tun10" && t.encrypted && t.protection == "ipsec"));
        for bad in ["tunnel ipsec preshared-key short", "tunnel ipsec preshared-key 0x0123456789abcdef01", "tunnel ipsec preshared-key generate", "tunnel ipsec dpd 3601", "tunnel ipsec ike-proposal aes256-rot13", "tunnel ipsec local-id a b"] {
            assert!(c.edit(&p(&["interface tun8"]), &p(&[bad])).is_err(), "{bad}");
        }
    }

    #[test]
    fn the_commit_check_refuses_an_ipsec_tunnel_as_the_box_does() {
        let mut c = Config::seed("x");
        let psk = "a-long-enough-key-for-ike-2026";
        let base = |dst: &str| vec!["tunnel mode ipsec".to_string(), "tunnel source 203.0.113.10".into(), format!("tunnel destination {dst}")];
        let mut t = |name: &str, dst: &str, more: &[&str]| {
            let mut l = base(dst);
            l.extend(more.iter().map(|s| s.to_string()));
            c.edit(&p(&[&format!("interface {name}")]), &l).ok().unwrap();
        };
        t("tun11", "198.51.100.1", &[]);
        t("tun12", "198.51.100.2", &[&format!("tunnel ipsec preshared-key {psk}"), "tunnel ipsec certificate hub", "tunnel ipsec ca lab-ca"]);
        t("tun13", "198.51.100.3", &["tunnel ipsec certificate hub"]);
        t("tun14", "198.51.100.4", &["tunnel ipsec certificate branch", "tunnel ipsec ca lab-ca"]);
        t("tun15", "198.51.100.5", &[&format!("tunnel ipsec preshared-key {psk}"), "tunnel ipsec ike-proposal 3des-sha1-modp1024"]);
        t("tun16", "198.51.100.6", &[&format!("tunnel ipsec preshared-key {psk}"), "tunnel ipsec ike-proposal aes256gcm16-prfsha384"]);
        t("tun17", "198.51.100.7", &[&format!("tunnel ipsec preshared-key {psk}"), "tunnel ipsec ike-version 1"]);
        t("tun18", "198.51.100.18", &[&format!("tunnel ipsec preshared-key {psk}"), "tunnel underlay vrf 5"]);
        t("tun19", "198.51.100.8", &[&format!("tunnel ipsec preshared-key {psk}")]);
        t("tun20", "198.51.100.8", &[&format!("tunnel ipsec preshared-key {psk}")]);
        let said: Vec<String> = refusals(&c).into_iter().map(|r| r.2).collect();
        for m in [
            "error: interface tun11: no tunnel ipsec preshared-key or certificate",
            "error: interface tun12: both a preshared key and a certificate",
            "error: interface tun13: a certificate and no tunnel ipsec ca",
            "error: interface tun14: a certificate this box does not hold: branch; import it with 'ipsec pki import certificate branch'",
            "error: interface tun15: 3des is refused in an ike-proposal",
            "error: interface tun16: an ike-proposal has no DH group",
            "error: interface tun17: IKEv1 is refused",
            "error: interface tun18: tunnel underlay vrf on an IPsec tunnel",
            "error: interface tun20: an IPsec tunnel already made: tun19 has the same source, destination and remote-id",
        ] {
            assert!(said.iter().any(|s| s == m), "{m} in {said:?}");
        }
        assert!(!said.iter().any(|s| s.starts_with("error: interface tun19:")), "{said:?}");
    }

    #[test]
    fn the_store_holds_certificates_and_never_a_key() {
        assert!(pki_list().iter().any(|p| p.name == "hub" && p.key_held));
        assert!(pki_import("ca", "x", "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n").unwrap_err().contains("no key"));
        assert!(pki_import("certificate", "x", "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n").unwrap_err().contains("PRIVATE KEY"));
        assert!(pki_import("certificate", "x", "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n-----BEGIN ENCRYPTED PRIVATE KEY-----\nAAAA\n-----END ENCRYPTED PRIVATE KEY-----\n").unwrap_err().contains("encrypted"));
        assert!(pki_import("ca", "x", "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n").unwrap_err().contains("not an X.509"));
        let mut c = Config::seed("x");
        c.edit(&p(&["interface tun21"]), &p(&["tunnel mode ipsec", "tunnel source 203.0.113.10", "tunnel ipsec certificate hub", "tunnel ipsec ca lab-ca"])).ok().unwrap();
        assert_eq!(pki_delete(&c, "hub").unwrap_err(), (false, "hub is in use: tun21 names it".to_string()));
        assert!(pki_delete(&c, "nothing").unwrap_err().0);
    }
}
