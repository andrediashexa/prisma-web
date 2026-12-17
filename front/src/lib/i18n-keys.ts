/**
 * The texts the interface marks for translation (#122): every `t("…")` (or `tr`), `tx("…")`, and the
 * labels the change log's descriptions pass to `take("…")` and `say("…")`, in the sources under
 * `src/`. The unit test checks each has its Portuguese and Spanish. Node only (it reads files).
 */
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"

const CALL = /\b(?:t|tr|tx|take|say)\(\s*"((?:[^"\\]|\\.)*)"/g

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f)
    if (statSync(p).isDirectory()) return f === "locales" ? [] : files(p)
    return /\.tsx?$/.test(f) && !/\.test\.ts$/.test(f) && !p.endsWith("i18n-keys.ts") ? [p] : []
  })
}

/** Each marked text, with the first file that marks it. */
export function markedTexts(root: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const f of files(root)) {
    for (const m of readFileSync(f, "utf8").matchAll(CALL)) {
      const text = JSON.parse(`"${m[1]}"`) as string
      if (!out.has(text)) out.set(text, f.slice(root.length + 1))
    }
  }
  return out
}
