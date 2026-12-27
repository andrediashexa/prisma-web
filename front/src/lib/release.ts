/** Whether a Prisma release ("0.152.11", "v0.152.11-mock") is at least `min`; unknown is not. */
export function releaseAtLeast(release: string | undefined, min: [number, number, number]): boolean {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(release?.trim() ?? "")
  if (!m) return false
  const v = [Number(m[1]), Number(m[2]), Number(m[3])]
  for (let i = 0; i < 3; i++) if (v[i] !== min[i]) return v[i] > min[i]
  return true
}

/** `rebalance enable|disable` under `nat > cgnat` (Prisma 0.156.8, #101). */
export const REBALANCE_FROM: [number, number, number] = [0, 156, 8]

/** `tcp-mss` on every interface, and tunnels (Prisma 0.156.10, #101). */
export const TCP_MSS_FROM: [number, number, number] = [0, 156, 10]

/** IPsec tunnels and the certificate store (Prisma 0.156.12, #102). */
export const IPSEC_FROM: [number, number, number] = [0, 156, 12]

/** `bgp listen range` and `bgp listen limit` (Prisma 0.156.13, #104). */
export const LISTEN_FROM: [number, number, number] = [0, 156, 13]

/** A WAN by DHCP and `tunnel source <interface>` (Prisma 0.156.14, #104). */
export const DHCP_FROM: [number, number, number] = [0, 156, 14]

/** A tunnel's path quality: `quality ...` and the prober's figures (Prisma 0.156.16, #105). */
export const QUALITY_FROM: [number, number, number] = [0, 156, 16]

/** Steering by prefix and DSCP: `traffic-steering` and ListSteeringRules (Prisma 0.157.4, #109). */
export const STEERING_FROM: [number, number, number] = [0, 157, 4]

/** A WAN that dials by PPPoE: `ipv4 address pppoe` and `Interface.pppoe` (Prisma 0.157.5, #109). */
export const PPPOE_CLIENT_FROM: [number, number, number] = [0, 157, 5]

/** `show cgnat ha peer <file>` through GetHaStatus (Prisma 0.152.11, #95). */
export const HA_PEER_PATH_FROM: [number, number, number] = [0, 152, 11]

/** A peer copy's path, or why not: empty for the default, else absolute as the box requires. */
export function peerPathError(p: string): string | null {
  const v = p.trim()
  if (!v) return null
  if (!v.startsWith("/")) return "an absolute path on the router (/var/lib/...)"
  if (new TextEncoder().encode(v).length > 4096) return "at most 4096 bytes"
  return null
}

/** A virtual router's family: 4 or 6. A box before 0.153.1 sends 0, and its routers are all IPv4 (#96). */
export function vrFamily(family: number | undefined): 4 | 6 {
  return family === 6 ? 6 : 4
}

/** The key of a virtual router: from 0.153.1 one VRRP id may be two routers, one per family (#96). */
export function vrKey(r: { interface: string; vr_id: number; family?: number }): string {
  return `${r.interface}-${r.vr_id}-${vrFamily(r.family)}`
}

/** `show system load` through GetSystemLoad: the busiest worker and its headroom (Prisma 0.158.11, #116). */
export const SYSTEM_LOAD_FROM: [number, number, number] = [0, 158, 11]

/** `commit at` and `system reboot at`: what the box carries out by itself (Prisma 0.159.0, #117). */
export const SCHEDULE_FROM: [number, number, number] = [0, 159, 0]

/** The capture of one subscriber and traffic by prefix set (Prisma 0.161.0, prismarouting #706 and #701; #140). */
export const CAPTURE_FROM: [number, number, number] = [0, 161, 0]

/**
 * A `system cpu` or `system memory` commit on a router whose dataplane runs no longer hands the
 * management card to DPDK (Prisma 0.161.16, prismarouting #712, #158). Before it, such a commit on
 * a live box could cost the box its management.
 */
export const LIVE_TUNING_SAFE_FROM: [number, number, number] = [0, 161, 16]

/** `mpls` on an interface and `show license` in GetVersion (Prisma 0.161.19, prismarouting #733 and #735; #163). */
export const MPLS_FROM: [number, number, number] = [0, 161, 19]

/** A link the router sent (`show license`'s source and donation), only when it is a web address: never `javascript:`. */
export const webLink = (u?: string) => (u && /^https?:\/\//i.test(u) ? u : undefined)

/** The modes whose commit runs the tuner on the live box. */
export const LIVE_TUNING_MODES = ["system > cpu", "system > memory"]

type TreeInstance = { path: string[]; lines: { text: string }[] }

/** The live-tuning modes whose lines differ between the running and the candidate configuration. */
export function liveTuningTouched(running: TreeInstance[], candidate: TreeInstance[]): string[] {
  const lines = (all: TreeInstance[], mode: string) =>
    all
      .filter((i) => i.path.join(" > ") === mode)
      .flatMap((i) => i.lines.map((l) => l.text))
      .join("\n")
  return LIVE_TUNING_MODES.filter((m) => lines(running, m) !== lines(candidate, m))
}
