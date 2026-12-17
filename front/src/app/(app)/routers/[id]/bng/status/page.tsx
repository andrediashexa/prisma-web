"use client"

import { useParams } from "next/navigation"
import useSWR from "swr"

import { BngError } from "@/components/bng/bng-error"
import { Section } from "@/components/routing/section"
import { Badge } from "@/components/ui/badge"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { fetcher } from "@/lib/api"
import { formatPlan } from "@/lib/bng"
import { formatNumber } from "@/lib/format"
import { routerApi, type PppoeSummary } from "@/lib/types"
import { useT } from "@/components/i18n-provider"

/** `show pppoe summary` (Prisma 0.155.7, #98): the control plane, its RADIUS servers and what it runs on. */
export default function BngStatusPage() {
  const { t } = useT()
  const { id } = useParams<{ id: string }>()
  const { data: s, error } = useSWR<PppoeSummary>(routerApi(id, "/pppoe/summary"), fetcher, { refreshInterval: 15_000 })
  if (error) return <BngError error={error} />
  const running = s?.control_plane === "running"
  return (
    <>
      <Section title="PPPoE" loading={!s} empty={!!s && !s.configured}>
        {s?.configured && (
          <dl className="grid gap-x-6 gap-y-3 px-6 pb-4 text-sm sm:grid-cols-2 lg:grid-cols-3" data-pppoe-summary>
            <Item label={t("Control plane")}>
              <Badge variant={running ? "secondary" : "destructive"} data-control-plane={s.control_plane}>
                {s.control_plane}
              </Badge>
            </Item>
            <Item label={t("Sessions")}>
              {formatNumber(s.sessions_active)} active, {formatNumber(s.sessions_starting)} starting, {formatNumber(s.sessions_finishing)} finishing
              <span className="text-muted-foreground"> of {s.session_limit ? formatNumber(s.session_limit) : "no limit"}</span>
            </Item>
            <Item label={t("Access interfaces")}>
              <span className="font-mono">{s.access_interfaces.join(", ") || "—"}</span>
            </Item>
            <Item label={t("Gateway")}>
              <span className="font-mono">{s.gateway || "—"}</span>
            </Item>
            <Item label={t("Address pools")}>
              <span className="font-mono">{s.address_pools.join(", ") || "from RADIUS only"}</span>
            </Item>
            <Item label="IPv6">
              {!s.ipv6 ? (
                "off"
              ) : s.ipv6_prefix_pools.length || s.ipv6_delegated_pools.length ? (
                <span className="font-mono text-xs">
                  {s.ipv6_prefix_pools.map((p) => `WAN ${p}`).join(", ")}
                  {s.ipv6_delegated_pools.map((p) => ` · PD ${p.prefix} as /${p.length}`).join("")}
                </span>
              ) : (
                "from RADIUS only"
              )}
            </Item>
            <Item label={t("Default plan")}>{formatPlan(s.rate_limit_default_down_kbit, s.rate_limit_default_up_kbit)}</Item>
            <Item label={t("Enforced by")}>
              download {s.rate_limit_download || "—"}, upload {s.rate_limit_upload || "—"}
            </Item>
            <Item label={t("Refused before the control plane")}>
              {s.refusals_known ? (
                <>
                  {formatNumber(s.refused_not_access)} not on an access interface, {formatNumber(s.refused_mac_held)} MAC held on another port
                </>
              ) : (
                <span className="text-muted-foreground">{t("not reported")}</span>
              )}
            </Item>
            <Item label={t("Session trail")}>
              {s.trail_known ? (
                <span className={s.trail_failed ? "text-destructive" : undefined}>
                  {formatNumber(s.trail_written)} written, {formatNumber(s.trail_failed)} failed, last #{s.trail_seq}
                </span>
              ) : (
                <span className="text-muted-foreground">{t("not read")}</span>
              )}
            </Item>
          </dl>
        )}
      </Section>
      {s?.configured && (
        <Section
          title={t("Authentication")}
          description={
            s.radius
              ? `RADIUS, ${s.radius_mode || "failover"}${s.accounting ? "" : "; no server takes accounting, so accounting is off"}`
              : `${formatNumber(s.local_users)} local users (no RADIUS server)`
          }
          loading={false}
        >
          {s.radius && (
            <>
              <Table data-radius-servers>
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-6">{t("Server")}</TableHead>
                    <TableHead>{t("Role")}</TableHead>
                    <TableHead>{t("Priority")}</TableHead>
                    <TableHead className="pr-6">{t("State")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {s.radius_servers.map((r) => (
                    <TableRow key={r.address} data-radius={r.address}>
                      <TableCell className="pl-6 font-mono text-sm">{r.address}</TableCell>
                      <TableCell>{r.role}</TableCell>
                      <TableCell className="tabular-nums">{r.priority}</TableCell>
                      <TableCell className="pr-6">
                        {r.state ? <Badge variant={r.state === "active" ? "secondary" : "destructive"}>{r.state}</Badge> : <span className="text-muted-foreground">unknown</span>}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <p className="text-muted-foreground px-6 py-3 text-sm">
                Disconnect and CoA:{" "}
                {s.dynamic_authorization_listen ? (
                  <>
                    <span className="font-mono">
                      {s.dynamic_authorization_listen}:{s.dynamic_authorization_port}
                    </span>
                    , {formatNumber(s.dynamic_authorization_clients)} clients
                  </>
                ) : (
                  "not listening"
                )}
              </p>
            </>
          )}
        </Section>
      )}
    </>
  )
}

function Item({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd>{children}</dd>
    </div>
  )
}
