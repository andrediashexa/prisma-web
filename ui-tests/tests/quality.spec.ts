import { expect, test, type Page } from "@playwright/test"

import { routerId } from "./helpers"

// A tunnel's path quality (Prisma 0.156.16, #105) on the main mock, which reports 0.156.16 or newer and
// measures tun0 by STAMP (good), tun1 by ICMP (no threshold) and tun2 by STAMP over a congested
// WAN (demoted past its 60 ms).

// The review's Discard drops its candidate and keeps the list: "Discard all" empties it.
async function discard(page: Page) {
  await page.getByRole("button", { name: "Discard all" }).click()
  await expect(page.locator("[data-staged]")).toHaveCount(0)
}

test("the measured paths: a table like show quality, and a demoted path says why and what it did", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/tunnels`)
  const table = page.locator("[data-quality-table]")
  await expect(table.locator('[data-quality-row="tun0"] [data-quality-state]')).toHaveText("good")
  await expect(table.locator('[data-quality-row="tun1"]')).toContainText("ICMP")
  await expect(table.locator('[data-quality-row="tun2"] [data-quality-state]')).toHaveText("DEMOTED")

  const good = page.locator('[data-quality="tun0"]')
  await expect(good).toContainText("STAMP to 172.16.255.2")
  await expect(good).toContainText("loss 5%, latency 60 ms, jitter 30 ms; hold 5 s, hysteresis 20%")
  await expect(good.locator("[data-quality-each-way]")).toContainText("out: loss 0%")
  await expect(page.locator('[data-quality="tun1"] [data-quality-each-way="none"]')).toHaveText("no one-way figure: ICMP gives the round trip only")
  await expect(page.locator('[data-quality="tun1"]')).toContainText("no threshold: measured, never demoted")

  const bad = page.locator('[data-quality="tun2"]')
  await expect(bad.locator("[data-quality-reason]")).toHaveText(/^latency 9\d\.\d ms over 60 ms$/)
  await expect(bad.locator("[data-quality-routes]")).toContainText("local-preference 99")
  await expect(bad.locator("[data-quality-routes]")).toContainText("prepended 1x, community 65535:0")
})

test("the tunnel form takes the statements and refuses what the box refuses", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/tunnels`)
  await page.locator('[data-tunnel="tun0"]').getByRole("button", { name: "Edit" }).click()
  const dialog = page.locator("[data-tunnel-dialog]")
  const fields = dialog.locator("[data-quality-fields]")
  await expect(fields).toContainText("STAMP (RFC 8762), round trip and each direction")
  await expect(fields.getByLabel("Probe destination")).toHaveAttribute("placeholder", "172.16.255.2")
  await fields.getByLabel("Latency threshold (ms)").fill("0")
  await expect(fields.getByText("1 to 60000 (ms)")).toBeVisible()
  await expect(dialog.getByRole("button", { name: "Add to the changes" })).toBeDisabled()
  await fields.getByLabel("Latency threshold (ms)").fill("80")
  await fields.getByLabel("Hysteresis (%)").fill("25")
  await dialog.getByRole("button", { name: "Add to the changes" }).click()
  await expect(dialog).toBeHidden()
  const staged = page.locator("[data-staged]")
  await expect(staged).toContainText("quality threshold latency 80")
  await expect(staged).toContainText("quality hysteresis 25")
  await discard(page)

  // A new tunnel on a /24 has no far end to probe: it needs a destination.
  await page.locator("[data-add-tunnel]").click()
  await dialog.getByLabel("Source").fill("203.0.113.10")
  await dialog.getByLabel("Destination", { exact: true }).fill("198.51.100.79")
  await dialog.getByLabel("Addresses").fill("172.16.9.1/24")
  await fields.getByRole("combobox", { name: "Probe" }).click()
  await page.getByRole("option", { name: /^ICMP/ }).click()
  // An empty field shows no error of its own: the footer says what holds the change back.
  await expect(dialog.locator("[data-tunnel-problem]")).toContainText("say where the probes go")
  await expect(fields.locator("[data-quality-never-demoted]")).toBeVisible()
  await fields.getByLabel("Probe destination").fill("172.16.9.2")
  await dialog.getByRole("button", { name: "Add to the changes" }).click()
  await expect(dialog).toBeHidden()
  await expect(staged).toContainText("quality probe icmp destination 172.16.9.2")
  await discard(page)

  // No probe: every statement goes.
  await page.locator('[data-tunnel="tun2"]').getByRole("button", { name: "Edit" }).click()
  await fields.getByRole("combobox", { name: "Probe" }).click()
  await page.getByRole("option", { name: "not measured" }).click()
  await expect(fields).toContainText("removing the probe removes every quality statement")
  await dialog.getByRole("button", { name: "Add to the changes" }).click()
  await expect(staged.filter({ hasText: "no quality" })).toHaveCount(1)
  await discard(page)
})
