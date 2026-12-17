import { expect, test } from "@playwright/test"

import { linesRouterId, routerId } from "./helpers"

// show system load through the API (Prisma 0.158.11, prismarouting #671, #116): measured on demand.

test("the router's load card measures the headroom when asked, and names the limit", async ({ page }) => {
  await page.goto(`/routers/${routerId()}`)
  const headroom = page.locator("[data-headroom]")
  await expect(headroom).toContainText("The router measures it over 2 s when asked")
  await expect(headroom.locator("[data-headroom-limit]")).toHaveCount(0)
  await headroom.getByRole("button", { name: "Measure headroom" }).click()
  await expect(headroom.locator("[data-headroom-limit]")).toContainText(/Worker \d+ is the limit: .* in at .*% busy over 2 s\./)
  await expect(headroom.locator("[data-headroom-floor]")).toHaveAttribute("data-known", "true")
  await expect(headroom.locator("[data-headroom-floor]")).toContainText("At least")
  await expect(headroom.locator('[data-headroom-card="wan0"]')).toContainText("before the dataplane saw them")
  await expect(headroom.getByRole("button", { name: "Measure again" })).toBeVisible()
})

test("a router before 0.158.11 offers no headroom", async ({ page }) => {
  await page.goto(`/routers/${linesRouterId()}`)
  await expect(page.getByText("Memory").first()).toBeVisible()
  await expect(page.locator("[data-headroom]")).toHaveCount(0)
})
