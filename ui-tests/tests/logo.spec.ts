import { expect, test } from "@playwright/test"

// Prisma's official mark (#166): the kit's symbol, signature and favicon, positive on light, negative on dark.

// Since #170 the sidebar carries the signature, and the symbol alone once folded to icons.
test("the sidebar shows the official signature, positive on the light theme", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" })
  await page.goto("/")
  const sidebar = page.locator("[data-sidebar=sidebar]")
  const logo = sidebar.locator('[data-prisma-logo="horizontal"] img:visible')
  await expect(logo).toHaveCount(1)
  await expect(logo).toHaveAttribute("src", /prisma-horizontal-positive\./)
})

test("the sidebar's signature is the negative one on the dark theme, and the symbol once folded", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" })
  await page.goto("/")
  const sidebar = page.locator("[data-sidebar=sidebar]")
  await expect(sidebar.locator('[data-prisma-logo="horizontal"] img:visible')).toHaveAttribute("src", /prisma-horizontal-negative\./)
  await page.getByRole("button", { name: "Toggle Sidebar" }).first().click()
  await expect(sidebar.locator('[data-prisma-logo="symbol"] img:visible')).toHaveAttribute("src", /prisma-symbol-negative\./)
})

test("the sign-in page shows the official signature, and the favicon is the kit's", async ({ browser }) => {
  const context = await browser.newContext({ baseURL: test.info().project.use.baseURL, storageState: { cookies: [], origins: [] }, colorScheme: "light" })
  const page = await context.newPage()
  await page.goto("/login")
  await expect(page.locator('[data-prisma-logo="horizontal"] img:visible')).toHaveAttribute("src", /prisma-horizontal-positive\./)
  const ico = await page.request.get("/favicon.ico")
  expect(ico.ok()).toBe(true)
  expect((await ico.body()).length).toBe(16958)
  await context.close()
})

test("the favicon follows the system's light or dark mode (#167)", async ({ page }) => {
  await page.goto("/login")
  const light = page.locator('link[rel="icon"][media="(prefers-color-scheme: light)"]')
  const dark = page.locator('link[rel="icon"][media="(prefers-color-scheme: dark)"]')
  await expect(light.first()).toHaveAttribute("href", /icon-light-32\.png/)
  await expect(dark.first()).toHaveAttribute("href", /icon-dark-32\.png/)
  await expect(page.locator('link[rel="icon"][href*=".ico"]')).toHaveCount(0)
  const svg = await page.request.get("/brand/icon.svg")
  expect(svg.headers()["content-type"]).toContain("image/svg+xml")
  expect(await svg.text()).toContain("prefers-color-scheme: dark")
  for (const href of ["/brand/icon-light-32.png", "/brand/icon-dark-32.png"]) {
    const r = await page.request.get(href)
    expect(r.ok() && r.headers()["content-type"]).toContain("image/png")
  }
})
