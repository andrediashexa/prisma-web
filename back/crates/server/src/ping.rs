//! A router's latency is its ping (#120): an ICMP echo from prisma-web to the host of the
//! router's API address, as `ping` measures it. An unprivileged ICMP datagram socket, which
//! Docker allows by default (`net.ipv4.ping_group_range` covers every group), so the back end
//! keeps running as nonroot with no capability added. The kernel picks the identifier and hands
//! the socket only its own replies.

use std::net::{IpAddr, SocketAddr, UdpSocket};
use std::time::{Duration, Instant};

use socket2::{Domain, Protocol, Socket, Type};

/// How long a ping waits for its reply.
pub const TIMEOUT: Duration = Duration::from_secs(1);

const ECHO_REQUEST_V4: u8 = 8;
const ECHO_REPLY_V4: u8 = 0;
const ECHO_REQUEST_V6: u8 = 128;
const ECHO_REPLY_V6: u8 = 129;

/// The host of an API URL: `https://[2001:db8::1]:50051/` is `2001:db8::1`.
pub fn host_of(api_url: &str) -> Option<String> {
    let rest = api_url.split_once("://").map_or(api_url, |(_, r)| r);
    let authority = rest.split(['/', '?', '#']).next()?;
    let authority = authority.rsplit_once('@').map_or(authority, |(_, a)| a);
    let host = if let Some(v6) = authority.strip_prefix('[') {
        v6.split(']').next()?
    } else {
        authority.split(':').next()?
    };
    (!host.is_empty()).then(|| host.to_string())
}

/// RFC 1071's checksum.
fn checksum(data: &[u8]) -> u16 {
    let mut sum: u32 = data.chunks(2).map(|c| u32::from(u16::from_be_bytes([c[0], *c.get(1).unwrap_or(&0)]))).sum();
    while sum >> 16 != 0 {
        sum = (sum & 0xffff) + (sum >> 16);
    }
    !(sum as u16)
}

/// An echo request: type, code, checksum, identifier (the kernel's), sequence, 16 bytes of payload.
pub fn request(v6: bool, seq: u16) -> Vec<u8> {
    let mut p = vec![if v6 { ECHO_REQUEST_V6 } else { ECHO_REQUEST_V4 }, 0, 0, 0, 0, 0];
    p.extend_from_slice(&seq.to_be_bytes());
    p.extend_from_slice(b"prisma-web ping!");
    // ICMPv6's checksum covers a pseudo-header only the kernel knows: it fills it in.
    if !v6 {
        let c = checksum(&p);
        p[2..4].copy_from_slice(&c.to_be_bytes());
    }
    p
}

/// Whether `reply` answers the request with sequence `seq`.
pub fn answers(v6: bool, reply: &[u8], seq: u16) -> bool {
    reply.len() >= 8 && reply[0] == if v6 { ECHO_REPLY_V6 } else { ECHO_REPLY_V4 } && reply[1] == 0 && u16::from_be_bytes([reply[6], reply[7]]) == seq
}

/// One echo to `addr`: its round trip, or None when nothing answered within `timeout`.
pub fn echo(addr: IpAddr, seq: u16, timeout: Duration) -> std::io::Result<Option<Duration>> {
    let v6 = addr.is_ipv6();
    let (domain, proto) = if v6 { (Domain::IPV6, Protocol::ICMPV6) } else { (Domain::IPV4, Protocol::ICMPV4) };
    let sock: UdpSocket = Socket::new(domain, Type::DGRAM, Some(proto))?.into();
    sock.connect(SocketAddr::new(addr, 0))?;
    let started = Instant::now();
    sock.send(&request(v6, seq))?;
    let mut buf = [0u8; 1500];
    loop {
        let left = timeout.saturating_sub(started.elapsed());
        if left.is_zero() {
            return Ok(None);
        }
        sock.set_read_timeout(Some(left))?;
        match sock.recv(&mut buf) {
            Ok(n) if answers(v6, &buf[..n], seq) => return Ok(Some(started.elapsed())),
            Ok(_) => continue,
            Err(e) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => return Ok(None),
            Err(e) => return Err(e),
        }
    }
}

/// The ping to a router's API host, in milliseconds to the microsecond: None when the host does not
/// resolve, the socket cannot be had, or nothing answered within `TIMEOUT`.
pub async fn ping_ms(api_url: &str, seq: u16) -> Option<f64> {
    let host = host_of(api_url)?;
    let addr = match host.parse::<IpAddr>() {
        Ok(a) => a,
        Err(_) => tokio::net::lookup_host((host.as_str(), 0)).await.ok()?.next()?.ip(),
    };
    let rtt = tokio::task::spawn_blocking(move || echo(addr, seq, TIMEOUT)).await.ok()?;
    match rtt {
        Ok(Some(d)) => Some((d.as_secs_f64() * 1_000_000.0).round() / 1000.0),
        Ok(None) => None,
        Err(e) => {
            tracing::debug!("ping {addr}: {e}");
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_host_of_an_api_url() {
        assert_eq!(host_of("https://192.0.2.10:50051").as_deref(), Some("192.0.2.10"));
        assert_eq!(host_of("https://[2001:db8::1]:50051/").as_deref(), Some("2001:db8::1"));
        assert_eq!(host_of("http://prisma-mock:50051").as_deref(), Some("prisma-mock"));
        assert_eq!(host_of("https://router.example.net").as_deref(), Some("router.example.net"));
        assert_eq!(host_of("https://:50051"), None);
    }

    #[test]
    fn an_echo_request_and_its_reply() {
        let p = request(false, 7);
        assert_eq!((p[0], p[1], u16::from_be_bytes([p[6], p[7]])), (8, 0, 7));
        assert_eq!(checksum(&p), 0, "a packet with its checksum sums to zero");
        assert_eq!(request(true, 7)[0], 128);
        let mut reply = p.clone();
        reply[0] = 0;
        assert!(answers(false, &reply, 7));
        assert!(!answers(false, &reply, 8), "another sequence");
        assert!(!answers(false, &p, 7), "the request itself");
        assert!(!answers(false, &[0, 0, 0], 7), "too short");
        let mut v6 = request(true, 3);
        v6[0] = 129;
        assert!(answers(true, &v6, 3) && !answers(false, &v6, 3));
    }

    #[test]
    fn the_loopback_answers() {
        // Where the sandbox forbids ICMP sockets there is nothing to measure.
        match echo(IpAddr::from([127, 0, 0, 1]), 1, TIMEOUT) {
            Ok(rtt) => assert!(rtt.is_some_and(|d| d < TIMEOUT), "{rtt:?}"),
            Err(e) => eprintln!("no ICMP socket here: {e}"),
        }
    }
}
