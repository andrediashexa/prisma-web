"use client"

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react"
import { ChevronDownIcon, ChevronRightIcon, FilterIcon, XIcon } from "lucide-react"

import { useT } from "@/components/i18n-provider"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { compileFilter, FILTER_FIELDS, FilterError } from "@/lib/pcap-filter"
import { hexRows, packetLayers, printable, type Capture, type Field, type Layer, type Packet } from "@/lib/pcap"
import { cn } from "@/lib/utils"

const ROW = 26
const OVERSCAN = 12

/** A protocol's row tint, as Wireshark's colouring rules suggest them. */
function rowTint(p: Packet): string {
  const flags = p.values["tcp.flags"]
  if (typeof flags === "number" && flags & 0x04) return "bg-red-500/15"
  if (typeof flags === "number" && flags & 0x03) return "bg-zinc-500/15"
  switch (p.proto) {
    case "DNS":
      return "bg-sky-500/15"
    case "TCP":
      return "bg-violet-500/10"
    case "UDP":
      return "bg-blue-500/10"
    case "ICMP":
    case "ICMPv6":
      return "bg-pink-500/15"
    case "ARP":
      return "bg-amber-500/15"
    default:
      return ""
  }
}

const time = (s: number) => s.toFixed(6)

/**
 * A capture, read like Wireshark (#136): the packets with a display filter, the selected one's
 * layers as a tree and its bytes in hex, a field and its bytes lit together. Everything happens
 * in the browser.
 */
export function PacketViewer({ capture, name }: { capture: Capture; name: string }) {
  const { t } = useT()
  const [draft, setDraft] = useState("")
  const [selected, setSelected] = useState<number | null>(capture.packets.length ? 0 : null)
  const [field, setField] = useState<Field | null>(null)
  const [scroll, setScroll] = useState(0)
  const [height, setHeight] = useState(400)
  const list = useRef<HTMLDivElement>(null)

  const compiled = useMemo(() => {
    try {
      return { match: compileFilter(draft), error: null as string | null }
    } catch (e) {
      return { match: null, error: e instanceof FilterError ? e.message : String(e) }
    }
  }, [draft])
  const [match, setMatch] = useState<(p: Packet) => boolean>(() => () => true)
  // Apply a valid filter as it is typed, a moment after the last key.
  useEffect(() => {
    if (!compiled.match) return
    const id = setTimeout(() => setMatch(() => compiled.match!), 150)
    return () => clearTimeout(id)
  }, [compiled])

  const shown = useMemo(() => capture.packets.filter(match), [capture, match])
  const packet = selected !== null ? capture.packets[selected] : null
  const layers = useMemo(() => (packet ? packetLayers(packet) : []), [packet])
  const protos = useMemo(() => {
    const m = new Map<string, number>()
    for (const p of capture.packets) m.set(p.proto, (m.get(p.proto) ?? 0) + 1)
    return [...m.entries()].sort((a, b) => b[1] - a[1])
  }, [capture])

  useEffect(() => {
    const el = list.current
    if (!el) return
    const ro = new ResizeObserver(() => setHeight(el.clientHeight))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const first = Math.max(0, Math.floor(scroll / ROW) - OVERSCAN)
  const last = Math.min(shown.length, Math.ceil((scroll + height) / ROW) + OVERSCAN)

  function select(index: number) {
    setSelected(index)
    setField(null)
  }

  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return
    e.preventDefault()
    const at = shown.findIndex((p) => p.no - 1 === selected)
    const next = Math.min(shown.length - 1, Math.max(0, at + (e.key === "ArrowDown" ? 1 : -1)))
    if (!shown[next]) return
    select(shown[next].no - 1)
    const el = list.current
    if (el) {
      const top = next * ROW
      if (top < el.scrollTop) el.scrollTop = top
      else if (top + ROW > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW - el.clientHeight
    }
  }

  return (
    <div className="space-y-3" data-packet-viewer>
      {/* The filter. */}
      <div className="space-y-1.5">
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <FilterIcon className="text-muted-foreground absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
            <Input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={t("Display filter, e.g. tcp.port == 443 and ip.addr == 192.0.2.10")}
              aria-label={t("Display filter")}
              aria-invalid={!!compiled.error}
              spellCheck={false}
              className={cn(
                "pl-8 font-mono text-sm",
                draft && (compiled.error ? "border-destructive bg-destructive/5" : "border-emerald-500/60 bg-emerald-500/5"),
              )}
            />
          </div>
          {draft && (
            <Button variant="ghost" size="icon" onClick={() => setDraft("")} aria-label={t("Clear filter")}>
              <XIcon />
            </Button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          {compiled.error ? (
            <span className="text-destructive" role="alert" data-filter-error>
              {compiled.error}
            </span>
          ) : (
            <span className="text-muted-foreground" data-packet-count>
              {t("{shown} of {total} packets", { shown: shown.length.toLocaleString(), total: capture.packets.length.toLocaleString() })}
              {capture.cut && ` · ${t("only the first {n} were read", { n: capture.packets.length.toLocaleString() })}`}
            </span>
          )}
          <span className="text-muted-foreground">·</span>
          {protos.map(([p, n]) => (
            <button key={p} type="button" className="hover:bg-muted rounded px-1.5 py-0.5 font-mono" onClick={() => setDraft(p.toLowerCase())} data-proto-chip={p}>
              {p} <span className="text-muted-foreground">{n.toLocaleString()}</span>
            </button>
          ))}
          <details className="ml-auto">
            <summary className="text-muted-foreground hover:text-foreground cursor-pointer">{t("Filter fields")}</summary>
            <div className="bg-popover absolute right-6 z-10 mt-1 max-w-md space-y-0.5 rounded-md border p-3 font-mono text-[11px] shadow-md">
              {FILTER_FIELDS.map((f) => (
                <div key={f}>{f}</div>
              ))}
              <div className="text-muted-foreground pt-1 font-sans">{t("Operators: == != > < >= <= contains, and, or, not, parentheses. An address may be a prefix: ip.addr == 198.51.100.0/24")}</div>
            </div>
          </details>
        </div>
      </div>

      {/* The packets. */}
      <div className="overflow-hidden rounded-lg border">
        <div className="bg-muted/60 text-muted-foreground grid grid-cols-[4rem_6.5rem_minmax(8rem,1fr)_minmax(8rem,1fr)_5rem_4rem_minmax(12rem,3fr)] gap-x-3 border-b px-3 py-1.5 text-xs font-medium">
          <span>{t("No.")}</span>
          <span>{t("Time")}</span>
          <span>{t("Source")}</span>
          <span>{t("Destination")}</span>
          <span>{t("Protocol")}</span>
          <span className="text-right">{t("Length")}</span>
          <span>{t("Info")}</span>
        </div>
        <div
          ref={list}
          tabIndex={0}
          onKeyDown={onKey}
          onScroll={(e) => setScroll(e.currentTarget.scrollTop)}
          className="focus-visible:ring-ring/50 h-[38vh] min-h-56 overflow-auto font-mono text-xs outline-none focus-visible:ring-2"
          role="grid"
          aria-label={t("Packets")}
          data-packet-list
        >
          {shown.length === 0 ? (
            <p className="text-muted-foreground p-6 text-center font-sans text-sm">{t("No packet matches the filter.")}</p>
          ) : (
            <div style={{ height: shown.length * ROW, position: "relative" }}>
              {shown.slice(first, last).map((p, i) => {
                const on = p.no - 1 === selected
                return (
                  <div
                    key={p.no}
                    role="row"
                    aria-selected={on}
                    data-packet={p.no}
                    onClick={() => select(p.no - 1)}
                    style={{ top: (first + i) * ROW, height: ROW }}
                    className={cn(
                      "absolute inset-x-0 grid cursor-default grid-cols-[4rem_6.5rem_minmax(8rem,1fr)_minmax(8rem,1fr)_5rem_4rem_minmax(12rem,3fr)] items-center gap-x-3 px-3 whitespace-nowrap",
                      on ? "bg-primary text-primary-foreground" : cn(rowTint(p), "hover:bg-muted"),
                    )}
                  >
                    <span className="tabular-nums">{p.no}</span>
                    <span className="tabular-nums">{time(p.rel)}</span>
                    <span className="truncate">{p.src}</span>
                    <span className="truncate">{p.dst}</span>
                    <span>{p.proto}</span>
                    <span className="text-right tabular-nums">{p.len}</span>
                    <span className="truncate" title={p.info}>
                      {p.info}
                    </span>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>

      {/* The selected packet: its layers, and its bytes. */}
      {packet && (
        <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <div className="max-h-[42vh] overflow-auto rounded-lg border p-2 text-xs" data-packet-detail>
            <div className="text-muted-foreground mb-1 px-1 text-[11px]">
              {t("Packet {no} of {file}", { no: packet.no, file: name })}
              {packet.truncated && <span className="ml-2 text-amber-600 dark:text-amber-400">{t("captured cut short: dissected as far as its bytes go")}</span>}
            </div>
            {layers.map((l, i) => (
              <LayerNode key={`${packet.no}-${i}`} layer={l} open={i > 0} selected={field} onField={setField} />
            ))}
          </div>
          <HexView data={packet.data} field={field} onByte={(at) => setField(fieldAt(layers, at))} />
        </div>
      )}
    </div>
  )
}

/** The innermost field whose bytes hold `at`. */
function fieldAt(layers: Layer[], at: number): Field | null {
  let best: Field | null = null
  for (const l of layers) for (const f of l.fields) if (f.len > 0 && at >= f.start && at < f.start + f.len && (!best || f.len < best.len)) best = f
  return best
}

function LayerNode({ layer, open: initial, selected, onField }: { layer: Layer; open: boolean; selected: Field | null; onField: (f: Field) => void }) {
  const [open, setOpen] = useState(initial)
  return (
    <div data-layer={layer.name}>
      <button
        type="button"
        onClick={() => {
          setOpen((o) => !o)
          onField({ name: layer.name, value: "", start: layer.start, len: layer.len })
        }}
        className="hover:bg-muted flex w-full items-center gap-1 rounded px-1 py-0.5 text-left font-medium"
      >
        {open ? <ChevronDownIcon className="size-3.5 shrink-0" /> : <ChevronRightIcon className="size-3.5 shrink-0" />}
        <span className="truncate">
          {layer.name}
          {layer.summary && <span className="text-muted-foreground font-normal">{`, ${layer.summary}`}</span>}
        </span>
      </button>
      {open && (
        <div className="ml-5 border-l pl-2">
          {layer.fields.map((f, i) => {
            const on = selected && selected.start === f.start && selected.len === f.len && selected.name === f.name
            return (
              <button
                key={i}
                type="button"
                onClick={() => onField(f)}
                className={cn("block w-full rounded px-1 py-0.5 text-left font-mono", on ? "bg-primary text-primary-foreground" : "hover:bg-muted")}
                data-field={f.name}
              >
                <span className={cn(!on && "text-muted-foreground")}>{f.name}:</span> {f.value}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

function HexView({ data, field, onByte }: { data: Uint8Array; field: Field | null; onByte: (at: number) => void }) {
  const lit = (at: number) => !!field && field.len > 0 && at >= field.start && at < field.start + field.len
  return (
    <div className="max-h-[42vh] overflow-auto rounded-lg border p-2 font-mono text-xs leading-5" data-packet-hex>
      {hexRows(data).map((r, row) => (
        <div key={r.offset} className="flex gap-3 whitespace-pre">
          <span className="text-muted-foreground select-none">{r.offset}</span>
          <span className="inline-flex gap-1">
            {r.bytes.map((b, i) => {
              const at = row * 16 + i
              return (
                <span key={i} onClick={() => onByte(at)} className={cn("cursor-default", i === 8 && "ml-1.5", lit(at) ? "bg-primary text-primary-foreground" : "hover:bg-muted")} data-byte={at}>
                  {b.toString(16).padStart(2, "0")}
                </span>
              )
            })}
          </span>
          <span className="text-muted-foreground">
            {r.bytes.map((b, i) => (
              <span key={i} className={cn(lit(row * 16 + i) && "bg-primary text-primary-foreground")}>
                {printable(b)}
              </span>
            ))}
          </span>
        </div>
      ))}
    </div>
  )
}
