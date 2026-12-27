import { expect, test } from "@playwright/test"

// The MPLS page (Prisma 0.162.1 and 0.162.2, prismarouting #740 and #741; #164).
import { linesRouterId, routerId } from "./helpers"

test("Routing > MPLS says a silent ldpd is LDP not configured, and lists no tunnel", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/routing/mpls`)
  await expect(page.locator('[data-mpls-ldp="silent"]')).toContainText("LDP is not configured")
  await expect(page.locator("[data-mpls-labels]")).toContainText("No label.")
  await expect(page.locator("[data-mpls-rsvp]")).toContainText("No RSVP-TE tunnel.")
})

test("a router before 0.162.1 gets a note, not an error", async ({ page }) => {
  await page.goto(`/routers/${linesRouterId()}/routing/mpls`)
  await expect(page.locator("[data-mpls-unavailable]")).toContainText("Prisma 0.162.1")
})

test("the MPLS page is in the routing pages", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/routing`)
  await page.getByRole("link", { name: "MPLS", exact: true }).first().click()
  await expect(page).toHaveURL(/\/routing\/mpls$/)
})
