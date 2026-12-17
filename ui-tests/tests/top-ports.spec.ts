import { expect, test } from "@playwright/test"

import { linesRouterId, routerId } from "./helpers"

// The subscribers using the most CGNAT ports (#128).

test("the CGNAT page ranks the subscribers using the most ports, and asks for more", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/cgnat`)
  const card = page.locator("[data-top-ports]")
  await expect(card).toContainText("subscribers hold port blocks")
  const rows = card.locator("[data-top-subscriber]")
  await expect(rows).toHaveCount(10)
  await expect(rows.first()).toContainText("100.64.0.1")
  await expect(rows.first()).toContainText("12 refused")
  await expect(rows.first()).toHaveAttribute("data-fill", "high")
  await card.getByRole("radio", { name: "25" }).click()
  await expect(rows).toHaveCount(25)
})

test("the router's dashboard shows the ranking too, and an old router does not", async ({ page }) => {
  await page.goto(`/routers/${routerId()}`)
  await expect(page.locator("[data-top-ports] [data-top-subscriber]").first()).toBeVisible()
  await page.goto(`/routers/${linesRouterId()}`)
  await expect(page.getByText("Recent activity")).toBeVisible()
  await expect(page.locator("[data-top-ports]")).toHaveCount(0)
})
