import { expect, test, type Locator, type Page } from "@playwright/test"

// Prisma's palette (#167): green #33CC33 with the kit's black on it, the black as the dark base.
// Colours are compared as drawn (sRGB through a canvas): the built CSS may write them as lab().
const GREEN = [51, 204, 51]
const BLACK = [8, 11, 10]
const INK = [26, 122, 26]

async function rgb(page: Page, css: string): Promise<number[]> {
  return page.evaluate((c) => {
    const ctx = document.createElement("canvas").getContext("2d")!
    ctx.fillStyle = c
    ctx.fillRect(0, 0, 1, 1)
    return Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3))
  }, css)
}

const style = (l: Locator, prop: string) => l.evaluate((e, p) => getComputedStyle(e).getPropertyValue(p), prop)

function near(got: number[], want: number[]) {
  expect(got.every((v, i) => Math.abs(v - want[i]) <= 3), `${got} ≈ ${want}`).toBe(true)
}

for (const colorScheme of ["light", "dark"] as const) {
  test(`the sign-in button is Prisma's green with black text (${colorScheme})`, async ({ browser }) => {
    const context = await browser.newContext({ baseURL: test.info().project.use.baseURL, storageState: { cookies: [], origins: [] }, colorScheme })
    const page = await context.newPage()
    await page.goto("/login")
    const button = page.getByRole("button", { name: "Sign in", exact: true })
    near(await rgb(page, await style(button, "background-color")), GREEN)
    near(await rgb(page, await style(button, "color")), BLACK)
    if (colorScheme === "dark") near(await rgb(page, await style(page.locator("body"), "background-color")), BLACK)
    await context.close()
  })
}

test("green text on the light theme is the deeper ink, readable on white", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" })
  await page.goto("/")
  const ink = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--primary-ink").trim())
  near(await rgb(page, ink), INK)
})
