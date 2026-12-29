"use client"

import { PageHeader } from "@/components/page-header"
import { SsoSettings } from "@/components/sso-settings"
import { useT } from "@/components/i18n-provider"

/**
 * Single sign-on (#161), on a page of its own under Administration (#175): it was a card at the
 * foot of Users. A global administrator configures it; the back refuses anyone else.
 */
export default function SsoPage() {
  const { t } = useT()
  return (
    <>
      <PageHeader
        title={t("Single sign-on")}
        description={t("Users sign in with their Microsoft or Google account (OpenID Connect). An account signs in as the user it was linked to, or the user with its email; see docs/sso.md for registering the application.")}
      />
      <SsoSettings />
    </>
  )
}
