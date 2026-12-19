"use client"

import { useRef, useState } from "react"
import { FileUpIcon, FlaskConicalIcon, Loader2Icon, ShieldCheckIcon } from "lucide-react"

import { useT } from "@/components/i18n-provider"
import { PacketViewer } from "@/components/packets/packet-viewer"
import { PageHeader } from "@/components/page-header"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { CaptureError, parseCapture, type Capture } from "@/lib/pcap"
import { samplePcap } from "@/lib/pcap-sample"
import { cn } from "@/lib/utils"

/** Files over this are refused: Prisma's subscriber capture is at most ~50 MB. */
const MAX_BYTES = 256 * 1024 * 1024

/** A packet capture opened in the browser, read like Wireshark (#136). */
export default function PacketsPage() {
  const { t } = useT()
  const [capture, setCapture] = useState<{ c: Capture; name: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [over, setOver] = useState(false)
  const input = useRef<HTMLInputElement>(null)

  function open(bytes: Uint8Array, name: string) {
    setBusy(true)
    setError(null)
    // Let the spinner paint before a large file is read.
    setTimeout(() => {
      try {
        setCapture({ c: parseCapture(bytes), name })
      } catch (e) {
        setError(e instanceof CaptureError ? t(e.message) : String(e))
      } finally {
        setBusy(false)
      }
    }, 20)
  }

  async function openFile(f: File | undefined) {
    if (!f) return
    if (f.size > MAX_BYTES) {
      setError(t("The file is over {n} MB.", { n: MAX_BYTES / 1024 / 1024 }))
      return
    }
    open(new Uint8Array(await f.arrayBuffer()), f.name)
  }

  return (
    <>
      <PageHeader title={t("Packet viewer")} description={t("Open a .pcap or .pcapng and read it like Wireshark. The file is read in your browser and never leaves it.")}>
        <input ref={input} type="file" accept=".pcap,.pcapng,.cap,application/vnd.tcpdump.pcap" className="hidden" onChange={(e) => openFile(e.target.files?.[0])} aria-label={t("Capture file")} data-capture-input />
        <Button variant="outline" onClick={() => open(samplePcap(), "example.pcap")} disabled={busy}>
          <FlaskConicalIcon /> {t("Open an example")}
        </Button>
        <Button onClick={() => input.current?.click()} disabled={busy}>
          {busy ? <Loader2Icon className="animate-spin" /> : <FileUpIcon />} {t("Open a file")}
        </Button>
      </PageHeader>

      {error && (
        <p className="text-destructive text-sm" role="alert" data-capture-error>
          {error}
        </p>
      )}

      {capture ? (
        <Card className="p-4">
          <div className="text-muted-foreground -mt-1 mb-1 flex flex-wrap items-center gap-2 text-xs" data-capture-name>
            <span className="text-foreground font-medium">{capture.name}</span>
            <span>·</span>
            <span>{capture.c.format}</span>
          </div>
          <PacketViewer key={capture.name + capture.c.packets.length} capture={capture.c} name={capture.name} />
        </Card>
      ) : (
        <Card
          onDragOver={(e) => {
            e.preventDefault()
            setOver(true)
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault()
            setOver(false)
            openFile(e.dataTransfer.files?.[0])
          }}
          className={cn("flex flex-col items-center gap-3 border-dashed px-6 py-16 text-center transition-colors", over && "border-primary bg-primary/5")}
          data-capture-drop
        >
          {busy ? <Loader2Icon className="text-muted-foreground size-10 animate-spin" /> : <FileUpIcon className="text-muted-foreground size-10" />}
          <p className="text-lg font-medium">{busy ? t("Reading the capture…") : t("Drop a capture here")}</p>
          <p className="text-muted-foreground max-w-md text-sm">{t("A .pcap or .pcapng from tcpdump, Wireshark or a Prisma capture. Ethernet, VLAN, IPv4, IPv6, ARP, TCP, UDP, ICMP and DNS are dissected.")}</p>
          <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
            <ShieldCheckIcon className="size-3.5" /> {t("Nothing is uploaded: the file stays on this computer.")}
          </p>
        </Card>
      )}
    </>
  )
}
