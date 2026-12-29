"use client"

import { useRouter, useSearchParams } from "next/navigation"
import { useState } from "react"
import { EyeIcon, EyeOffIcon, Loader2Icon, LockIcon, UserIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { api, errorMessage } from "@/lib/api"
import { useT } from "@/components/i18n-provider"

import { SsoButtons } from "./sso-buttons"

export function LoginForm() {
  const { t } = useT()
  const router = useRouter()
  const params = useSearchParams()
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [shown, setShown] = useState(false)

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    setPending(true)
    setError(null)
    try {
      await api.post("/auth/login", {
        username: form.get("username"),
        password: form.get("password"),
      })
      const next = params.get("next")
      // Only accept internal paths to avoid an open redirect.
      router.replace(next?.startsWith("/") && !next.startsWith("//") ? next : "/")
    } catch (err) {
      setError(errorMessage(err))
      setPending(false)
    }
  }

  return (
    <div>
      <form onSubmit={onSubmit}>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="username">{t("Username")}</FieldLabel>
            <div className="relative">
              <UserIcon className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2" />
              <Input id="username" name="username" autoComplete="username" autoFocus required className="h-10 pl-9" />
            </div>
          </Field>
          <Field>
            <FieldLabel htmlFor="password">{t("Password")}</FieldLabel>
            <div className="relative">
              <LockIcon className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2" />
              <Input
                id="password"
                name="password"
                type={shown ? "text" : "password"}
                autoComplete="current-password"
                required
                className="h-10 pr-10 pl-9"
              />
              <button
                type="button"
                onClick={() => setShown((v) => !v)}
                aria-label={shown ? t("Hide password") : t("Show password")}
                aria-pressed={shown}
                data-password-toggle
                className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 absolute top-1/2 right-1.5 flex size-7 -translate-y-1/2 items-center justify-center rounded-md outline-none focus-visible:ring-3"
              >
                {shown ? <EyeOffIcon className="size-4" /> : <EyeIcon className="size-4" />}
              </button>
            </div>
          </Field>
          {error && <FieldError>{error}</FieldError>}
          <Button type="submit" size="lg" disabled={pending} className="mt-2 h-10 w-full">
            {pending && <Loader2Icon className="animate-spin" />}
            {t("Sign in")}
          </Button>
        </FieldGroup>
      </form>
      <SsoButtons />
    </div>
  )
}
