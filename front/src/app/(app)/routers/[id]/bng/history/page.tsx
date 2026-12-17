"use client"

import { useParams } from "next/navigation"
import { useState } from "react"
import useSWR from "swr"
import { Loader2Icon, SearchIcon } from "lucide-react"

import { BngError } from "@/components/bng/bng-error"
import { ChoiceField, TextField } from "@/components/cgnat/fields"
import { Section } from "@/components/routing/section"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useRouterRole } from "@/hooks/use-routers"
import { api, errorMessage, fetcher } from "@/lib/api"
import { historyErrors, historyQuery, NO_FILTERS, VERDICT_TEXT, type HistoryFilters } from "@/lib/bng"
import { formatDateTime, formatNumber } from "@/lib/format"
import { roleAtLeast, routerApi, type PppoeHistory, type PppoeHistoryVerification } from "@/lib/types"
import { useT } from "@/components/i18n-provider"

/**
 * `show pppoe history` (Prisma 0.155.7, #98): who held which inside address, from when to when,
 * from the box's own session trail. It answers for a subscriber, so it is an operator's and recorded.
 */
export default function BngHistoryPage() {
  const { t } = useT()
  const { id } = useParams<{ id: string }>()
  const operator = roleAtLeast(useRouterRole(id), "operator")
  return (
    <>
      {operator ? (
        <HistorySearch routerId={id} />
      ) : (
        <Section title={t("Session trail")} loading={false}>
          <p className="text-muted-foreground px-6 pb-4 text-sm">Looking up who held an address is an operator&apos;s.</p>
        </Section>
      )}
      <Verification routerId={id} />
    </>
  )
}

function HistorySearch({ routerId }: { routerId: string }) {
  const { t } = useT()
  const [f, setF] = useState<HistoryFilters>(NO_FILTERS)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<PppoeHistory | null>(null)
  const errors = historyErrors(f)
  const set = (k: keyof HistoryFilters) => (v: string) => setF((x) => ({ ...x, [k]: v }))

  async function search() {
    setBusy(true)
    setError(null)
    try {
      setResult(await api.get<PppoeHistory>(routerApi(routerId, `/pppoe/history${historyQuery(f)}`)))
    } catch (err) {
      setError(errorMessage(err))
      setResult(null)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Section title={t("Session trail")} description={t("Who held which inside address, and when, as the router recorded it.")} loading={false}>
      <form
        className="grid gap-3 px-6 pb-4 sm:grid-cols-2 lg:grid-cols-3"
        data-history-form
        onSubmit={(e) => {
          e.preventDefault()
          void search()
        }}
      >
        <TextField label={t("User")} value={f.user} onChange={set("user")} />
        <TextField label={t("Address")} value={f.address} onChange={set("address")} error={errors.address} placeholder={t("100.64.0.10 or an IPv6 address")} />
        <TextField label={t("Session id")} value={f.session_id} onChange={set("session_id")} error={errors.session_id} />
        <ChoiceField
          label={t("When")}
          value={f.when}
          onChange={(v) => setF((x) => ({ ...x, when: (v || "since") as HistoryFilters["when"] }))}
          options={[
            ["since", "Held at any time since"],
            ["at", "Held at the instant"],
          ]}
        />
        <TextField label={t("Time")} value={f.time} onChange={set("time")} error={errors.time} placeholder="30m, 2d or 2026-12-01T10:00Z" />
        <TextField label={t("Last")} value={f.last} onChange={set("last")} error={errors.last} hint={t("the newest n, 1 to 2000")} numeric />
        <div className="sm:col-span-2 lg:col-span-3">
          <Button type="submit" disabled={busy || Object.keys(errors).length > 0}>
            {busy ? <Loader2Icon className="animate-spin" /> : <SearchIcon />} Search
          </Button>
        </div>
      </form>
      {error && (
        <p className="text-destructive px-6 pb-4 text-sm" role="alert">
          {error}
        </p>
      )}
      {result &&
        (result.sessions.length === 0 ? (
          <p className="text-muted-foreground px-6 pb-4 text-sm">{t("No session matches.")}</p>
        ) : (
          <>
            <Table data-history>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-6">{t("User")}</TableHead>
                  <TableHead>{t("Address")}</TableHead>
                  <TableHead>{t("From")}</TableHead>
                  <TableHead>{t("To")}</TableHead>
                  <TableHead>IPv6</TableHead>
                  <TableHead className="pr-6">{t("Session")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {result.sessions.map((h) => (
                  <TableRow key={h.session_id} data-held={h.held ? "yes" : "no"}>
                    <TableCell className="pl-6 font-medium">{h.user}</TableCell>
                    <TableCell className="font-mono text-sm">{h.address}</TableCell>
                    <TableCell className="text-xs tabular-nums">{h.start ? formatDateTime(h.start) : "—"}</TableCell>
                    <TableCell className="text-xs tabular-nums">
                      {h.held ? (
                        <Badge variant="secondary">held</Badge>
                      ) : (
                        <>
                          {h.stop ? formatDateTime(h.stop) : "—"}
                          {h.cause && <span className="text-muted-foreground"> ({h.cause})</span>}
                        </>
                      )}
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {h.ipv6_prefix}
                      {h.ipv6_delegated_prefix && (
                        <div className="text-muted-foreground">
                          PD {h.ipv6_delegated_prefix}
                          {h.delegated && ` from ${formatDateTime(h.delegated)}`}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="pr-6 font-mono text-xs">
                      {h.session_id}
                      <div className="text-muted-foreground">
                        {h.mac} on {h.interface}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {result.more > 0 && (
              <p className="text-muted-foreground px-6 py-3 text-sm">{formatNumber(result.more)} older sessions match and were not shown: narrow the filters.</p>
            )}
          </>
        ))}
    </Section>
  )
}

/** `show pppoe history verify`: the trail's hash chain, and its head to compare with a copy kept off the box. */
function Verification({ routerId }: { routerId: string }) {
  const { t } = useT()
  const { data: v, error } = useSWR<PppoeHistoryVerification>(routerApi(routerId, "/pppoe/verify"), fetcher)
  if (error) return <BngError error={error} />
  return (
    <Section title={t("Trail integrity")} loading={!v}>
      {v && (
        <div className="space-y-2 px-6 pb-4 text-sm" data-trail-verdict={v.verdict}>
          <p>
            <Badge variant={v.verdict === "INTACT" || v.verdict === "NO_TRAIL" ? "secondary" : "destructive"}>{VERDICT_TEXT[v.verdict] ?? v.verdict}</Badge>{" "}
            {formatNumber(v.checked)} entries checked in {v.files} {v.files === 1 ? "file" : "files"}
            {v.first_seq > 1 && `, from #${v.first_seq}`}
            {v.entry > 0 && `; the problem is at #${v.entry}`}
          </p>
          {v.head_seq > 0 && (
            <p className="text-muted-foreground">
              Head #{v.head_seq} <span className="font-mono text-xs break-all">{v.head_sha256}</span>
            </p>
          )}
          {v.problem.map((p) => (
            <p key={p} className="text-destructive">
              {p}
            </p>
          ))}
          {v.uncovered.length > 0 && <p className="text-muted-foreground">Not an entry: {v.uncovered.join(", ")}</p>}
          <p className="text-muted-foreground font-mono text-xs">{v.path}</p>
        </div>
      )}
    </Section>
  )
}
