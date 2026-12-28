"use client"

import { useT } from "@/components/i18n-provider"
import { LanguageSelect } from "@/components/language-select"

/** The sign-in page's heading, in the chosen language, and the language picker (#122, #170). */
export function LoginHeading() {
  const { t } = useT()
  return (
    <>
      <p className="text-xl font-semibold">{t("Sign in")}</p>
      <p className="text-muted-foreground text-sm">{t("Sign in to manage the router")}</p>
    </>
  )
}

/** The line beside the form, on the kit's black (#170). */
export function LoginTagline() {
  const { t } = useT()
  return <p className="max-w-md text-2xl leading-snug font-medium">{t("Management for the Prisma routers of your network.")}</p>
}

export { LanguageSelect }
