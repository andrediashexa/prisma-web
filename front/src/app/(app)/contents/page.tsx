"use client"

import { Suspense, useState } from "react"
import { useSearchParams } from "next/navigation"
import useSWR from "swr"
import { toast } from "sonner"
import { AlertTriangleIcon, Loader2Icon, PencilIcon, PlusIcon, RefreshCwIcon, SearchIcon, Trash2Icon } from "lucide-react"

import { sourceName } from "@/components/content-tag"
import { ContentTrafficCard } from "@/components/content-traffic-card"
import { useT } from "@/components/i18n-provider"
import { PageHeader } from "@/components/page-header"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Textarea } from "@/components/ui/textarea"
import { useMe } from "@/hooks/use-me"
import { api, errorMessage, fetcher } from "@/lib/api"
import { refreshState, SOURCES, splitAsns, splitPrefixes, totalPrefixes, type Catalog, type Content, type ContentLookup, type ContentSource } from "@/lib/contents"
import { formatNumber, formatRelative } from "@/lib/format"
import { tx } from "@/lib/i18n"
import { cn } from "@/lib/utils"

const SOURCE_SHORT: Record<ContentSource, string> = {
  manual: tx("Manual"),
  dns: tx("DNS"),
  list: tx("Published list"),
  asn: tx("AS announcements"),
}

type Dialogs = { kind: "edit"; content: Content | null } | { kind: "manual"; content: Content } | { kind: "delete"; content: Content } | null

/** Whose content an address is (#130): the lookup, and the catalog the lookup answers from. */
export default function ContentsPage() {
  return (
    <Suspense>
      <ContentsView />
    </Suspense>
  )
}

function ContentsView() {
  const { t } = useT()
  const { data: me } = useMe()
  const admin = me?.role === "admin"
  const params = useSearchParams()
  const { data, mutate } = useSWR<Catalog>("/contents", fetcher, { refreshInterval: (d) => (d?.refreshing ? 3000 : 60_000) })
  const [dialog, setDialog] = useState<Dialogs>(null)
  const [open, setOpen] = useState<Content | null>(null)

  async function refresh() {
    try {
      await api.post("/contents/refresh")
      toast.success(t("Refreshing the contents from their sources"))
      await mutate()
    } catch (err) {
      toast.error(errorMessage(err))
    }
  }

  async function toggle(c: Content, enabled: boolean) {
    try {
      await api.patch(`/contents/${c.id}`, { enabled })
      await mutate()
    } catch (err) {
      toast.error(errorMessage(err))
    }
  }

  return (
    <>
      <PageHeader title={t("Contents")} description={t("Whose content an address is: Google, Netflix, Meta and others, learned from the ranges they publish and the prefixes their networks announce.")}>
        {admin && (
          <>
            <Button variant="outline" onClick={refresh} disabled={data?.refreshing}>
              {data?.refreshing ? <Loader2Icon className="animate-spin" /> : <RefreshCwIcon />} {data?.refreshing ? t("Refreshing…") : t("Refresh now")}
            </Button>
            <Button onClick={() => setDialog({ kind: "edit", content: null })}>
              <PlusIcon /> {t("Add content")}
            </Button>
          </>
        )}
      </PageHeader>

      {/* The fleet's share of traffic by content (#141). */}
      <ContentTrafficCard />

      <LookupCard initial={params.get("address") ?? ""} />

      <Card className="py-0" data-contents>
        <CardHeader className="pt-6">
          <CardTitle>{t("Catalog")}</CardTitle>
          <CardDescription>
            {data && !data.auto_refresh
              ? t("Refreshing by itself is off (CONTENT_REFRESH): the prefixes change only when an administrator refreshes them.")
              : t("Refreshed daily. When a source cannot be read, the last prefixes it gave are kept.")}
          </CardDescription>
        </CardHeader>
        {!data ? (
          <CardContent className="pb-6">
            <Skeleton className="h-64 w-full" />
          </CardContent>
        ) : (
          <div className="overflow-x-auto pb-2">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-6">{t("Content")}</TableHead>
                  <TableHead>{t("Autonomous systems")}</TableHead>
                  <TableHead className="text-right">{t("Prefixes")}</TableHead>
                  <TableHead>{t("Refreshed")}</TableHead>
                  <TableHead>{t("Enabled")}</TableHead>
                  <TableHead className="pr-6" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.contents.map((c) => {
                  const r = refreshState(c)
                  return (
                    <TableRow key={c.id} data-content={c.key ?? c.name} className={cn(!c.enabled && "opacity-60")}>
                      <TableCell className="pl-6">
                        <button type="button" className="flex items-center gap-2 text-left font-medium hover:underline" onClick={() => setOpen(c)}>
                          <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: c.color }} />
                          {c.name}
                        </button>
                        <div className="mt-1 flex flex-wrap gap-1">
                          {c.shared && (
                            <Badge variant="outline" className="border-dashed text-[10px]" title={t("A CDN serving many sites: its tag does not say which site")}>
                              {t("shared CDN")}
                            </Badge>
                          )}
                          {!c.key && (
                            <Badge variant="secondary" className="text-[10px]">
                              {t("added here")}
                            </Badge>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="max-w-56 font-mono text-xs">{c.asns.length ? c.asns.map((a) => `AS${a}`).join(" ") : "—"}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        <div className="font-medium">{formatNumber(totalPrefixes(c))}</div>
                        <div className="text-muted-foreground text-xs whitespace-nowrap">
                          {SOURCES.filter((s) => c.prefixes[s]).map((s) => `${t(SOURCE_SHORT[s])} ${formatNumber(c.prefixes[s] ?? 0)}`).join(" · ")}
                        </div>
                      </TableCell>
                      <TableCell className="text-sm whitespace-nowrap">
                        {r.at ? formatRelative(r.at) : <span className="text-muted-foreground">{t("never")}</span>}
                        {r.failed.length > 0 && (
                          <div className="text-destructive flex items-center gap-1 text-xs" title={r.failed.map((f) => f.error).join("\n")} data-refresh-failed>
                            <AlertTriangleIcon className="size-3" /> {t("{n} source(s) failed", { n: r.failed.length })}
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        <Switch checked={c.enabled} disabled={!admin} onCheckedChange={(v) => toggle(c, v)} aria-label={t("{name} enabled", { name: c.name })} />
                      </TableCell>
                      <TableCell className="pr-6 text-right whitespace-nowrap">
                        {admin && (
                          <>
                            <Button variant="ghost" size="sm" onClick={() => setDialog({ kind: "edit", content: c })} aria-label={t("Edit {name}", { name: c.name })}>
                              <PencilIcon />
                            </Button>
                            <Button variant="ghost" size="sm" onClick={() => setDialog({ kind: "manual", content: c })}>
                              {t("Own prefixes")}
                            </Button>
                            {!c.key && (
                              <Button variant="ghost" size="sm" onClick={() => setDialog({ kind: "delete", content: c })} aria-label={t("Delete {name}", { name: c.name })}>
                                <Trash2Icon />
                              </Button>
                            )}
                          </>
                        )}
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </Card>

      <ContentSheet content={open} lists={data?.lists ?? {}} onClose={() => setOpen(null)} />
      {dialog?.kind === "edit" && <EditDialog content={dialog.content} onClose={() => setDialog(null)} onDone={() => mutate()} />}
      {dialog?.kind === "manual" && <ManualDialog content={dialog.content} onClose={() => setDialog(null)} onDone={() => mutate()} />}
      {dialog?.kind === "delete" && <DeleteDialog content={dialog.content} onClose={() => setDialog(null)} onDone={() => mutate()} />}
    </>
  )
}

function LookupCard({ initial }: { initial: string }) {
  const { t } = useT()
  const [draft, setDraft] = useState(initial)
  const [address, setAddress] = useState(initial)
  const { data, error, isLoading } = useSWR<ContentLookup>(address ? `/contents/lookup?address=${encodeURIComponent(address)}` : null, fetcher)
  const best = data?.content
  return (
    <Card data-content-lookup>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <SearchIcon className="size-4" /> {t("Whose is this address?")}
        </CardTitle>
        <CardDescription>{t("An IPv4 or IPv6 address, or a prefix.")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <form
          className="flex max-w-xl gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            setAddress(draft.trim())
          }}
        >
          <Input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="203.0.113.10" className="font-mono" aria-label={t("Address to look up")} />
          <Button type="submit" disabled={!draft.trim()}>
            {isLoading ? <Loader2Icon className="animate-spin" /> : <SearchIcon />} {t("Look up")}
          </Button>
        </form>
        {error && (
          <p className="text-destructive text-sm" role="alert">
            {errorMessage(error)}
          </p>
        )}
        {data && (
          <div className="space-y-3" data-lookup-result={best?.key ?? best?.name ?? "none"}>
            {best ? (
              <div className="flex flex-wrap items-center gap-3">
                <span className="size-4 rounded-full" style={{ backgroundColor: best.color }} />
                <span className="text-2xl font-semibold">{best.name}</span>
                {best.shared && (
                  <Badge variant="outline" className="border-dashed">
                    {t("shared CDN")}
                  </Badge>
                )}
                <span className="text-muted-foreground text-sm">
                  {t("{prefix}, from {source}", { prefix: best.prefix, source: sourceName(best.source, t) })}
                </span>
              </div>
            ) : (
              <p className="text-muted-foreground">{t("{address} is in no content of the catalog.", { address: data.address })}</p>
            )}
            {best?.shared && <p className="text-muted-foreground text-sm">{t("This network serves many sites from the same addresses: it says who delivers the content, not which site it is.")}</p>}
            {data.matches.length > 1 && (
              <details>
                <summary className="text-muted-foreground cursor-pointer text-xs">{t("Every prefix that holds it ({n})", { n: data.matches.length })}</summary>
                <ul className="mt-2 space-y-1 text-sm">
                  {data.matches.map((m, i) => (
                    <li key={`${m.content_id}-${m.prefix}-${m.source}`} className={cn("flex flex-wrap items-center gap-2", i === 0 && "font-medium")}>
                      <span className="size-2 rounded-full" style={{ backgroundColor: m.color }} />
                      {m.name}
                      <span className="font-mono text-xs">{m.prefix}</span>
                      <span className="text-muted-foreground text-xs">{t(SOURCE_SHORT[m.source])}</span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  )
}

function ContentSheet({ content, lists, onClose }: { content: Content | null; lists: Record<string, string[]>; onClose: () => void }) {
  const { t } = useT()
  const [source, setSource] = useState<ContentSource | "all">("all")
  const { data } = useSWR<{ total: number; prefixes: { prefix: string; source: ContentSource; seen_at: string }[] }>(
    content ? `/contents/${content.id}/prefixes?limit=1000${source === "all" ? "" : `&source=${source}`}` : null,
    fetcher,
  )
  return (
    <Sheet open={!!content} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-xl">
        {content && (
          <>
            <SheetHeader>
              <SheetTitle className="flex items-center gap-2">
                <span className="size-3 rounded-full" style={{ backgroundColor: content.color }} />
                {content.name}
              </SheetTitle>
              <SheetDescription>{content.shared ? t("A CDN serving many sites: its tag does not say which site") : t("Its prefixes and where each came from.")}</SheetDescription>
            </SheetHeader>
            <div className="space-y-5 px-4 pb-6 text-sm" data-content-sheet={content.key ?? content.name}>
              <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5">
                <dt className="text-muted-foreground">{t("Autonomous systems")}</dt>
                <dd className="font-mono text-xs">{content.asns.length ? content.asns.map((a) => `AS${a}`).join(" ") : "—"}</dd>
                <dt className="text-muted-foreground">{t("Published list")}</dt>
                <dd className="text-xs break-all">{content.key && lists[content.key] ? lists[content.key].join(" ") : "—"}</dd>
                <dt className="text-muted-foreground">{t("Domains")}</dt>
                <dd className="font-mono text-xs">{content.domains.length ? content.domains.join(" ") : "—"}</dd>
              </dl>
              {content.refresh.length > 0 && (
                <div className="space-y-1">
                  <div className="text-muted-foreground text-xs font-medium tracking-wide uppercase">{t("Last refresh")}</div>
                  {content.refresh.map((r) => (
                    <div key={r.source} className="flex flex-wrap items-baseline justify-between gap-2">
                      <span>{t(SOURCE_SHORT[r.source])}</span>
                      <span className={cn("text-xs", !r.ok && "text-destructive")}>
                        {r.ok ? t("{n} prefixes, {when}", { n: formatNumber(r.prefixes), when: formatRelative(r.at) }) : t("failed {when}: {error}", { when: formatRelative(r.at), error: r.error ?? "" })}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              <div className="space-y-2">
                <div className="flex flex-wrap gap-1" role="radiogroup" aria-label={t("Source")}>
                  {(["all", ...SOURCES] as const).map((s) => (
                    <Button key={s} size="sm" variant={source === s ? "secondary" : "ghost"} role="radio" aria-checked={source === s} onClick={() => setSource(s)}>
                      {s === "all" ? t("All") : t(SOURCE_SHORT[s])}
                    </Button>
                  ))}
                </div>
                {!data ? (
                  <Skeleton className="h-40 w-full" />
                ) : data.total === 0 ? (
                  <p className="text-muted-foreground">{t("No prefix.")}</p>
                ) : (
                  <>
                    <p className="text-muted-foreground text-xs">
                      {data.total > data.prefixes.length ? t("The first {n} of {total}", { n: formatNumber(data.prefixes.length), total: formatNumber(data.total) }) : t("{n} prefixes", { n: formatNumber(data.total) })}
                    </p>
                    <ul className="grid grid-cols-1 gap-x-4 font-mono text-xs sm:grid-cols-2" data-content-prefixes>
                      {data.prefixes.map((p) => (
                        <li key={`${p.prefix}-${p.source}`} className="flex justify-between gap-2" title={t(SOURCE_SHORT[p.source])}>
                          <span>{p.prefix}</span>
                          {source === "all" && <span className="text-muted-foreground font-sans">{t(SOURCE_SHORT[p.source])}</span>}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </div>
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  )
}

function EditDialog({ content, onClose, onDone }: { content: Content | null; onClose: () => void; onDone: () => void }) {
  const { t } = useT()
  const [name, setName] = useState(content?.name ?? "")
  const [color, setColor] = useState(content?.color ?? "#8b5cf6")
  const [asns, setAsns] = useState(content?.asns.join(" ") ?? "")
  const [domains, setDomains] = useState(content?.domains.join("\n") ?? "")
  const [shared, setShared] = useState(content?.shared ?? false)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const list = splitAsns(asns)
    if (list === null) {
      setError(t("Autonomous systems are numbers, as 15169 or AS15169."))
      return
    }
    const body = { name, color, asns: list, domains: domains.split(/[\s,;]+/).filter(Boolean), shared }
    setPending(true)
    setError(null)
    try {
      if (content) await api.patch(`/contents/${content.id}`, body)
      else await api.post("/contents", body)
      toast.success(content ? t("{name} saved", { name }) : t("{name} added", { name }))
      onDone()
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <form onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{content ? t("Edit {name}", { name: content.name }) : t("Add content")}</DialogTitle>
            <DialogDescription>{t("Its autonomous systems' announcements are learned at the next refresh.")}</DialogDescription>
          </DialogHeader>
          <FieldGroup className="py-4">
            <div className="grid grid-cols-[1fr_auto] gap-3">
              <Field>
                <FieldLabel htmlFor="content-name">{t("Name")}</FieldLabel>
                <Input id="content-name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} />
              </Field>
              <Field>
                <FieldLabel htmlFor="content-color">{t("Colour")}</FieldLabel>
                <Input id="content-color" type="color" value={color} onChange={(e) => setColor(e.target.value)} className="w-16 p-1" />
              </Field>
            </div>
            <Field>
              <FieldLabel htmlFor="content-asns">{t("Autonomous systems")}</FieldLabel>
              <Input id="content-asns" value={asns} onChange={(e) => setAsns(e.target.value)} placeholder="15169 36040" className="font-mono" />
              <FieldDescription>{t("Every prefix they announce is the content's.")}</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="content-domains">{t("Domains")}</FieldLabel>
              <Textarea id="content-domains" value={domains} onChange={(e) => setDomains(e.target.value)} rows={3} placeholder="example.net" className="font-mono text-xs" />
              <FieldDescription>{t("Kept for learning from the ISP's DNS, which comes next.")}</FieldDescription>
            </Field>
            <Field orientation="horizontal">
              <Switch id="content-shared" checked={shared} onCheckedChange={setShared} />
              <FieldLabel htmlFor="content-shared">{t("A CDN serving many sites")}</FieldLabel>
            </Field>
            {error && <FieldError>{error}</FieldError>}
          </FieldGroup>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {t("Cancel")}
              </Button>
            </DialogClose>
            <Button type="submit" disabled={pending || !name.trim()}>
              {pending && <Loader2Icon className="animate-spin" />} {t("Save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function ManualDialog({ content, onClose, onDone }: { content: Content; onClose: () => void; onDone: () => void }) {
  const { t } = useT()
  const { data } = useSWR<{ prefixes: { prefix: string }[] }>(`/contents/${content.id}/prefixes?source=manual&limit=5000`, fetcher)
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const value = text ?? (data ? data.prefixes.map((p) => p.prefix).join("\n") : "")

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setPending(true)
    setError(null)
    try {
      await api.put(`/contents/${content.id}/manual`, { prefixes: splitPrefixes(value) })
      toast.success(t("{name}'s own prefixes saved", { name: content.name }))
      onDone()
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <form onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{t("{name}: own prefixes", { name: content.name })}</DialogTitle>
            <DialogDescription>{t("What no source says: a cache inside your network, a private interconnection. They win over every other source.")}</DialogDescription>
          </DialogHeader>
          <FieldGroup className="py-4">
            <Field>
              <FieldLabel htmlFor="content-manual">{t("Prefixes, one per line")}</FieldLabel>
              <Textarea id="content-manual" value={value} onChange={(e) => setText(e.target.value)} rows={8} placeholder={"192.0.2.0/24\n2001:db8:100::/48"} className="font-mono text-xs" disabled={!data} />
            </Field>
            {error && <FieldError>{error}</FieldError>}
          </FieldGroup>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {t("Cancel")}
              </Button>
            </DialogClose>
            <Button type="submit" disabled={pending || !data}>
              {pending && <Loader2Icon className="animate-spin" />} {t("Save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function DeleteDialog({ content, onClose, onDone }: { content: Content; onClose: () => void; onDone: () => void }) {
  const { t } = useT()
  const [pending, setPending] = useState(false)
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Delete {name}?", { name: content.name })}</DialogTitle>
          <DialogDescription>{t("Its prefixes go with it; addresses it held are no longer tagged.")}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">{t("Cancel")}</Button>
          </DialogClose>
          <Button
            variant="destructive"
            disabled={pending}
            onClick={async () => {
              setPending(true)
              try {
                await api.delete(`/contents/${content.id}`)
                toast.success(t("{name} deleted", { name: content.name }))
                onDone()
                onClose()
              } catch (err) {
                toast.error(errorMessage(err))
              } finally {
                setPending(false)
              }
            }}
          >
            <Trash2Icon /> {t("Delete")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

