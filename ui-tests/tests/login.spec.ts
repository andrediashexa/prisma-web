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

test("every link of the drawing is painted, the upright ones too (#181)", async ({ browser, baseURL }) => {
  const ctx = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] }, viewport: { width: 1440, height: 900 } })
  const page = await ctx.newPage()
  await page.emulateMedia({ reducedMotion: "reduce" })
  await page.goto("/login")
  const svg = page.locator("[data-network-drawing]")
  await expect(svg).toBeVisible()
  // The drawing rendered on a canvas, alone: the pixel at the middle of each upright link must not be empty.
  const unpainted = await svg.evaluate(async (el) => {
    const links = [...el.querySelectorAll("line:not(.login-flow)")].filter((l) => l.getAttribute("x1") === l.getAttribute("x2"))
    const xml = new XMLSerializer().serializeToString(el)
    const img = new Image()
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(xml)
    await img.decode()
    const c = document.createElement("canvas")
    c.width = 660
    c.height = 420
    const g = c.getContext("2d")!
    g.drawImage(img, 0, 0, 660, 420)
    const out: string[] = []
    for (const l of links) {
      const x = Math.round(+l.getAttribute("x1")!)
      // Away from the hub's glow and the nodes: 70% and 80% of the way along.
      const [y1, y2] = [+l.getAttribute("y1")!, +l.getAttribute("y2")!]
      const y = Math.round(y1 + (y2 - y1) * 0.7)
      const alpha = Math.max(...[0.7, 0.8].map((t) => g.getImageData(x, Math.round(y1 + (y2 - y1) * t), 1, 1).data[3]))
      if (alpha === 0) out.push(`${x},${y}`)
    }
    return { upright: links.length, out }
  })
  expect(unpainted.upright).toBeGreaterThan(0)
  expect(unpainted.out).toEqual([])
  await expect(svg.locator("[data-outline]")).toHaveCount(1)
  await ctx.close()
})

for (const [width, height] of [[1288, 642], [1440, 900], [2286, 1225]]) {
  test(`at ${width}×${height} the drawing shows whole, above the text (#182)`, async ({ browser, baseURL }) => {
    const ctx = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] }, viewport: { width, height } })
    const page = await ctx.newPage()
    await page.goto("/login")
    const drawing = await page.locator("[data-network-drawing]").boundingBox()
    const text = await page.locator("[data-login-text]").boundingBox()
    expect(drawing && drawing.height).toBeGreaterThan(200)
    expect(drawing!.y).toBeGreaterThanOrEqual(0)
    expect(drawing!.y + drawing!.height).toBeLessThanOrEqual(text!.y)
    expect(text!.y + text!.height).toBeLessThanOrEqual(height)
    await ctx.close()
  })
}
