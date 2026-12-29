/**
 * What `show hardware` says of the cards (Prisma 0.163.0, #177). Relative imports only, so the
 * unit tests load it.
 */

export interface HardwareNic {
  name: string
  driver: string
  dpdk_driver: boolean
}

/** The box's warnings: the lines of the screen that start with "WARNING:", without it. */
export function hardwareWarnings(text: string | undefined): string[] {
  return (text ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("WARNING:"))
    .map((l) => l.slice("WARNING:".length).trim())
    .filter(Boolean)
}

/**
 * A card the dataplane forwards through Linux's driver, without DPDK's switching capacity: held by
 * the dataplane and still Linux's, on a driver DPDK cannot use. Before 0.163.0 a card the dataplane
 * held was never among Linux's.
 */
export function withoutDpdk(nic: HardwareNic, holds: string[] | undefined): boolean {
  return (holds ?? []).includes(nic.name) && !nic.dpdk_driver && nic.driver !== ""
}
