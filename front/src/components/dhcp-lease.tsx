import { Badge } from "@/components/ui/badge"
import { leaseFacts, leaseState, sessionFacts, sessionState } from "@/lib/wan"
import type { DhcpLease, PppoeClient } from "@/lib/types"

/** An interface's DHCP lease (Prisma 0.156.14, #104), under its addresses on the Interfaces page. */
export function DhcpLeaseInfo({ name, lease }: { name: string; lease: DhcpLease }) {
  const bound = lease.state === "bound" && !!lease.address
  return (
    <div className="mt-1 space-y-0.5 text-xs" data-dhcp={name} data-dhcp-state={lease.state} data-preferred={lease.preferred || undefined}>
      <div className="flex items-center gap-1.5">
        <Badge variant={bound ? "secondary" : "outline"} className="px-1 text-[10px]">
          DHCP
        </Badge>
        <span className={bound ? undefined : "text-amber-600 dark:text-amber-400"}>{leaseState(lease)}</span>
      </div>
      <div className="text-muted-foreground max-w-72 whitespace-normal">{leaseFacts(lease).join(" · ")}</div>
    </div>
  )
}

/** A WAN's PPPoE session (Prisma 0.157.5, #109), under its addresses: never a credential. */
export function PppoeSessionInfo({ name, session }: { name: string; session: PppoeClient }) {
  const up = session.state === "up"
  return (
    <div className="mt-1 space-y-0.5 text-xs" data-pppoe-client={name} data-pppoe-state={session.state} data-preferred={session.preferred || undefined}>
      <div className="flex items-center gap-1.5">
        <Badge variant={up ? "secondary" : "outline"} className="px-1 text-[10px]">
          PPPoE
        </Badge>
        <span className={up ? undefined : "text-amber-600 dark:text-amber-400"}>{sessionState(session)}</span>
      </div>
      <div className="text-muted-foreground max-w-72 whitespace-normal">{sessionFacts(session).join(" · ")}</div>
    </div>
  )
}
