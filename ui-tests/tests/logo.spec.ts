import { expect, test } from "@playwright/test"

// Prisma's official mark (#166): the kit's symbol, signature and favicon, positive on light, negative on dark.

test("the sidebar shows the official symbol, positive on the light theme", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" })
  await page.goto("/")
  const logo = page.locator('[data-prisma-logo="symbol"] img:visible')
  await expect(logo).toHaveCount(1)
  await expect(logo).toHaveAttribute("src", /prisma-symbol\./)
})

test("the sidebar's symbol is the negative one on the dark theme", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" })
  await page.goto("/")
  await expect(page.locator('[data-prisma-logo="symbol"] img:visible')).toHaveAttribute("src", /prisma-symbol-negative\./)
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
