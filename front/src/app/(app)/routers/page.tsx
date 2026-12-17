"use client"

import Link from "next/link"
import { useState } from "react"
import useSWR from "swr"
import { toast } from "sonner"
import { CheckCircle2Icon, LockIcon, Loader2Icon, TriangleAlertIcon, MoreHorizontalIcon, PencilIcon, PlugZapIcon, PlusIcon, Trash2Icon } from "lucide-react"

import { PageHeader } from "@/components/page-header"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useMe } from "@/hooks/use-me"
import { useFleetStatus, useRouters } from "@/hooks/use-routers"
import { api, errorMessage, fetcher } from "@/lib/api"
import { formatUptime } from "@/lib/format"
import { formatPing, latencyLabel, latencyTitle } from "@/lib/latency"
import { hasRole, isReadOnly, type RouterView, type TlsProfile, type VersionInfo, type WhoAmI } from "@/lib/types"
import { useT } from "@/components/i18n-provider"

type Dialogs = { kind: "edit"; router: RouterView | null } | { kind: "delete"; router: RouterView } | null

export default function RoutersPage() {
  const { t } = useT()
  const { data: me } = useMe()
  const { data: routers, mutate } = useRouters()
  const { data: fleet, mutate: mutateFleet } = useFleetStatus()
  const [dialog, setDialog] = useState<Dialogs>(null)
  const isAdmin = hasRole(me, "admin")

  const refresh = async () => {
    await Promise.all([mutate(), mutateFleet()])
  }

  return (
    <>
      <PageHeader title={t("Routers")} description={t("Prisma routers managed by this UI, through each one's gRPC API.")}>
        {isAdmin && (
          <Button onClick={() => setDialog({ kind: "edit", router: null })}>
            <PlusIcon /> {t("Add router")}
          </Button>
        )}
      </PageHeader>

      <Card className="py-0">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">{t("Name")}</TableHead>
                <TableHead className="hidden sm:table-cell">{t("gRPC address")}</TableHead>
                <TableHead>{t("State")}</TableHead>
                <TableHead className="hidden sm:table-cell">{t("Version")}</TableHead>
                <TableHead>{t("Uptime")}</TableHead>
                {isAdmin && <TableHead className="w-10" />}
              </TableRow>
            </TableHeader>
            <TableBody>
              {!routers && (
                <TableRow>
                  <TableCell colSpan={6} className="pl-4">
                    <Skeleton className="h-24 w-full" />
                  </TableCell>
                </TableRow>
              )}
              {routers?.length === 0 && (
                <TableRow>
                  <TableCell colSpan={6} className="text-muted-foreground py-10 text-center">
                    {t("No routers registered yet.")}
                  </TableCell>
                </TableRow>
              )}
              {routers?.map((r) => {
                const s = fleet?.find((f) => f.id === r.id)
                return (
                  <TableRow key={r.id}>
                    <TableCell className="pl-4">
                      <Link href={`/routers/${r.id}`} className="font-medium hover:underline">
                        {r.name}
                      </Link>
                      {r.description && <div className="text-muted-foreground text-xs">{r.description}</div>}
                    </TableCell>
                    <TableCell className="hidden sm:table-cell">
                      <div className="flex items-center gap-1.5">
                        {r.tls_profile ? (
                          <LockIcon className="size-3.5 text-emerald-600 dark:text-emerald-400" aria-label="mTLS" />
                        ) : (
                          <TriangleAlertIcon className="size-3.5 text-amber-600 dark:text-amber-400" aria-label={t("no TLS")} />
                        )}
                        <span className="font-mono text-xs">{r.api_url}</span>
                      </div>
                      {r.tls_profile && (
                        <div className="text-muted-foreground text-xs">
                          account <span className="font-mono">{r.tls_account ?? "?"}</span>
                          {s?.access && <> ({s.access.role})</>} · profile{" "}
                          <span className="font-mono">{r.tls_profile}</span>
                        </div>
                      )}
                    </TableCell>
                    <TableCell>
                      {!s ? (
                        <Skeleton className="h-5 w-16" />
                      ) : s.busy ? (
                        <Badge variant="outline" className="border-amber-500/40 text-amber-700 dark:text-amber-300" title={t("A console command holds the account on Prisma (0.148.4/0.148.5); data is from the last poll.")}>
                          {t("busy (console)")}
                        </Badge>
                      ) : s.health === "not-serving" ? (
                        <Badge variant="outline" className="border-amber-500/40 text-amber-700 dark:text-amber-300" title={s.error ?? undefined}>
                          {t("not serving")}
                        </Badge>
                      ) : s.online ? (
                        <Badge variant="outline" className="border-emerald-500/40 text-emerald-700 dark:text-emerald-300" title={latencyTitle(s, t)} data-latency>
                          {t("online")} · {latencyLabel(s, t)}
                        </Badge>
                      ) : (
                        <Badge variant="destructive" title={s.error ?? undefined} data-offline-ping={s.latency_ms != null ? "true" : "false"}>
                          {/* The ping while the API is down: the box answers, only its API does not (#120). */}
                          {t("offline")}{s.latency_ms != null && ` · ping ${formatPing(s.latency_ms)}`}
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell className="hidden sm:table-cell text-muted-foreground text-sm">{s?.version?.release ?? "—"}</TableCell>
                    <TableCell className="text-muted-foreground text-sm tabular-nums">
                      {s?.system ? formatUptime(s.system.uptime_seconds) : "—"}
                    </TableCell>
                    {isAdmin && (
                      <TableCell>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="ghost" size="icon" aria-label={t("Actions for {name}", { name: r.name })}>
                              <MoreHorizontalIcon />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem onSelect={() => setDialog({ kind: "edit", router: r })}>
                              <PencilIcon /> {t("Edit")}
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem variant="destructive" onSelect={() => setDialog({ kind: "delete", router: r })}>
                              <Trash2Icon /> {t("Remove")}
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </TableCell>
                    )}
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
      </Card>

      <RouterDialog
        open={dialog?.kind === "edit"}
        router={dialog?.kind === "edit" ? dialog.router : null}
        onClose={() => setDialog(null)}
        onSaved={refresh}
      />

      <AlertDialog open={dialog?.kind === "delete"} onOpenChange={(o) => !o && setDialog(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Remove {name}?", { name: dialog?.kind === "delete" ? dialog.router.name : "" })}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("prisma-web stops managing this router. Nothing is changed on the Prisma itself, and its history in the change log is kept.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("Cancel")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={async () => {
                if (dialog?.kind !== "delete") return
                try {
                  await api.delete(`/routers/${dialog.router.id}`)
                  toast.success(t("{name} removed", { name: dialog.router.name }))
                  await refresh()
                } catch (err) {
                  toast.error(errorMessage(err))
                }
              }}
            >
              {t("Remove")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

function RouterDialog({
  open,
  router,
  onClose,
  onSaved,
}: {
  open: boolean
  router: RouterView | null
  onClose: () => void
  onSaved: () => Promise<void>
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        {/* key remounts the form when switching between add/edit */}
        <RouterForm key={router?.id ?? "new"} router={router} onClose={onClose} onSaved={onSaved} />
      </DialogContent>
    </Dialog>
  )
}

function RouterForm({
  router,
  onClose,
  onSaved,
}: {
  router: RouterView | null
  onClose: () => void
  onSaved: () => Promise<void>
}) {
  const { t } = useT()
  const [name, setName] = useState(router?.name ?? "")
  const [url, setUrl] = useState(router?.api_url ?? "")
  const [description, setDescription] = useState(router?.description ?? "")
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [testing, setTesting] = useState(false)
  const [tested, setTested] = useState<(VersionInfo & { account: string | null; access: WhoAmI | null }) | null>(null)
  const [profile, setProfile] = useState(router?.tls_profile ?? "")
  const [serverName, setServerName] = useState(router?.tls_server_name ?? "prisma-api")
  const { data: profiles } = useSWR<TlsProfile[]>("/routers/tls-profiles", fetcher)
  const https = url.trim().startsWith("https://")
  // The TLS fields only apply with https:// (a real Prisma only accepts mTLS).
  const connection = {
    api_url: url,
    tls_profile: https ? profile || undefined : undefined,
    tls_server_name: https ? serverName : undefined,
  }

  async function test() {
    setTesting(true)
    setError(null)
    setTested(null)
    try {
      const v = await api.post<VersionInfo & { account: string | null; access: WhoAmI | null }>("/routers/test", connection)
      setTested(v)
      if (!name) setName(v.hostname)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setTesting(false)
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setPending(true)
    setError(null)
    try {
      if (router) {
        await api.patch(`/routers/${router.id}`, { name, description, ...connection })
        toast.success(t("{name} updated", { name }))
      } else {
        await api.post("/routers", { name, description, ...connection })
        toast.success(t("{name} added", { name }))
      }
      await onSaved()
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setPending(false)
    }
  }

  return (
    <form onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>{router ? t("Edit {name}", { name: router.name }) : t("Add router")}</DialogTitle>
        <DialogDescription>
          {t("The Prisma gRPC address. A real Prisma uses https:// with mTLS; http:// is only for the simulated ones. Put IPv6 addresses in brackets.")}
        </DialogDescription>
      </DialogHeader>
      <FieldGroup className="py-4">
        <Field>
          <FieldLabel htmlFor="r-url">{t("API address")}</FieldLabel>
          <div className="flex gap-2">
            <Input
              id="r-url"
              value={url}
              onChange={(e) => {
                setUrl(e.target.value)
                setTested(null)
              }}
              placeholder="https://[2001:db8::1]:50051"
              className="font-mono"
              required
            />
            <Button type="button" variant="outline" onClick={test} disabled={!url || testing}>
              {testing ? <Loader2Icon className="animate-spin" /> : <PlugZapIcon />} {t("Test")}
            </Button>
          </div>
          {tested && (
            <FieldDescription className="flex items-center gap-1.5 text-emerald-700 dark:text-emerald-300">
              <CheckCircle2Icon className="size-4" /> {t("Connected: {what}", { what: [tested.hostname, `Prisma ${tested.release}`].filter(Boolean).join(" · ") })}
              {tested.account && <> · {t("account {name}", { name: tested.account })}</>}
              {tested.access && <> ({tested.access.role})</>}
            </FieldDescription>
          )}
          {tested && isReadOnly(tested.access) && (
            <FieldDescription className="text-amber-700 dark:text-amber-300">
              {t("This account is read-only on the box: prisma-web will show the router but cannot change it.")}
            </FieldDescription>
          )}
        </Field>
        {https && (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel>{t("TLS profile")}</FieldLabel>
              <Select
                value={profile}
                onValueChange={(v) => {
                  setProfile(v)
                  setTested(null)
                }}
              >
                <SelectTrigger>
                  <SelectValue placeholder={profiles?.length ? t("Choose the certificate") : t("No profiles on the host")} />
                </SelectTrigger>
                <SelectContent>
                  {profiles?.map((p) => (
                    <SelectItem key={p.id} value={p.id} disabled={!!p.error}>
                      <span className="font-mono">{p.id}</span>
                      <span className="text-muted-foreground"> — {p.error ?? `account ${p.account ?? "?"}`}</span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FieldDescription>{t("Certificates in host directories, mounted read-only.")}</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="r-sni">{t("Name in the server certificate")}</FieldLabel>
              <Input
                id="r-sni"
                value={serverName}
                onChange={(e) => {
                  setServerName(e.target.value)
                  setTested(null)
                }}
                className="font-mono"
                required
              />
            </Field>
          </div>
        )}
        <Field>
          <FieldLabel htmlFor="r-name">{t("Name")}</FieldLabel>
          <Input id="r-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={48} required placeholder={t("Headquarters")} />
        </Field>
        <Field>
          <FieldLabel htmlFor="r-desc">{t("Description")}</FieldLabel>
          <Input id="r-desc" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={120} placeholder={t("Optional")} />
        </Field>
        {error && <FieldError>{error}</FieldError>}
      </FieldGroup>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          {t("Cancel")}
        </Button>
        <Button type="submit" disabled={pending}>
          {pending && <Loader2Icon className="animate-spin" />}
          {router ? t("Save") : t("Add")}
        </Button>
      </DialogFooter>
    </form>
  )
}
