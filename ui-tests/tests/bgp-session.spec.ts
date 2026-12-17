import { expect, test } from "@playwright/test"

import { routerId } from "./helpers"

// Everything about a BGP session, on click (#118).

test("clicking a session on the BGP page opens everything the router knows about it", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/routing/bgp`)
  const row = page.locator("[data-neighbor]").filter({ hasText: "Established" }).first()
  const peer = (await row.getAttribute("data-neighbor"))!
  await row.getByRole("button", { name: `Session details of ${peer}` }).click()
  const sheet = page.locator(`[data-bgp-session="${peer}"]`)
  await expect(sheet).toBeVisible()
  await expect(sheet.locator('[data-fact="State"]')).toContainText("Established, up for")
  await expect(sheet.locator('[data-fact="Hold time / keepalive"]')).toContainText("180 s / 60 s")
  await expect(sheet.locator('[data-fact="Remote end"]')).toContainText(peer)
  await expect(sheet.locator('[data-message="Keepalives"]')).toBeVisible()
  await expect(sheet.locator("[data-family]").first()).toContainText("accepted")
  await expect(sheet.locator('[data-bgp-section="capabilities"]')).toContainText("4 Byte AS")
  await expect(sheet.locator('[data-bgp-section="config"]')).toContainText(`neighbor ${peer} remote-as`)
  await sheet.locator("[data-bgp-raw] summary").click()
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
