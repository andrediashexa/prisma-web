"use client"

import { useState } from "react"

import { useT } from "@/components/i18n-provider"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select"
import { customRange, PRESETS, selectValue, spanMs, toLocalInput, type TimeRange } from "@/lib/time-range"

/**
 * A chart's window (#176): the last 15 minutes to a year, or a range typed by hand. Beyond the
 * last 24 hours the chart reads prisma-web's stored history (a minute a point for a week, an hour
 * a point for 400 days).
 */
export function TimeRangePicker({ value, onChange, maxDays = 400 }: { value: TimeRange; onChange: (r: TimeRange) => void; maxDays?: number }) {
  const { t, locale } = useT()
  const [open, setOpen] = useState(false)
  const [from, setFrom] = useState("")
  const [to, setTo] = useState("")
  const [error, setError] = useState<string | null>(null)

  function openCustom() {
    const end = value.kind === "between" ? new Date(value.to) : new Date()
    const start = value.kind === "between" ? new Date(value.from) : new Date(end.getTime() - spanMs(value))
    setFrom(toLocalInput(start))
    setTo(toLocalInput(end))
    setError(null)
    setOpen(true)
  }

  function apply() {
    const r = customRange(from, to, new Date(), maxDays)
    if ("error" in r) {
      setError(t(r.error, { n: maxDays }))
      return
    }
    onChange(r)
    setOpen(false)
  }

  const fmt = (iso: string) => new Date(iso).toLocaleString(locale, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })
  const current = selectValue(value)

  return (
    <>
      <Select
        value={current}
        onValueChange={(v) => {
          if (v === "custom") openCustom()
          else onChange({ kind: "last", minutes: Number(v) })
        }}
      >
        <SelectTrigger size="sm" className="min-w-24" aria-label={t("Period")} data-time-range={current}>
          <SelectValue>{value.kind === "between" ? `${fmt(value.from)} – ${fmt(value.to)}` : (PRESETS.find((p) => p.minutes === value.minutes)?.label ?? t("Custom range"))}</SelectValue>
        </SelectTrigger>
        <SelectContent align="end">
          {PRESETS.map((p) => (
            <SelectItem key={p.minutes} value={String(p.minutes)}>
              {p.label}
            </SelectItem>
          ))}
          <SelectSeparator />
          {/* Chosen again while already custom, Select does not call onValueChange: the item opens the dialog itself. */}
          <SelectItem value="custom" onPointerUp={() => current === "custom" && openCustom()}>
            {t("Custom range…")}
          </SelectItem>
        </SelectContent>
      </Select>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("Custom range")}</DialogTitle>
            <DialogDescription>{t("Any range of the last {n} days, in your time zone.", { n: maxDays })}</DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="range-from">{t("From")}</FieldLabel>
                <Input id="range-from" type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} />
              </Field>
              <Field>
                <FieldLabel htmlFor="range-to">{t("To")}</FieldLabel>
                <Input id="range-to" type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} />
              </Field>
            </div>
            {error && <FieldError>{error}</FieldError>}
          </FieldGroup>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              {t("Cancel")}
            </Button>
            <Button onClick={apply}>{t("Apply")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
