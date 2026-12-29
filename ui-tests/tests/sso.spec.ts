import { expect, test, type APIRequestContext } from "@playwright/test"

// Single sign-on with Google and Microsoft (#161), against the simulated provider (sso-mock):
// configured on its own page under Administration (#175), offered on the sign-in page, and a refusal said there.

type Sso = { public_url: string; providers: { provider: string; client_id: string; tenant: string }[]; simulated: string[] }

async function restore(api: APIRequestContext, before: Sso) {
  for (const p of before.providers) {
    await api.put(`/api/sso/${p.provider}`, { data: { enabled: false, client_id: p.client_id, tenant: p.tenant } })
  }
  await api.put("/api/sso", { data: { public_url: before.public_url } })
}

test("Google is turned on from Administration > Single sign-on, and a user signs in with it from the sign-in page", async ({ page, browser, baseURL }) => {
  const before: Sso = await (await page.request.get("/api/sso")).json()
  expect(before.simulated, "the stack points Google at the simulated provider (SSO_GOOGLE_ISSUER)").toContain("google")
  // From nothing: no address, Google off, so the screen does every step.
  await restore(page.request, { ...before, public_url: "" })
  const sfx = Date.now().toString(36)
  const email = `ui-sso-${sfx}@example.com`
  const made = await page.request.post("/api/users", { data: { username: `ui-sso-${sfx}`, password: "ui-sso-password-123", role: "viewer", email } })
  expect(made.ok()).toBeTruthy()
  const userId = (await made.json()).id
  try {
    // Its own page, reached from the sidebar (#175); Users no longer carries it.
    await page.goto("/users")
    await expect(page.locator("[data-sso-settings]")).toHaveCount(0)
    await page.getByRole("link", { name: "Single sign-on" }).click()
    await expect(page).toHaveURL(/\/settings\/sso$/)
    await expect(page.getByRole("heading", { name: "Single sign-on" })).toBeVisible()
    const card = page.locator("[data-sso-settings]")
    await expect(card).toContainText("simulated provider")
    await card.getByLabel("Address of prisma-web").fill(baseURL ?? "")
    await card.getByRole("button", { name: "Save", exact: true }).click()
    await expect(page.getByText("Address saved")).toBeVisible()
    const google = card.locator('[data-sso-provider="google"]')
    await expect(google.locator("[data-redirect-uri]")).toHaveText(`${baseURL}/api/auth/sso/google/callback`)
    await google.getByLabel("Client ID").fill("mock-google-client")
    await google.getByLabel("Client secret").fill("mock-google-secret")
    await google.getByRole("switch", { name: "Turned on" }).click()
    await google.getByRole("button", { name: "Save Google" }).click()
    await expect(google.getByText("on the sign-in page")).toBeVisible()
    await expect(google.getByLabel("Client secret")).toHaveValue("")
    await expect(google.getByLabel("Client secret")).toHaveAttribute("placeholder", "Stored; type to replace it")

    const ctx = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } })
    const anon = await ctx.newPage()
    await anon.goto("/login?next=/users")
    await expect(anon.getByRole("link", { name: "Sign in with Microsoft" })).toHaveCount(0)
    await anon.getByRole("link", { name: "Sign in with Google" }).click()
    await expect(anon.getByRole("heading", { name: "Simulated Google sign-in" })).toBeVisible()
    await anon.getByLabel("Email", { exact: true }).fill(email)
    await anon.getByRole("button", { name: "Sign in" }).click()
    // Back with a session (SameSite=Strict, carried by the page's own navigation), where it was asked.
    await anon.waitForURL(/\/users$/)
    const me = await (await anon.request.get("/api/auth/me")).json()
    expect(me.username).toBe(`ui-sso-${sfx}`)

    // Cancelled at the provider: the sign-in page says so.
    const ctx2 = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } })
    const other = await ctx2.newPage()
    await other.goto("/login")
    await other.getByRole("link", { name: "Sign in with Google" }).click()
    await other.getByRole("button", { name: "Cancel" }).click()
    await other.waitForURL(/\/login\?sso_error=denied/)
    await expect(other.getByText("The sign-in was cancelled at the provider.")).toBeVisible()
    await ctx.close()
    await ctx2.close()

    // The user it signed in as is linked to Google, on Users.
    await page.goto("/users")
    const row = page.getByRole("row").filter({ hasText: `ui-sso-${sfx}` })
    await expect(row).toContainText(email)
    await expect(row.locator('[data-sso-linked="google"]')).toBeVisible()
  } finally {
    await restore(page.request, before)
    await page.request.delete(`/api/users/${userId}`)
  }
})
