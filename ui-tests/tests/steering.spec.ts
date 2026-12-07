import { expect, test, type Page } from "@playwright/test"

import { routerId } from "./helpers"

// Steering by prefix and DSCP (Prisma 0.157.4, #109) on the main mock, which seeds traffic from lan0
// steered by two rules: BRANCH-NET over tun1 (good, so steering) and VOICE over tun2 (demoted, so
// fallen back).

async function discard(page: Page) {
  await page.getByRole("button", { name: "Discard all" }).click()
  await expect(page.locator("[data-staged]")).toHaveCount(0)
}

test("each rule as the box says it steers: steering, or fallen back with the tunnel's reason", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/tunnels`)
  const card = page.locator("[data-steering]")
  await expect(card.locator('[data-steering-interface="lan0"]')).toBeVisible()
  const net = card.locator('[data-steering-rule="BRANCH-NET"]')
  await expect(net).toHaveAttribute("data-state", "steering")
  await expect(net).toContainText("10.20.0.0/16, any DSCP")
  await expect(net).toContainText("tun1")
  const voice = card.locator('[data-steering-rule="VOICE"]')
  await expect(voice).toHaveAttribute("data-state", "fallen back")
  await expect(voice).toContainText("any destination, DSCP ef")
  await expect(voice.locator("[data-steering-reason]")).toContainText(/tun2 demoted: latency 9\d\.\d ms over 60 ms/)
})

test("a rule is staged as lines and refused as the box's commit check refuses it", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/tunnels`)
  const card = page.locator("[data-steering]")
  await card.locator("[data-add-steering-rule]").click()
  const dialog = page.locator("[data-steering-dialog]")
  const problem = dialog.locator("[data-steering-problem]")
  await dialog.getByLabel("Name").fill("WEB")
  await expect(problem).toHaveText("a rule matches a destination, a DSCP or both")
  await dialog.getByLabel("DSCP").fill("46")
  await expect(problem).toHaveText("rule VOICE already matches this")
  await dialog.getByLabel("DSCP").fill("af41")
  await dialog.getByLabel("Destination prefix").fill("192.168.10.0/25")
  await expect(dialog.getByText(/inside 192.168.10.0\/24, connected on lan0/).first()).toBeVisible()
  await dialog.getByLabel("Destination prefix").fill("198.51.100.128/25")
  await dialog.getByRole("combobox", { name: "Via" }).click()
  await page.getByRole("option", { name: /^tun0/ }).click()
  await dialog.getByRole("button", { name: "Add to the changes" }).click()
  await expect(dialog).toBeHidden()
  const staged = page.locator("[data-staged]")
  await expect(staged).toContainText("match destination 198.51.100.128/25 ; match dscp af41 ; via tun0")
  await discard(page)

  await card.getByRole("button", { name: "Remove rule VOICE" }).click()
  await expect(staged).toContainText("no rule VOICE")
  await discard(page)
})
