"use client"

import { useState } from "react"
import { FileUpIcon, KeyRoundIcon, PlusIcon, Trash2Icon } from "lucide-react"
import { toast } from "sonner"

import { TextField } from "@/components/routing/fields"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { api, errorMessage } from "@/lib/api"
import { pkiImportError, type PkiItem } from "@/lib/tunnel-config"
import { routerApi } from "@/lib/types"
import { useT } from "@/components/i18n-provider"

/**
 * The box's IPsec certificate store (Prisma 0.156.12, #628; prisma-web #102): outside the
 * configuration, so a backup never carries a private key. A PEM goes to the box and is dropped
 * here: it is never shown back, stored or logged.
 */
export function PkiSection({ routerId, items, editable, onChanged }: { routerId: string; items: PkiItem[]; editable: boolean; onChanged: () => void }) {
  const { t } = useT()
  const [importing, setImporting] = useState(false)
  async function remove(p: PkiItem) {
    try {
      await api.delete(routerApi(routerId, `/ipsec/pki/${encodeURIComponent(p.name)}`))
      toast.success(`${p.name} removed from the store`)
      onChanged()
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }
  return (
    <Card data-pki>
      <CardHeader>
        <CardTitle>{t("IPsec certificates")}</CardTitle>
        <CardDescription>
          The router&apos;s store: a tunnel names a certificate and a CA from it. A private key never leaves the router, and the configuration never carries one.
        </CardDescription>
        {editable && (
          <CardAction>
            <Button variant="outline" size="sm" onClick={() => setImporting(true)} data-pki-import>
              <PlusIcon /> Import
            </Button>
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="space-y-3">
        {items.length === 0 && <p className="text-muted-foreground text-sm">{t("The store is empty.")}</p>}
        {items.map((p) => (
          <div key={p.name} className="flex flex-wrap items-start justify-between gap-2 rounded-md border p-3" data-pki-item={p.name}>
            <dl className="grid flex-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
              <div className="flex items-center gap-2 sm:col-span-2">
                <span className="font-mono font-medium">{p.name}</span>
                <Badge variant="outline">{p.kind === "ca" ? "CA" : "certificate"}</Badge>
                {p.key_held && (
                  <Badge variant="secondary" data-key-held>
                    <KeyRoundIcon /> private key held, not shown
                  </Badge>
                )}
              </div>
              <div>
                <dt className="text-muted-foreground inline text-xs">subject </dt>
                <dd className="inline">{p.subject}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground inline text-xs">issuer </dt>
                <dd className="inline">{p.issuer}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground inline text-xs">expires </dt>
                <dd className="inline">{p.not_after}</dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="text-muted-foreground inline text-xs">sha256 </dt>
                <dd className="inline font-mono text-xs break-all">{p.sha256_fingerprint}</dd>
              </div>
            </dl>
            {editable && (
              <Button variant="ghost" size="sm" aria-label={`Remove ${p.name}`} onClick={() => void remove(p)}>
                <Trash2Icon />
              </Button>
            )}
          </div>
        ))}
      </CardContent>
      <ImportDialog routerId={routerId} open={importing} onClose={() => setImporting(false)} onImported={onChanged} />
    </Card>
  )
}

function ImportDialog({ routerId, open, onClose, onImported }: { routerId: string; open: boolean; onClose: () => void; onImported: () => void }) {
  const { t } = useT()
  const [kind, setKind] = useState<"certificate" | "ca">("certificate")
  const [name, setName] = useState("")
  const [pem, setPem] = useState("")
  const [busy, setBusy] = useState(false)
  // Nothing of a PEM outlives the dialog.
  function close() {
    setPem("")
    setName("")
    onClose()
  }
  const problem = pkiImportError(kind, name, pem)
  async function submit() {
    setBusy(true)
    try {
      const r = await api.post<{ item?: PkiItem }>(routerApi(routerId, "/ipsec/pki"), { kind, name: name.trim(), pem })
      toast.success(`${r.item?.name ?? name} imported: ${r.item?.subject ?? ""}`)
      onImported()
      close()
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  async function file(f: File | undefined) {
    if (f) setPem(await f.text())
  }
  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent className="sm:max-w-2xl" data-pki-dialog>
        <DialogHeader>
          <DialogTitle>{t("Import into the store")}</DialogTitle>
          <DialogDescription>
            A certificate goes with its private key, unencrypted, in one PEM; a CA is one certificate. The router keeps the key and never shows it.
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="grid gap-1">
            <Label className="text-xs">{t("Kind")}</Label>
            <Select value={kind} onValueChange={(v) => setKind(v as "certificate" | "ca")}>
              <SelectTrigger className="h-8 w-full" aria-label={t("Kind")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="certificate">this router&apos;s certificate and key</SelectItem>
                <SelectItem value="ca">{t("a CA")}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <TextField label={t("Name")} value={name} onChange={setName} placeholder={kind === "ca" ? "lab-ca" : "hub"} hint={t("what a tunnel names it by; the same name replaces it")} />
        </div>
        <div className="grid gap-1">
          <Label className="text-xs" htmlFor="pki-pem">
            PEM
          </Label>
          <Textarea
            id="pki-pem"
            className="h-48 font-mono text-xs"
            value={pem}
            onChange={(e) => setPem(e.target.value)}
            spellCheck={false}
            autoComplete="off"
            placeholder={kind === "ca" ? "-----BEGIN CERTIFICATE-----" : "-----BEGIN CERTIFICATE-----\n...\n-----BEGIN PRIVATE KEY-----"}
            data-pem
          />
          <label className="text-muted-foreground flex w-fit cursor-pointer items-center gap-1 text-xs">
            <FileUpIcon className="size-3" /> or read a file
            <input type="file" accept=".pem,.crt,.cer,.key" className="sr-only" onChange={(e) => void file(e.target.files?.[0])} />
          </label>
        </div>
        <DialogFooter className="items-center">
          {problem && pem && <span className="text-destructive mr-auto text-xs">{problem}</span>}
          <Button variant="outline" onClick={close}>
            {t("Cancel")}
          </Button>
          <Button disabled={!!problem || busy} onClick={() => void submit()}>
            {t("Import")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
