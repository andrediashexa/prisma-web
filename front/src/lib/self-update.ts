import { tx } from "./i18n.ts"
/**
 * prisma-web's own update (#103): the releases newer than the one installed, what an update
 * request needs, and its phases as the updater writes them. Pure, so the unit tests load it.
 */

export type Phase = "requested" | "verifying" | "refused" | "backing_up" | "pulling" | "replacing" | "checking" | "done" | "rolling_back" | "rolled_back" | "failed"

export interface Step {
  phase: Phase
  at: string
  message: string
}

export interface UpdateStatus {
  id: string
  version: string
  from: string
  user: string
  steps: Step[]
}

export interface ReleaseInfo {
  tag: string
  name: string
  published_at: string
  prerelease: boolean
  body: string
  url: string
}

export interface Releases {
  installed: string
  reachable: boolean
  error?: string
  releases: ReleaseInfo[]
  checked_seconds_ago: number
}

export const PHASE_LABEL: Record<Phase, string> = {
  requested: tx("Requested"),
  verifying: tx("Checking the release and its signatures"),
  refused: tx("Refused"),
  backing_up: tx("Backing up the database"),
  pulling: tx("Pulling the images"),
  replacing: tx("Replacing back and front"),
  checking: tx("Waiting for the new version to answer"),
  done: tx("Done"),
  rolling_back: tx("Rolling back"),
  rolled_back: tx("Rolled back"),
  failed: tx("Failed"),
}

/** The phases an update goes through when nothing goes wrong, in order. */
export const PHASES: Phase[] = ["requested", "verifying", "backing_up", "pulling", "replacing", "checking", "done"]

export const DOWNTIME = tx("The web interface and its API are down for about a minute while back and front are replaced. The routers are not touched.")

const TERMINAL: Phase[] = ["refused", "done", "rolled_back", "failed"]
export const isTerminal = (p?: Phase) => !!p && TERMINAL.includes(p)
export const lastPhase = (s?: { steps: Step[] } | null) => s?.steps[s.steps.length - 1]?.phase
/** An update that did not end well: refused, rolled back or failed, with its reason. */
export const outcomeFailed = (p?: Phase) => p === "refused" || p === "rolled_back" || p === "failed"

/** A minor (X.Y.0) is a release; a patch is published as a pre-release (CONTRIBUTING.md 5). */
export function releaseKind(tag: string): "minor" | "patch" {
  return /^\d+\.\d+\.0$/.test(tag) ? "minor" : "patch"
}

/** Why the request cannot be sent yet, or null: the version typed again and the password. */
export function requestError(version: string, typed: string, password: string): string | null {
  if (typed.trim() !== version) return `type ${version} to confirm`
  if (!password) return "your password"
  return null
}

/** The steps with the one at `index` (the event's id) set: a reconnect resends from an index, and nothing is counted twice. */
export function putStep(have: Step[], index: number, step: Step): Step[] {
  if (index > have.length) return have
  const out = have.slice()
  out[index] = step
  return out
}

/** The version a health answer says, its suffix aside. */
export const sameVersion = (a: string, b: string) => a.split(/[-+]/)[0] === b.split(/[-+]/)[0]
