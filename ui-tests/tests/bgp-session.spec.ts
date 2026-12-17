import { expect, test } from "@playwright/test"

import { routerId } from "./helpers"

// Everything about a BGP session, on click (#118).

test("clicking a session on the BGP page opens it laid out to be read (#118, #127)", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/routing/bgp`)
  const row = page.locator("[data-neighbor]").filter({ hasText: "Established" }).first()
  const peer = (await row.getAttribute("data-neighbor"))!
  await row.getByRole("button", { name: `Session details of ${peer}` }).click()
  const sheet = page.locator(`[data-bgp-session="${peer}"]`)
  await expect(sheet).toBeVisible()
  // The figures that matter first, in plain time.
  await expect(sheet.locator('[data-bgp-stat="up"]')).toContainText(/Up for\s*\d+ (s|min|h|d)/)
  await expect(sheet.locator('[data-bgp-stat="received"]')).not.toContainText("—")
  // Both ends side by side; timers and the last reset in plain words.
  await expect(sheet.locator('[data-fact="Remote end"]')).toContainText(peer)
  await expect(sheet.locator('[data-fact="Hold time / keepalive"]')).toContainText("180 s / 60 s")
  await expect(sheet.locator('[data-fact="Last reset"]')).toContainText(/ago/)
  await expect(sheet.locator('[data-fact="Last reset"]')).not.toContainText(/\d+:\d+:\d+/)
  await expect(sheet.locator("[data-family]").first()).toContainText("Accepted")
  // The exchange, the configuration and the router's words on their own tabs.
  await sheet.getByRole("tab", { name: "Messages and capabilities" }).click()
  await expect(sheet.locator('[data-message="Keepalives"]')).toBeVisible()
  await expect(sheet.locator('[data-capability-group="both"]')).toContainText("4 Byte AS")
  await sheet.getByRole("tab", { name: "Configuration" }).click()
  await expect(sheet.locator('[data-bgp-section="config"]')).toContainText(`neighbor ${peer} remote-as`)
  await sheet.getByRole("tab", { name: "Router output" }).click()
  await expect(sheet.locator("[data-bgp-raw] pre")).toContainText(`BGP neighbor is ${peer}`)
})

test("clicking a session in the BGP widget opens it too", async ({ page }) => {
  await page.goto(`/routers/${routerId()}`)
  const item = page.locator("[data-bgp-widget-peer]").first()
  const peer = (await item.getAttribute("data-bgp-widget-peer"))!
  await item.getByRole("button").click()
  await expect(page.locator(`[data-bgp-session="${peer}"]`)).toContainText(peer)
  await expect(page.locator(`[data-bgp-session="${peer}"] [data-bgp-section]`).first()).toBeVisible()
})
