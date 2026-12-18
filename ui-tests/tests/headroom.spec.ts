import { expect, test } from "@playwright/test"

import { linesRouterId, routerId } from "./helpers"

// show system load through the API (Prisma 0.158.11, prismarouting #671, #116), said plainly (#135).

test("the router's load card measures the capacity when asked, and says plainly how much room is left", async ({ page }) => {
  await page.goto(`/routers/${routerId()}`)
  const headroom = page.locator("[data-headroom]")
  await expect(headroom).toContainText("It measures for 2 s when you ask")
  await expect(headroom.locator("[data-headroom-limit]")).toHaveCount(0)
  await headroom.getByRole("button", { name: "Measure now" }).click()
  await expect(headroom.locator("[data-headroom-verdict]")).toHaveAttribute("data-headroom-verdict", /ok|watch|near/)
  await expect(headroom.locator("[data-headroom-share]")).toHaveText(/^\d+(–\d+)?%$/)
  await expect(headroom.locator("[data-headroom-fits]")).toContainText(/fits at least [\d.]+× today's traffic/)
  // The mock's card loses packets, so the workers' room comes with a word on the card.
  await expect(headroom.locator("[data-headroom-verdict]")).toHaveAttribute("data-headroom-verdict", "watch")
  await expect(headroom.locator("[data-headroom-limit]")).toContainText("a card is dropping packets")
  await expect(headroom.locator('[data-headroom-figure="now"]')).toContainText(/thousand packets\/s/)
  await expect(headroom.locator('[data-headroom-figure="busiest"]')).toContainText(/worker \d+/)
  await expect(headroom.locator('[data-headroom-figure="reference"]')).toContainText("130–190 thousand packets/s")
  await expect(headroom.locator("[data-headroom-worker]").first()).toBeVisible()
  // Its card loses packets in the mock: said as a limit at the card.
  await expect(headroom.locator('[data-headroom-card="wan0"]')).toContainText("a limit at the card, not the workers")
  // The router's own figure, a floor on what a worker carries - never "more" - under details.
  await headroom.getByText("Technical details").click()
  await expect(headroom.locator("[data-headroom-floor]")).toHaveAttribute("data-known", "true")
  await expect(headroom.locator("[data-headroom-floor]")).toContainText("a worker carries at least")
  await expect(headroom).not.toContainText(/\d\.\d{4,} s/)
  await expect(headroom.getByRole("button", { name: "Measure again" })).toBeVisible()
})

test("a router before 0.158.11 offers no headroom", async ({ page }) => {
  await page.goto(`/routers/${linesRouterId()}`)
  await expect(page.getByText("Memory").first()).toBeVisible()
  await expect(page.locator("[data-headroom]")).toHaveCount(0)
})
