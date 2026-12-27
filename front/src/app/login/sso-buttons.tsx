"use client"

import { useSearchParams } from "next/navigation"
import useSWR from "swr"

import { Button } from "@/components/ui/button"
import { FieldError } from "@/components/ui/field"
import { useT } from "@/components/i18n-provider"
import { fetcher } from "@/lib/api"
import { tx } from "@/lib/i18n"
import type { SsoOffered, SsoProvider } from "@/lib/types"

/** Why a single sign-on did not open a session (#161), by the code the back end sends. */
export const SSO_ERRORS: Record<string, string> = {
  denied: tx("The sign-in was cancelled at the provider."),
  expired: tx("The sign-in took too long or was already used. Try again."),
  not_configured: tx("This sign-in is not turned on."),
  unverified: tx("The provider has not verified this account's email."),
  domain: tx("This account's domain is not allowed here."),
  no_account: tx("There is no prisma-web user for this account. Ask an administrator."),
  disabled: tx("This user is disabled."),
  failed: tx("The sign-in with the provider failed. Try again, or ask an administrator to check the change log."),
}

function Logo({ provider }: { provider: SsoProvider }) {
  if (provider === "microsoft") {
    return (
      <svg viewBox="0 0 21 21" className="size-4" aria-hidden>
        <rect x="1" y="1" width="9" height="9" fill="#f25022" />
        <rect x="11" y="1" width="9" height="9" fill="#7fba00" />
        <rect x="1" y="11" width="9" height="9" fill="#00a4ef" />
        <rect x="11" y="11" width="9" height="9" fill="#ffb900" />
      </svg>
    )
  }
  return (
    <svg viewBox="0 0 48 48" className="size-4" aria-hidden>
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  )
}

/** The providers an administrator turned on, under the password form; nothing when none is. */
export function SsoButtons() {
  const { t } = useT()
  const params = useSearchParams()
  const { data } = useSWR<SsoOffered[]>("/auth/sso", fetcher)
  const error = params.get("sso_error")
  const next = params.get("next")
  const query = next?.startsWith("/") && !next.startsWith("//") ? `?next=${encodeURIComponent(next)}` : ""

  if (!data?.length && !error) return null
  return (
    <div className="mt-4 flex flex-col gap-3" data-sso>
      {error && <FieldError>{t(SSO_ERRORS[error] ?? SSO_ERRORS.failed)}</FieldError>}
      {!!data?.length && (
        <>
          <div className="text-muted-foreground flex items-center gap-3 text-xs">
            <span className="bg-border h-px flex-1" />
            {t("or")}
            <span className="bg-border h-px flex-1" />
          </div>
          {data.map((p) => (
            <Button key={p.provider} variant="outline" className="w-full" asChild>
              {/* A full navigation: the back end sends the browser to the provider. */}
              <a href={`/api/auth/sso/${p.provider}/start${query}`}>
                <Logo provider={p.provider} />
                {t("Sign in with {provider}", { provider: p.label })}
              </a>
            </Button>
          ))}
        </>
      )}
    </div>
  )
}
