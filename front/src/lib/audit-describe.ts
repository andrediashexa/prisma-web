/**
 * What exactly was done, for an entry of the change log (#119): one sentence in plain words, and
 * the recorded fields worth reading, labelled. Pure, so the unit tests load it: relative imports
 * only. Whatever an action records that is not described here is still shown by the dialog.
 */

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
  reboot: "rebooted",
  shutdown: "shut down",
  "restart-dataplane": "restarted the dataplane of",
}

/** The sentence and the facts for one entry. */
export function describeEntry(e: DescribedEntry): Description {
  const who = e.username ?? "someone"
  const on = e.target ?? "a router"
  const d = e.details ?? {}
  const failed = e.success ? "" : " (it failed)"
  const facts: [string, unknown][] = []
  const used: string[] = []
  const take = (label: string, key: string, show: (v: unknown) => string = str) => {
    used.push(key)
    if (d[key] !== undefined && d[key] !== null && d[key] !== "" && d[key] !== false) facts.push([label, show(d[key])])
  }
  let sentence: string

  switch (e.action) {
    case "config.commit": {
      const minutes = Number(d.confirmed_minutes ?? 0)
      sentence = `${who} applied a change to ${on}${minutes > 0 ? `, to be confirmed within ${minutes} min` : ""}${failed}.`
      take("Revision", "revision")
      take("Comment", "comment")
      used.push("confirmed_minutes")
      const acks = (d.acknowledged ?? {}) as Record<string, boolean>
      const said = Object.entries(acks).filter(([, v]) => v).map(([k]) => k)
      used.push("acknowledged")
      if (said.length) facts.push(["Acknowledged", said.join(", ")])
      take("Running configuration had moved", "stale", (v) => (v ? "yes: the change was not applied" : ""))
      break
    }
    case "config.commit_scheduled":
      sentence = `${who} scheduled a change on ${on} for ${str(d.at)}${failed}.`
      take("When", "at")
      take("Comment", "comment")
      take("The router said", "output")
      used.push("revision", "confirmed_minutes", "acknowledged")
      break
    case "config.confirm":
      sentence = `${who} confirmed the pending change on ${on}${failed}.`
      take("Revision", "revision")
      break
    case "config.save":
      sentence = `${who} saved the running configuration of ${on}, so the next boot loads it${failed}.`
      take("The router said", "output")
      break
    case "router.command":
      sentence = `${who} ran ${code(d.command)} on ${on}${failed}.`
      used.push("command")
      break
    case "router.clear":
      sentence = `${who} cleared ${code(d.command) || str(d.target)} on ${on}${failed}.`
      used.push("command", "target")
      take("What", "name")
      take("BGP clear", "bgp")
      break
    case "router.translation":
      sentence = `${who} looked up who used ${str(d.public_address)} port ${str(d.port)} on ${on}${failed}.`
      used.push("public_address", "port")
      break
    case "router.system.reboot_scheduled":
      sentence = `${who} scheduled a reboot of ${on} for ${str(d.at)}${failed}.`
      take("When", "at")
      take("The router said", "output")
      break
    case "router.system.upgrade":
      sentence = `${who} upgraded ${on} to ${str(d.version)}${failed}.`
      used.push("version")
      break
    case "router.system.upgrade-check":
      sentence = `${who} looked for a newer Prisma for ${on}${failed}.`
      break
    case "router.ipsec_pki.import":
      sentence = `${who} imported the ${str(d.kind) || "certificate"} ${str(d.name)} into ${on}${failed}.`
      used.push("kind", "name")
      take("SHA-256", "sha256")
      break
    case "router.ipsec_pki.delete":
      sentence = `${who} removed ${str(d.name)} from the certificate store of ${on}${failed}.`
      used.push("name")
      break
    case "router.log_watch":
      sentence = `${who} watched the CGNAT log of ${on} live${failed}.`
      break
    case "router.pppoe-history":
      sentence = `${who} searched the PPPoE history of ${on}${failed}.`
      break
    case "router.create":
      sentence = `${who} added the router ${on}${failed}.`
      take("API address", "api_url")
      take("TLS profile", "tls_profile")
      take("TLS server name", "tls_server_name")
      break
    case "router.update":
      sentence = `${who} changed the router ${on}${failed}.`
      break
    case "router.delete":
      sentence = `${who} removed the router ${on}${failed}.`
      take("API address", "api_url")
      break
    case "user.create":
      sentence = `${who} created the user ${on}${d.role ? ` as ${str(d.role)}` : ""}${failed}.`
      used.push("role")
      break
    case "user.update":
      sentence = `${who} changed the user ${on}${failed}.`
      break
    case "user.delete":
      sentence = `${who} deleted the user ${on}${failed}.`
      take("Role", "role")
      break
    case "user.bootstrap":
      sentence = `The first administrator, ${on}, was created.`
      break
    case "user.access.grant":
    case "user.access.revoke":
      sentence = `${who} changed what ${on} may do on a router: ${str(d.before)} → ${str(d.after)}${failed}.`
      used.push("before", "after")
      break
    case "auth.login":
      sentence = e.success ? `${who} signed in.` : `A sign-in as ${e.target ?? who} was refused.`
      take("Browser", "user_agent")
      take("Session until", "expires_at")
      take("Why", "reason")
      break
    case "auth.login_blocked":
      sentence = `Signing in as ${e.target ?? who} was blocked after too many attempts.`
      take("Why", "reason")
      break
    case "auth.logout":
      sentence = `${who} signed out.`
      break
    case "auth.password_change":
      sentence = `${who} changed a password${e.target && e.target !== e.username ? ` (${e.target}'s)` : ""}${failed}.`
      break
    case "system.update":
      sentence = `prisma-web ${str(d.outcome) === "requested" ? "was asked to update" : "updated"} from ${str(d.from)} to ${str(d.version)}${str(d.outcome) && str(d.outcome) !== "requested" ? ` (${str(d.outcome)})` : ""}${failed}.`
      used.push("from", "version", "outcome")
      take("Why", "reason")
      take("Asked by", "by")
      break
    default:
      if (e.action.startsWith("router.system.")) {
        const verb = SYSTEM[e.action.slice("router.system.".length)]
        sentence = verb ? `${who} ${verb} ${on}${failed}.` : `${who}: ${e.action} on ${on}${failed}.`
        take("Past the router's refusal", "force", (v) => (v ? "yes" : ""))
        take("Connection", "connection_lost", (v) => (v ? "lost while it acted" : ""))
        take("The router's check", "apply_failed", (v) => (v ? "failed" : ""))
      } else if (e.action.startsWith("box.")) {
        // What the router recorded by itself, not through prisma-web.
        sentence = `On the router ${on}, ${str(d.account) || "an account"} did: ${str(d.text) || e.action.slice(4)}.`
        used.push("text", "account")
        take("Revision", "revision")
      } else {
        sentence = `${who}: ${e.action}${e.target ? ` on ${e.target}` : ""}${failed}.`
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
