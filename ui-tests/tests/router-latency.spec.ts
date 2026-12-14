import { expect, test } from "@playwright/test"

// The Routers page's latency (#112): the round trip on the badge, the status read and the call
// that answered last in its title, so a box's slow GetSystem is not read as a slow link.

test("an online router's badge shows the round trip, and its title the status read and its slowest call", async ({ page }) => {
  await page.goto("/routers")
  const badge = page.locator("[data-latency]").first()
  await expect(badge).toHaveText(/^online · \d+ ms$/)
  await expect(badge).toHaveAttribute("title", /^Round trip \d+ ms\. The status read took \d+ ms; (GetVersion|GetSystem|GetSessionsSummary) answered last\.$/)
})
