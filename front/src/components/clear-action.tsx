"use client"

import { useState } from "react"
import { EraserIcon } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { useHasSystemService, useRouterAccess, useRouterRole } from "@/hooks/use-routers"
import { api, errorMessage } from "@/lib/api"
import { roleAtLeast, routerApi, type ClearResponse, type ClearTarget } from "@/lib/types"
import { tx } from "@/lib/i18n"
import { useT } from "@/components/i18n-provider"

/**
 * The VTY's `clear` lines (Prisma 0.149.25, #48): offered on a box that has
 * them (its SystemService answers health, as it came in the same release) to
 * whoever may change the router, the box's account included.
 */
export function useClears(routerId: string) {
  const has = useHasSystemService(routerId)
  const role = useRouterRole(routerId)
  const { readOnly } = useRouterAccess(routerId)
  return has && roleAtLeast(role, "operator") && !readOnly
}

const BGP_MODES = [
  { value: "soft", label: tx("soft (in and out, the session stays up)") },
  { value: "soft_in", label: tx("soft in (asks the peer to resend)") },
  { value: "soft_out", label: tx("soft out (resends to the peer)") },
  { value: "hard", label: tx("hard (drops the session)") },
] as const

/**
 * A button that clears one thing on the router after a confirmation that
 * says what it disrupts. The box's refusal is shown in the dialog, in its words.
 */
export function ClearAction({
  routerId,
  target,
  name = "",
  title,
  disrupts,
  label = tx("Clear"),
  onDone,
}: {
  routerId: string
  target: ClearTarget
  name?: string
  title: string
  /** What the clear does to traffic or to the data shown, said before it is sent. */
  disrupts: string
  label?: string
  onDone?: () => void
}) {
  const { t } = useT()
  const [open, setOpen] = useState(false)
  const [bgp, setBgp] = useState<string>("soft")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function run() {
    setBusy(true)
    setError(null)
    try {
      const r = await api.post<ClearResponse>(routerApi(routerId, "/clear"), { target, name, bgp: target === "bgp" ? bgp : "" })
      toast.success(r.command ? t("Done: {command}", { command: r.command }) : t("Done"))
      setOpen(false)
      onDone?.()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        aria-label={`${t(label)} ${t(title)}`}
        onClick={() => {
          setError(null)
          setOpen(true)
        }}
      >
        <EraserIcon /> {t(label)}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("Clear {what}?", { what: t(title) })}</DialogTitle>
            <DialogDescription>{t(disrupts)}</DialogDescription>
          </DialogHeader>
          {target === "bgp" && (
            <div className="grid gap-1">
              <Label className="text-xs">{t("How")}</Label>
              <Select value={bgp} onValueChange={setBgp}>
                <SelectTrigger aria-label={t("BGP clear mode")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {BGP_MODES.map((m) => (
                    <SelectItem key={m.value} value={m.value}>
                      {t(m.label)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {error && (
            <p className="text-destructive text-sm" role="alert">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              {t("Cancel")}
            </Button>
            <Button variant="destructive" disabled={busy} onClick={run}>
              {t("Clear")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
