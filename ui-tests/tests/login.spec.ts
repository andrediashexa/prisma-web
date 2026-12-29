import { expect, test } from "@playwright/test"

// The sign-in page (#170, #179): the form centred, the password shown on request, the brand panel
// decorative and silent about the network.

test("the password can be shown and hidden, and the form signs in", async ({ browser, baseURL }) => {
  const ctx = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } })
  const page = await ctx.newPage()
  await page.goto("/login")
  const password = page.locator("#password")
  await expect(password).toHaveAttribute("type", "password")
  await page.getByRole("button", { name: "Show password" }).click()
  await expect(password).toHaveAttribute("type", "text")
  await page.getByRole("button", { name: "Hide password" }).click()
  await expect(password).toHaveAttribute("type", "password")
  await page.locator("#username").fill(process.env.E2E_USER ?? "")
  await password.fill(process.env.E2E_PASSWORD ?? "")
  await page.getByRole("button", { name: "Sign in", exact: true }).click()
  await expect(page).not.toHaveURL(/\/login/)
  await ctx.close()
})

test("the brand panel is decorative and names no router", async ({ browser, baseURL }) => {
  const ctx = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] }, viewport: { width: 1440, height: 900 } })
  const page = await ctx.newPage()
  await page.goto("/login")
  const panel = page.locator("[data-login-panel]")
  await expect(panel).toHaveAttribute("aria-hidden", "true")
  await expect(panel.locator("[data-network-drawing]")).toBeVisible()
  await expect(panel.locator("[data-login-features] li")).toHaveCount(3)
  // The form is centred in its half.
  const side = await page.locator("[data-login-form-side]").boundingBox()
  const form = await page.locator("form").boundingBox()
  expect(Math.abs(form!.x + form!.width / 2 - (side!.x + side!.width / 2))).toBeLessThan(8)
  await ctx.close()
})
