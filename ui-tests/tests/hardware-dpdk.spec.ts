import { expect, test } from "@playwright/test"

import { routerId } from "./helpers"

// A card forwarding without DPDK (Prisma 0.163.0, #177): the box's warning, and the card marked.

test("the Hardware card shows the box's warning and marks a card held through Linux's driver", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/interfaces`)
  const card = page.locator("[data-slot=card]").filter({ has: page.getByText("Hardware", { exact: true }) })
  await expect(card.locator("[data-hardware-warning]")).toContainText("eno1: NOT LOADED BY DPDK")
  const row = card.getByRole("row").filter({ hasText: "eno1" })
  await expect(row.locator("[data-without-dpdk]")).toHaveText("without DPDK")
  await expect(row).toContainText("tg3")
  // A card DPDK drives is not marked.
  await expect(card.getByRole("row").filter({ hasText: "wan0" }).locator("[data-without-dpdk]")).toHaveCount(0)
})
