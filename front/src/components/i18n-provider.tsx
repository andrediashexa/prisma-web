"use client"

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react"

import { setDateLocale } from "@/lib/format"
import { intlOf, pickLocale, translate, type Locale, type Vars } from "@/lib/i18n"

const KEY = "prisma-web.locale"

type I18n = { locale: Locale; setLocale: (l: Locale) => void; t: (text: string, vars?: Vars) => string }

const Ctx = createContext<I18n>({ locale: "en", setLocale: () => {}, t: (text, vars) => translate("en", text, vars) })

/**
 * The interface's language (#122): chosen in the header or on the sign-in page, kept in this
 * browser; at first the browser's own, else English. Dates follow it; the router's words and
 * what prisma-web records stay as they are.
 */
export function I18nProvider({ children }: { children: React.ReactNode }) {
  // English on the server and on the first render, so the two agree; the choice follows at once.
  const [locale, setState] = useState<Locale>("en")
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the browser's choice is only known here
    setState(pickLocale(localStorage.getItem(KEY), navigator.languages ?? [navigator.language]))
  }, [])
  useEffect(() => {
    document.documentElement.lang = intlOf(locale)
  }, [locale])
  setDateLocale(intlOf(locale))
  const setLocale = useCallback((l: Locale) => {
    localStorage.setItem(KEY, l)
    setState(l)
  }, [])
  const value = useMemo<I18n>(() => ({ locale, setLocale, t: (text, vars) => translate(locale, text, vars) }), [locale, setLocale])
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

/** The translator of the chosen language (`t(text, vars)`), and the language itself. */
export function useT() {
  return useContext(Ctx)
}
