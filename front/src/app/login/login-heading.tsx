"use client"

import { useT } from "@/components/i18n-provider"
import { LanguageSelect } from "@/components/language-select"

/** The sign-in page's line, in the chosen language, and the language picker (#122). */
export function LoginHeading() {
  const { t } = useT()
  return <p className="text-muted-foreground text-sm">{t("Sign in to manage the router")}</p>
}

export { LanguageSelect }
