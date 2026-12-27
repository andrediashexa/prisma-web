"use client"

import { useState } from "react"
import useSWR from "swr"
import { toast } from "sonner"
import { CopyIcon, KeyRoundIcon, Loader2Icon, TriangleAlertIcon } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { useT } from "@/components/i18n-provider"
import { api, errorMessage, fetcher } from "@/lib/api"
import { ROLE_LABEL, type Role, type SsoProviderView, type SsoView } from "@/lib/types"

const ROLES: Role[] = ["viewer", "operator", "admin"]

/** Single sign-on with Microsoft and Google (#161): prisma-web's address and each provider. */
export function SsoSettings() {
  const { t } = useT()
  const { data, mutate } = useSWR<SsoView>("/sso", fetcher)
  // What the administrator typed; null until they type, showing the stored address.
  const [typed, setTyped] = useState<string | null>(null)
  const url = typed ?? data?.public_url ?? ""
  const setUrl = setTyped
  const [saving, setSaving] = useState(false)

  async function saveUrl() {
    setSaving(true)
    try {
      await mutate(await api.put<SsoView>("/sso", { public_url: url }), { revalidate: false })
      setTyped(null)
      toast.success(t("Address saved"))
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card className="mt-6" data-sso-settings>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <KeyRoundIcon className="size-4" /> {t("Single sign-on")}
        </CardTitle>
        <CardDescription>
          {t("Users sign in with their Microsoft or Google account (OpenID Connect). An account signs in as the user it was linked to, or the user with its email; see docs/sso.md for registering the application.")}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        {!!data?.simulated.length && (
          <p className="flex items-center gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-800 dark:text-amber-200">
            <TriangleAlertIcon className="size-4 shrink-0" />
            {t("This stack points {providers} at the simulated provider, for the tests: it signs in whoever is typed.", {
              providers: data.simulated.map((p) => (p === "google" ? "Google" : "Microsoft")).join(", "),
            })}
          </p>
        )}
        <Field>
          <FieldLabel htmlFor="sso-public-url">{t("Address of prisma-web")}</FieldLabel>
          <div className="flex flex-wrap gap-2">
            <Input
              id="sso-public-url"
              className="max-w-md"
              placeholder="https://prisma.example.com"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
            <Button type="button" variant="outline" onClick={() => setUrl(window.location.origin)}>
              {t("Use this page's address")}
            </Button>
            <Button type="button" onClick={saveUrl} disabled={saving || !data || url === data.public_url}>
              {saving && <Loader2Icon className="animate-spin" />}
              {t("Save")}
            </Button>
          </div>
          <FieldDescription>{t("How users reach this page; the redirect URIs to register are made from it.")}</FieldDescription>
        </Field>
        <div className="grid gap-4 lg:grid-cols-2">
          {data?.providers.map((p) => (
            <ProviderForm key={p.provider} p={p} onSaved={(v) => mutate(v, { revalidate: false })} />
          ))}
        </div>
      </CardContent>
    </Card>
  )
}

function ProviderForm({ p, onSaved }: { p: SsoProviderView; onSaved: (v: SsoView) => void }) {
  const { t } = useT()
  const [enabled, setEnabled] = useState(p.enabled)
  const [clientId, setClientId] = useState(p.client_id)
  const [secret, setSecret] = useState("")
  const [tenant, setTenant] = useState(p.tenant)
  const [domains, setDomains] = useState(p.allowed_domains.join(", "))
  const [autoCreate, setAutoCreate] = useState(p.auto_create)
  const [role, setRole] = useState<Role>(p.default_role)
  const [saving, setSaving] = useState(false)
  const ms = p.provider === "microsoft"

  async function save() {
    setSaving(true)
    try {
      const v = await api.put<SsoView>(`/sso/${p.provider}`, {
        enabled,
        client_id: clientId,
        client_secret: secret || undefined,
        tenant,
        allowed_domains: domains.split(/[\s,;]+/).filter(Boolean),
        auto_create: autoCreate,
        default_role: role,
      })
      setSecret("")
      onSaved(v)
      toast.success(t("{provider} sign-in saved", { provider: p.label }))
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex flex-col gap-4 rounded-lg border p-4" data-sso-provider={p.provider}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-medium">{p.label}</h3>
        {p.offered ? <Badge>{t("on the sign-in page")}</Badge> : <Badge variant="outline">{t("off")}</Badge>}
      </div>
      <FieldGroup>
        <Field orientation="horizontal">
          <Switch id={`sso-${p.provider}-enabled`} checked={enabled} onCheckedChange={setEnabled} />
          <FieldLabel htmlFor={`sso-${p.provider}-enabled`}>{t("Turned on")}</FieldLabel>
        </Field>
        <Field>
          <FieldLabel htmlFor={`sso-${p.provider}-client`}>{ms ? t("Application (client) ID") : t("Client ID")}</FieldLabel>
          <Input id={`sso-${p.provider}-client`} value={clientId} onChange={(e) => setClientId(e.target.value)} autoComplete="off" />
        </Field>
        <Field>
          <FieldLabel htmlFor={`sso-${p.provider}-secret`}>{ms ? t("Client secret (value)") : t("Client secret")}</FieldLabel>
          <Input
            id={`sso-${p.provider}-secret`}
            type="password"
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            placeholder={p.has_secret ? t("Stored; type to replace it") : ""}
            autoComplete="new-password"
          />
        </Field>
        {ms && (
          <Field>
            <FieldLabel htmlFor="sso-microsoft-tenant">{t("Directory (tenant) ID or domain")}</FieldLabel>
            <Input id="sso-microsoft-tenant" value={tenant} onChange={(e) => setTenant(e.target.value)} placeholder="00000000-0000-0000-0000-000000000000" />
            <FieldDescription>{t("Only this organization's accounts sign in; common is refused.")}</FieldDescription>
          </Field>
        )}
        <Field>
          <FieldLabel htmlFor={`sso-${p.provider}-domains`}>{t("Allowed domains")}</FieldLabel>
          <Input id={`sso-${p.provider}-domains`} value={domains} onChange={(e) => setDomains(e.target.value)} placeholder="example.com" />
          <FieldDescription>
            {ms
              ? t("Empty accepts any account of the tenant that matches a user.")
              : t("Empty accepts any Google account that matches a user; set, only the Google Workspace accounts of these domains.")}
          </FieldDescription>
        </Field>
        <Field orientation="horizontal">
          <Switch id={`sso-${p.provider}-create`} checked={autoCreate} onCheckedChange={setAutoCreate} />
          <FieldLabel htmlFor={`sso-${p.provider}-create`}>{t("Create a user for a new account from an allowed domain")}</FieldLabel>
        </Field>
        {autoCreate && (
          <Field>
            <FieldLabel>{t("Role of a new user")}</FieldLabel>
            <Select value={role} onValueChange={(v) => setRole(v as Role)}>
              <SelectTrigger className="w-48" aria-label={t("Role of a new user")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ROLES.map((r) => (
                  <SelectItem key={r} value={r}>
                    {t(ROLE_LABEL[r])}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        )}
        <Field>
          <FieldLabel>{t("Redirect URI to register")}</FieldLabel>
          {p.redirect_uri ? (
            <div className="flex items-center gap-2">
              <code className="bg-muted truncate rounded px-2 py-1 text-xs" data-redirect-uri>
                {p.redirect_uri}
              </code>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t("Copy")}
                onClick={() => navigator.clipboard?.writeText(p.redirect_uri ?? "").then(() => toast.success(t("Copied")))}
              >
                <CopyIcon />
              </Button>
            </div>
          ) : (
            <FieldDescription>{t("Set the address of prisma-web first.")}</FieldDescription>
          )}
          <FieldDescription>
            {ms ? t("In Microsoft Entra ID: App registrations, Authentication, platform Web.") : t("In Google Cloud: Credentials, OAuth client ID, Web application.")}
          </FieldDescription>
        </Field>
      </FieldGroup>
      <div>
        <Button type="button" onClick={save} disabled={saving}>
          {saving && <Loader2Icon className="animate-spin" />}
          {t("Save {provider}", { provider: p.label })}
        </Button>
      </div>
    </div>
  )
}
