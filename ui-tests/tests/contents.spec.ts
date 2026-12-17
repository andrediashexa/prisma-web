import { expect, test } from "@playwright/test"

import { routerId } from "./helpers"

// Whose content an address is (#130).

test("the catalog, a lookup and an operator's content tagging the BGP peers", async ({ page }) => {
  const sfx = Math.random().toString(36).slice(2, 7)
  const made = await (await page.request.post("/api/contents", { data: { name: `UI cache ${sfx}`, color: "#22aa55" } })).json()
  try {
    // The mock's peers are in 203.0.113.0/24 and 2001:db8::/32.
    await page.request.put(`/api/contents/${made.id}/manual`, { data: { prefixes: ["203.0.113.0/24", "2001:db8::/32"] } })

    await page.goto("/contents")
    const catalog = page.locator("[data-contents]")
    await expect(catalog.locator('[data-content="google"]')).toContainText("Google / YouTube")
    await expect(catalog.locator('[data-content="akamai"]')).toContainText("shared CDN")
    await expect(catalog.locator(`[data-content="UI cache ${sfx}"]`)).toContainText("added here")

    const lookup = page.locator("[data-content-lookup]")
    await lookup.getByLabel("Address to look up").fill("203.0.113.9")
    await lookup.getByRole("button", { name: "Look up" }).click()
    await expect(lookup.locator("[data-lookup-result]")).toContainText(`UI cache ${sfx}`)
    await expect(lookup.locator("[data-lookup-result]")).toContainText("203.0.113.0/24, from the operator")
    await lookup.getByLabel("Address to look up").fill("192.0.2.250")
    await lookup.getByRole("button", { name: "Look up" }).click()
    await expect(lookup).toContainText("192.0.2.250 is in no content of the catalog.")

    // Its prefixes, by source.
    await catalog.getByRole("button", { name: `UI cache ${sfx}`, exact: true }).click()
    const sheet = page.locator(`[data-content-sheet="UI cache ${sfx}"]`)
    await expect(sheet.locator("[data-content-prefixes]")).toContainText("203.0.113.0/24")
    await page.keyboard.press("Escape")

    // The BGP peers carry the tag, and it leads back to the lookup.
    await page.goto(`/routers/${routerId()}/routing/bgp`)
    const tag = page.locator("[data-neighbor] [data-content-tag]").first()
    await expect(tag).toContainText(`UI cache ${sfx}`)
    await tag.click()
    await expect(page).toHaveURL(/\/contents\?address=/)
    await expect(page.locator("[data-lookup-result]")).toContainText(`UI cache ${sfx}`)
  } finally {
    await page.request.delete(`/api/contents/${made.id}`)
  }
})

test("an administrator edits a content's own prefixes from the page", async ({ page }) => {
  const sfx = Math.random().toString(36).slice(2, 7)
  const made = await (await page.request.post("/api/contents", { data: { name: `UI edit ${sfx}` } })).json()
  try {
    await page.goto("/contents")
    const row = page.locator(`[data-content="UI edit ${sfx}"]`)
    await row.getByRole("button", { name: "Own prefixes" }).click()
    await page.getByLabel("Prefixes, one per line").fill("198.51.100.0/24\n# a comment\n2001:db8:77::/48")
    await page.getByRole("button", { name: "Save" }).click()
    await expect(row).toContainText("Manual 2")
    await row.getByRole("switch").click()
    await expect(row.getByRole("switch")).not.toBeChecked()
  } finally {
    await page.request.delete(`/api/contents/${made.id}`)
  }
})
