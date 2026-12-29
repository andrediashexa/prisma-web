import { expect, test } from "@playwright/test"

import { routerId } from "./helpers"

// Charts beyond 24 hours and a range typed by hand (#176): the stored history, read from the
// router's dashboard. The test router was registered at the start of the run, and its box's day of
// history was stored within a minute or two.

test("the traffic chart reads a week from the stored history, and a range typed by hand", async ({ page }) => {
  test.setTimeout(90_000)
  await page.goto(`/routers/${routerId()}`)
  const chart = page.locator("[data-traffic-chart]")
  const period = chart.getByRole("combobox", { name: "Period" })
  await expect(period).toHaveText("1 h")

  await period.click()
  await page.getByRole("option", { name: "7 d" }).click()
  await expect(period).toHaveAttribute("data-time-range", "10080")
  await expect(chart.locator("[data-step]")).toContainText("a point every 56 min", { timeout: 60_000 })
  await expect(chart.locator(".recharts-area").first()).toBeVisible()

  // A range by hand: a backwards one is refused in the dialog, a good one is applied.
  await period.click()
  await page.getByRole("option", { name: "Custom range…" }).click()
  const dialog = page.getByRole("dialog", { name: "Custom range" })
  const pad = (n: number) => String(n).padStart(2, "0")
  const local = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
  const now = Date.now()
  await dialog.getByLabel("From").fill(local(new Date(now - 2 * 3_600_000)))
  await dialog.getByLabel("To").fill(local(new Date(now - 30 * 3_600_000)))
  await dialog.getByRole("button", { name: "Apply" }).click()
  await expect(dialog).toContainText("The start must be before the end")
  await dialog.getByLabel("From").fill(local(new Date(now - 30 * 3_600_000)))
  await dialog.getByLabel("To").fill(local(new Date(now - 2 * 3_600_000)))
  await dialog.getByRole("button", { name: "Apply" }).click()
  await expect(dialog).toHaveCount(0)
  await expect(period).toHaveAttribute("data-time-range", "custom")
  await expect(period).toContainText("–")
  await expect(chart.locator(".recharts-area").first()).toBeVisible()
  await expect(chart.locator("[data-step]")).toContainText("a point every 10 min")
})

test("the CGNAT chart reads 30 days from the stored hours, and offers a year", async ({ page }) => {
  await page.goto(`/routers/${routerId()}`)
  const chart = page.locator("[data-cgnat-chart]")
  const period = chart.getByRole("combobox", { name: "Period" })
  await period.click()
  await expect(page.getByRole("option", { name: "1 y" })).toBeVisible()
  await page.getByRole("option", { name: "30 d" }).click()
  await expect(period).toHaveAttribute("data-time-range", "43200")
  await expect(chart.locator(".recharts-area").first()).toBeVisible({ timeout: 60_000 })
})
