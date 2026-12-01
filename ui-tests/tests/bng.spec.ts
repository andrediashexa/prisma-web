import { expect, test } from "@playwright/test"

import { routerId } from "./helpers"

// The BNG's PPPoE sessions (Prisma 0.155.7, #98) on the main mock, which reports 0.156.7.

test("the BNG lists the PPPoE sessions, and a session's detail says how its plan is enforced", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/bng`)
  await expect(page.getByRole("navigation", { name: "BNG" })).toBeVisible()
  const alice = page.locator('[data-pppoe-sessions] tr[data-session="0a1b2c3d4e5f6071"]')
  await expect(alice).toContainText("alice")
  await expect(alice).toContainText("100.64.0.10")
  await expect(alice).toContainText("PD 2001:db8:200::/56")
  await expect(alice).toContainText("300 Mbit/s down, 150 Mbit/s up")
  await expect(page.locator('tr[data-session="0a1b2c3d4e5f6073"]')).toContainText("authenticating")

  await alice.getByRole("button", { name: "Details of alice" }).click()
  const detail = page.locator("[data-session-detail]")
  await expect(detail.locator('[data-shaper="down"]')).toContainText("Download: shaped at 300 Mbit/s")
  await expect(detail.locator('[data-policer="up"]')).toContainText("Upload: policed")
})

test("an operator ends a PPPoE session after saying what it does", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/bng`)
  const bob = page.locator('tr[data-session="0a1b2c3d4e5f6072"]')
  await bob.getByRole("button", { name: /^End bob session/ }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("the CPE dials again")
  await dialog.getByRole("button", { name: "Clear", exact: true }).click()
  await expect(page.getByText("Done: clear pppoe session 0a1b2c3d4e5f6072")).toBeVisible()
})

test("the BNG's status shows the control plane and each RADIUS server's state", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/bng/status`)
  await expect(page.locator("[data-control-plane]")).toHaveText("running")
  await expect(page.locator("[data-pppoe-summary]")).toContainText("2 active, 1 starting")
  await expect(page.locator("[data-pppoe-summary]")).toContainText("download shaper, upload policer")
  await expect(page.locator('[data-radius="192.0.2.11"]')).toContainText("failed")
  await expect(page.getByText("192.0.2.1:3799")).toBeVisible()
})

test("the session trail says who held an address, and its chain is intact", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/bng/history`)
  const form = page.locator("[data-history-form]")
  await form.getByLabel("Address").fill("alice")
  await expect(form.getByText("an IPv4 or IPv6 address")).toBeVisible()
  await expect(form.getByRole("button", { name: "Search" })).toBeDisabled()
  await form.getByLabel("Address").fill("100.64.0.10")
  await form.getByRole("button", { name: "Search" }).click()
  const rows = page.locator("[data-history] tbody tr")
  await expect(rows).toHaveCount(2)
  await expect(rows.nth(0)).toContainText("dave")
  await expect(rows.nth(0)).toContainText("User-Request")
  await expect(rows.nth(1)).toContainText("alice")
  await expect(rows.nth(1)).toHaveAttribute("data-held", "yes")
  await expect(page.locator("[data-trail-verdict]")).toHaveAttribute("data-trail-verdict", "INTACT")
})

test("the sidebar opens the BNG's pages", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/bng/status`)
  await expect(page.getByRole("link", { name: "Session trail" }).first()).toBeVisible()
})
