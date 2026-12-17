import { expect, test } from "@playwright/test"

import { linesRouterId, routerId } from "./helpers"

// show interface drops through the API (Prisma 0.158.10, prismarouting #670, #115).

test("the Interfaces tab says why each interface dropped, and what no counter explains", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/interfaces`)
  const card = page.locator("[data-interface-drops]")
  await expect(card).toContainText("Why packets were dropped")
  const wan0 = card.locator('[data-drops-interface="wan0"]')
  await expect(wan0.locator("[data-drops-summary]")).toContainText("of received")
  await expect(wan0.locator("[data-drops-summary]")).toContainText("no counter explains")
  await expect(wan0.locator('[data-drop-reason="bpa-out2in"]')).toContainText("aimed at a block nobody holds")
  await expect(wan0.locator('[data-drop-reason="ethernet-input"]')).toHaveAttribute("data-verdict", "look")
  await expect(wan0.locator('[data-drop-reason="ethernet-input"]')).toContainText("worth a look")
  await expect(wan0.locator("[data-drop-unexplained]")).toBeVisible()
  await expect(card.locator('[data-drops-interface="lan0"] [data-drops-summary]')).toContainText("its own")
  await expect(card.locator("[data-drops-elsewhere]")).toContainText("multicast nobody listens to")
  await expect(card.getByText("2 interfaces worth a look")).toBeVisible()
})

test("a router before 0.158.10 shows no drops card", async ({ page }) => {
  await page.goto(`/routers/${linesRouterId()}/interfaces`)
  await expect(page.getByRole("button", { name: "Edit lan0", exact: true })).toBeVisible()
  await expect(page.locator("[data-interface-drops]")).toHaveCount(0)
})
