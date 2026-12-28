import { expect, test } from "@playwright/test"

// The FlowSpec page (Prisma 0.162.4 and 0.162.5, prismarouting #730; #165).
import { linesRouterId, routerId } from "./helpers"

test("Routing > FlowSpec lists no rule while no peer is accepted", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/routing/flowspec`)
  await expect(page.locator('[data-flowspec="none"]')).toContainText("No FlowSpec rule.")
})

test("a router before 0.162.4 gets a note, not an error", async ({ page }) => {
  await page.goto(`/routers/${linesRouterId()}/routing/flowspec`)
  await expect(page.locator("[data-flowspec-unavailable]")).toContainText("Prisma 0.162.4")
})
