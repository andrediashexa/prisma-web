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

// Since #170 the main action is the kit's black (light on the dark theme), and green marks a state
// or the place you are: the active tab is underlined in it.
const WHITE = [255, 255, 255]
for (const colorScheme of ["light", "dark"] as const) {
  test(`the sign-in button is the kit's black, or light on it (${colorScheme})`, async ({ browser }) => {
    const context = await browser.newContext({ baseURL: test.info().project.use.baseURL, storageState: { cookies: [], origins: [] }, colorScheme })
    const page = await context.newPage()
    await page.goto("/login")
    const button = page.getByRole("button", { name: "Sign in", exact: true })
    if (colorScheme === "light") {
      near(await rgb(page, await style(button, "background-color")), BLACK)
      near(await rgb(page, await style(button, "color")), WHITE)
    } else {
      near(await rgb(page, await style(button, "color")), BLACK)
    }
    // Beside the form, the kit's black with its symbol (wide screens).
    near(await rgb(page, await style(page.locator("main aside"), "background-color")), BLACK)
    await context.close()
  })

  test(`the active router tab is underlined in Prisma's green, the menu on the kit's black in the dark (${colorScheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme })
    await page.goto("/")
    await page.locator("[data-sidebar=sidebar] a[href^='/routers/']").first().click()
    const tab = page.getByRole("navigation", { name: "Router sections" }).locator('a[aria-current="page"]')
    near(await rgb(page, await style(tab, "border-bottom-color")), GREEN)
    if (colorScheme === "dark") near(await rgb(page, await style(page.locator("[data-slot=sidebar-inner]").first(), "background-color")), BLACK)
  })
}

test("green text on the light theme is the deeper ink, readable on white", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" })
  await page.goto("/")
  const ink = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--primary-ink").trim())
  near(await rgb(page, ink), INK)
})
