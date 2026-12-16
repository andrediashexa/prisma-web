import { expect, test } from "@playwright/test"

import { linesRouterId, routerId } from "./helpers"

// The rest of show cgnat (Prisma 0.150.3, #63) on the CGNAT tab.

test("the diagnostics card looks up who used a public address and shows the screens", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/cgnat`)
  const card = page.locator("[data-cgnat-diagnostics]")
  await expect(card).toBeVisible()
  await card.getByLabel("Public address").fill("203.0.113.70")
  await card.getByLabel("Public port").fill("8443")
  await card.getByRole("button", { name: "Who used it" }).click()
  await expect(card.locator('[data-screen="translation"]')).toContainText("100.64.")
  await card.getByLabel("Public address").fill("192.0.2.1")
  await card.getByRole("button", { name: "Who used it" }).click()
  await expect(card.getByRole("alert")).toContainText("not an outside address")
  await card.getByRole("tab", { name: "Top" }).click()
  await expect(card.locator('[data-screen="top"]')).toContainText("100.64.0.1")
  await card.getByRole("tab", { name: "History" }).click()
  await expect(card.locator('[data-screen="history"]')).toContainText("intact")
})

test("a router before 0.150.3 has no diagnostics card", async ({ page }) => {
  await page.goto(`/routers/${linesRouterId()}/cgnat`)
  await expect(page.getByText("Look up subscriber")).toBeVisible()
  await expect(page.locator("[data-cgnat-diagnostics]")).toHaveCount(0)
})

test("the blocks screen shows each worker's free blocks and the one that runs out first (#114)", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/cgnat`)
  const card = page.locator("[data-cgnat-diagnostics]")
  await card.getByRole("tab", { name: "Blocks" }).click()
  const screen = card.locator('[data-screen="blocks"]')
  await expect(screen.locator("th", { hasText: /^Free$/ })).toBeVisible()
  await expect(screen.locator('[data-blocks-row="thread 3"] [data-blocks-free]')).toHaveText("84")
  await expect(screen.locator('[data-blocks-row="thread 3"]')).toHaveAttribute("data-tightest", "true")
  await expect(screen.locator('[data-blocks-row="thread 3"]')).toContainText("runs out first")
  await expect(screen.locator('[data-blocks-row="thread 1"]')).not.toHaveAttribute("data-tightest", "true")
  const warning = screen.locator("[data-blocks-tightest]")
  await expect(warning).toHaveAttribute("data-low", "true")
  await expect(warning).toContainText("thread 3 runs out first: 84 of its 2048 blocks free (4%)")
})
