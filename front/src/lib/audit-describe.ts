/**
 * What exactly was done, for an entry of the change log (#119): one sentence in plain words, and
 * the recorded fields worth reading, labelled. Pure, so the unit tests load it: relative imports
 * only. Whatever an action records that is not described here is still shown by the dialog.
 */

import { translate, tx, type Vars } from "./i18n.ts"

/** A translator, `t` of the interface's language (#122); English by default. */
type T = (text: string, vars?: Vars) => string
const en: T = (text, vars) => translate("en", text, vars)

export interface DescribedEntry {
  action: string
  username: string | null
  target: string | null
  success: boolean
  details: Record<string, unknown>
}

export interface Description {
  /** "admin applied a change to prisma-hq." */
  sentence: string
  /** Labelled facts, in reading order; empty values left out. */
  facts: [string, string][]
  /** The fields the facts and the sentence already said, which the dialog does not repeat. */
  used: string[]
}

const str = (v: unknown) => (v === null || v === undefined ? "" : typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : JSON.stringify(v))
const code = (v: unknown) => (str(v) ? `\`${str(v)}\`` : "")

const SYSTEM: Record<string, string> = {
  reboot: tx("{who} rebooted {on}{failed}."),
  shutdown: tx("{who} shut down {on}{failed}."),
  "restart-dataplane": tx("{who} restarted the dataplane of {on}{failed}."),
}

/** The sentence and the facts for one entry. */
export function describeEntry(e: DescribedEntry, t: T = en): Description {
  const d = e.details ?? {}
  const v: Vars = {
    who: e.username ?? t("someone"),
    on: e.target ?? t("a router"),
    failed: e.success ? "" : t(" (it failed)"),
  }
  const say = (text: string, more: Vars = {}) => t(text, { ...v, ...more })
  const facts: [string, unknown][] = []
  const used: string[] = []
  const take = (label: string, key: string, show: (v: unknown) => string = str) => {
    used.push(key)
    if (d[key] !== undefined && d[key] !== null && d[key] !== "" && d[key] !== false) facts.push([t(label), show(d[key])])
  }
  let sentence: string

  switch (e.action) {
    case "config.commit": {
      const minutes = Number(d.confirmed_minutes ?? 0)
      sentence = minutes > 0 ? say("{who} applied a change to {on}, to be confirmed within {m} min{failed}.", { m: minutes }) : say("{who} applied a change to {on}{failed}.")
      take("Revision", "revision")
      take("Comment", "comment")
      used.push("confirmed_minutes")
      const acks = (d.acknowledged ?? {}) as Record<string, boolean>
      const said = Object.entries(acks).filter(([, v]) => v).map(([k]) => k)
      used.push("acknowledged")
      if (said.length) facts.push([t("Acknowledged"), said.join(", ")])
      take("Running configuration had moved", "stale", (x) => (x ? t("yes: the change was not applied") : ""))
      break
    }
    case "config.commit_scheduled":
      sentence = say("{who} scheduled a change on {on} for {at}{failed}.", { at: str(d.at) })
      take("When", "at")
      take("Comment", "comment")
      take("The router said", "output")
      used.push("revision", "confirmed_minutes", "acknowledged")
      break
    case "config.confirm":
      sentence = say("{who} confirmed the pending change on {on}{failed}.")
      take("Revision", "revision")
      break
    case "config.save":
      sentence = say("{who} saved the running configuration of {on}, so the next boot loads it{failed}.")
      take("The router said", "output")
      break
    case "router.command":
      sentence = say("{who} ran {command} on {on}{failed}.", { command: code(d.command) })
      used.push("command")
      break
    case "router.clear":
      sentence = say("{who} cleared {what} on {on}{failed}.", { what: code(d.command) || str(d.target) })
      used.push("command", "target")
      take("What", "name")
      take("BGP clear", "bgp")
      break
    case "router.translation":
      sentence = say("{who} looked up who used {address} port {port} on {on}{failed}.", { address: str(d.public_address), port: str(d.port) })
      used.push("public_address", "port")
      break
    case "router.system.reboot_scheduled":
      sentence = say("{who} scheduled a reboot of {on} for {at}{failed}.", { at: str(d.at) })
      take("When", "at")
      take("The router said", "output")
      break
    case "router.system.upgrade":
      sentence = say("{who} upgraded {on} to {version}{failed}.", { version: str(d.version) })
      used.push("version")
      break
    case "router.system.upgrade-check":
      sentence = say("{who} looked for a newer Prisma for {on}{failed}.")
      break
    case "router.ipsec_pki.import":
      sentence = say("{who} imported the {kind} {name} into {on}{failed}.", { kind: str(d.kind) || t("certificate"), name: str(d.name) })
      used.push("kind", "name")
      take("SHA-256", "sha256")
      break
    case "router.ipsec_pki.delete":
      sentence = say("{who} removed {name} from the certificate store of {on}{failed}.", { name: str(d.name) })
      used.push("name")
      break
    case "router.content_counting.on":
      sentence = say("{who} turned on counting traffic by content on {on}{failed}.")
      take("The router said", "warning")
      break
    case "router.content_counting.off":
      sentence = say("{who} turned off counting traffic by content on {on}{failed}.")
      take("The router said", "warning")
      break
    case "router.capture.start":
      sentence = say("{who} started a capture of {address} on {on}{failed}.", { address: str(d.address) })
      used.push("address", "via")
      take("Found from", "from")
      take("Protocol", "proto", (x) => (x ? ({ 1: "ICMP", 6: "TCP", 17: "UDP" } as Record<string, string>)[str(x)] ?? str(x) : ""))
      take("Port", "port", (x) => (x ? str(x) : ""))
      take("Seconds", "seconds", (x) => (x ? str(x) : ""))
      take("Packets", "packets", (x) => (x ? str(x) : ""))
      break
    case "router.capture.stop":
      sentence = say("{who} stopped capture {capture} on {on}{failed}.", { capture: str(d.capture) })
      used.push("capture")
      break
    case "router.capture.fetch":
      sentence = say("{who} fetched the packets of capture {capture} from {on}{failed}.", { capture: str(d.capture) })
      used.push("capture")
      take("Bytes", "bytes")
      break
    case "router.capture.delete":
      sentence = say("{who} deleted capture {capture} on {on}{failed}.", { capture: str(d.capture) })
      used.push("capture")
      break
    case "router.log_watch":
      sentence = say("{who} watched the CGNAT log of {on} live{failed}.")
      break
    case "router.pppoe-history":
      sentence = say("{who} searched the PPPoE history of {on}{failed}.")
      break
    case "router.create":
      sentence = say("{who} added the router {on}{failed}.")
      take("API address", "api_url")
      take("TLS profile", "tls_profile")
      take("TLS server name", "tls_server_name")
      break
    case "router.update":
      sentence = say("{who} changed the router {on}{failed}.")
      break
    case "router.delete":
      sentence = say("{who} removed the router {on}{failed}.")
      take("API address", "api_url")
      break
    case "user.create":
      sentence = d.role ? say("{who} created the user {on} as {role}{failed}.", { role: str(d.role) }) : say("{who} created the user {on}{failed}.")
      used.push("role")
      break
    case "user.update":
      sentence = say("{who} changed the user {on}{failed}.")
      break
    case "user.delete":
      sentence = say("{who} deleted the user {on}{failed}.")
      take("Role", "role")
      break
    case "user.bootstrap":
      sentence = say("The first administrator, {on}, was created.")
      break
    case "user.access.grant":
    case "user.access.revoke":
      sentence = say("{who} changed what {on} may do on a router: {before} → {after}{failed}.", { before: str(d.before), after: str(d.after) })
      used.push("before", "after")
      break
    case "auth.login":
      sentence = e.success ? say("{who} signed in.") : say("A sign-in as {name} was refused.", { name: e.target ?? v.who })
      take("Browser", "user_agent")
      take("Session until", "expires_at")
      take("Why", "reason")
      break
    case "auth.login_blocked":
      sentence = say("Signing in as {name} was blocked after too many attempts.", { name: e.target ?? v.who })
      take("Why", "reason")
      break
    case "auth.logout":
      sentence = say("{who} signed out.")
      break
    case "auth.password_change":
      sentence = e.target && e.target !== e.username ? say("{who} changed {name}'s password{failed}.", { name: e.target }) : say("{who} changed a password{failed}.")
      break
    case "content.create":
      sentence = say("{who} added the content {on} to the catalog{failed}.")
      take("Autonomous systems", "asns", (x) => (Array.isArray(x) ? x.map((a) => `AS${a}`).join(" ") : str(x)))
      take("Domains", "domains", (x) => (Array.isArray(x) ? x.join(" ") : str(x)))
      break
    case "content.update":
      sentence = say("{who} changed the content {on}{failed}.")
      break
    case "content.delete":
      sentence = say("{who} deleted the content {on}{failed}.")
      break
    case "content.prefixes":
      sentence = say("{who} set {n} own prefixes of {on}{failed}.", { n: str(d.count) })
      used.push("count")
      take("Added", "added", (x) => (Array.isArray(x) ? x.join(" ") : str(x)))
      take("Removed", "removed", (x) => (Array.isArray(x) ? x.join(" ") : str(x)))
      break
    case "content.refresh":
      sentence = say("{who} refreshed the contents from their sources{failed}.")
      break
    case "system.update":
      sentence =
        str(d.outcome) === "requested"
          ? say("prisma-web was asked to update from {from} to {version}{failed}.", { from: str(d.from), version: str(d.version) })
          : say("prisma-web updated from {from} to {version} ({outcome}){failed}.", { from: str(d.from), version: str(d.version), outcome: str(d.outcome) })
      used.push("from", "version", "outcome")
      take("Why", "reason")
      take("Asked by", "by")
      break
    default:
      if (e.action.startsWith("router.system.")) {
        const text = SYSTEM[e.action.slice("router.system.".length)]
        sentence = text ? say(text) : say("{who}: {action} on {on}{failed}.", { action: e.action })
        take("Past the router's refusal", "force", (x) => (x ? t("yes") : ""))
        take("Connection", "connection_lost", (x) => (x ? t("lost while it acted") : ""))
        take("The router's check", "apply_failed", (x) => (x ? t("failed") : ""))
      } else if (e.action.startsWith("box.")) {
        // What the router recorded by itself, not through prisma-web.
        sentence = say("On the router {on}, {account} did: {what}.", { account: str(d.account) || t("an account"), what: str(d.text) || e.action.slice(4) })
        used.push("text", "account")
        take("Revision", "revision")
      } else {
        sentence = e.target ? say("{who}: {action} on {on}{failed}.", { action: e.action }) : say("{who}: {action}{failed}.", { action: e.action })
      }
  }

  // An edit recorded as {field: {from, to}} is shown as its before and after by the dialog.
  for (const [k, v] of Object.entries(d)) {
    if (v && typeof v === "object" && "from" in (v as object) && "to" in (v as object)) used.push(k)
  }
  if (!e.success) {
    take("Error", "error")
  }
  used.push("diff", "diagnostics")
  return { sentence, facts: facts.map(([k, v]) => [k, str(v)] as [string, string]).filter(([, v]) => v), used }
}

/** The fields the description did not say, for the "everything recorded" part. */
export function leftover(details: Record<string, unknown>, used: string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(details ?? {}).filter(([k, v]) => !used.includes(k) && v !== null && v !== "" && v !== undefined))
}

/** The `{field: {from, to}}` changes of an edit. */
export function changesOf(details: Record<string, unknown>): [string, { from: unknown; to: unknown }][] {
  return Object.entries(details ?? {}).filter(([, v]) => v && typeof v === "object" && "from" in (v as object) && "to" in (v as object)) as [
    string,
    { from: unknown; to: unknown },
  ][]
}
