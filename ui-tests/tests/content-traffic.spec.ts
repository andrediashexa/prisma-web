import { expect, test } from "@playwright/test"

import { routerId } from "./helpers"

// Traffic by content (Prisma 0.161.0's prefix sets, #141).

test("an administrator turns counting by content on for a router, and the donut shows the shares", async ({ page }) => {
  test.setTimeout(60_000)
  const sfx = Math.random().toString(36).slice(2, 7)
  const R = `/api/routers/${routerId()}/content-traffic`
  const c = await (await page.request.post("/api/contents", { data: { name: `UI traffic ${sfx}`, color: "#22aa55" } })).json()
  try {
    await page.request.put(`/api/contents/${c.id}/manual`, { data: { prefixes: ["198.51.100.0/24"] } })
    await page.request.put(R, { data: { enabled: false } })

    await page.goto(`/routers/${routerId()}`)
    const card = page.locator(`[data-content-traffic="${routerId()}"]`)
    await expect(card.locator("[data-content-traffic-off]")).toContainText("Counting by content is off on this router.")
    await card.getByRole("button", { name: "Count traffic by content" }).click()
    await expect(page.getByText("Counting traffic by content on this router")).toBeVisible()

    // A reading a few seconds later records what each content took.
    await page.waitForTimeout(3000)
    await page.request.put(R, { data: { enabled: true } })
    await page.reload()
    await expect(card.locator("[data-content-donut]")).toBeVisible()
    await expect(card.locator("[data-content-identified]")).toContainText(/B$/)
    // Its own slice from 1% of the traffic up, else among the smaller contents (#173): which one
    // depends on the catalog, so the router's own figures say which to expect.
    const share = await (await page.request.get(`${R}?window=24h`)).json()
    const total = share.rows.reduce((n: number, r: { bytes_in: number }) => n + r.bytes_in, 0)
    const mine = share.rows.find((r: { content_id: string | null }) => r.content_id === c.id)?.bytes_in ?? 0
    expect(mine, "the new content was counted").toBeGreaterThan(0)
    if (mine / total >= 0.01) await expect(card.locator(`[data-content-slice="${c.id}"]`)).toContainText(`UI traffic ${sfx}`)
    else await expect(card.locator('[data-content-slice="rest"]')).toContainText("Smaller contents")
    await expect(card.locator('[data-content-slice="other"]')).toContainText("Other")
    await card.getByRole("radio", { name: "Upload" }).click()
    await expect(card.locator("[data-content-legend]")).toBeVisible()

    // The fleet's on the Contents page.
    await page.goto("/contents")
    await expect(page.locator('[data-content-traffic="fleet"] [data-content-donut]')).toBeVisible()

    // Off again from the card.
    await page.goto(`/routers/${routerId()}`)
    await card.getByRole("switch", { name: "Count traffic by content" }).click()
    await expect(card.locator("[data-content-traffic-off]")).toBeVisible()
  } finally {
    await page.request.put(R, { data: { enabled: false } })
    await page.request.delete(`/api/contents/${c.id}`)
  }
})
