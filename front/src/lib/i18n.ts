/**
 * The interface in English, Portuguese and Spanish (#122). The English text is the key: a string
 * the dictionaries do not have yet shows in English, never as a key. `{name}` in a text is
 * replaced by `vars.name`. Pure, so the unit tests load it: relative imports only.
 */
import { es } from "./locales/es.ts"
import { pt } from "./locales/pt.ts"

export type Locale = "en" | "pt" | "es"

export const LOCALES: { code: Locale; label: string; intl: string }[] = [
  { code: "en", label: "English", intl: "en-US" },
  { code: "pt", label: "Português", intl: "pt-BR" },
  { code: "es", label: "Español", intl: "es" },
]

export const DICTIONARIES: Record<Exclude<Locale, "en">, Record<string, string>> = { pt, es }

export type Vars = Record<string, string | number | null | undefined>

/** `text` in `locale`, its `{placeholders}` filled from `vars`. */
export function translate(locale: Locale, text: string, vars?: Vars): string {
  const found = locale === "en" ? text : (DICTIONARIES[locale][text] ?? text)
  return vars ? found.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k] ?? "") : m)) : found
}

/** The locale to start with: the one chosen before, else the browser's first we have, else English. */
export function pickLocale(saved: string | null | undefined, languages: readonly string[]): Locale {
  if (saved && LOCALES.some((l) => l.code === saved)) return saved as Locale
  for (const lang of languages) {
    const base = lang.toLowerCase().split("-")[0]
    if (LOCALES.some((l) => l.code === base)) return base as Locale
  }
  return "en"
}

/** The Intl tag for dates and numbers in `locale`. */
export const intlOf = (locale: Locale) => LOCALES.find((l) => l.code === locale)?.intl ?? "en-US"

/** Marks a text to translate where it is defined as data (a menu's labels); `t()` translates it where shown. */
export const tx = <T extends string>(text: T): T => text
