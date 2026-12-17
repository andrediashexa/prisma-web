import { expect, test } from "@playwright/test"

// The Routers page's latency (#120): the ping to the router on the badge; the API's round trip,
// the status read and the call that answered last in its title (#112).

test("an online router's badge shows its ping, and its title the API and the status read", async ({ page }) => {
  await page.goto("/routers")
  const badge = page.locator("[data-latency]").first()
  await expect(badge).toHaveText(/^online · \d+(\.\d+)? ms$/)
  await expect(badge).toHaveAttribute(
    "title",
    /^Ping \d+(\.\d+)? ms\. The API answers in \d+ ms; the status read took \d+ ms; (GetVersion|GetSystem|GetSessionsSummary) answered last\.$/,
  )
})
