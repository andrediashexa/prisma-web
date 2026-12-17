import { expect, test } from "@playwright/test"

import { linesRouterId, routerId } from "./helpers"

// commit at and system reboot at (Prisma 0.159.0, prismarouting #666, #117).

const clearAll = (page: import("@playwright/test").Page) => page.request.post(`/api/routers/${routerId()}/clear`, { data: { target: "schedule_all" } })

test("a change is scheduled from the review, listed on the overview and cancelled there", async ({ page }) => {
  await clearAll(page)
  try {
    await page.goto(`/routers/${routerId()}/interfaces`)
    await page.getByRole("button", { name: "Edit lan0", exact: true }).click()
    const form = page.getByRole("dialog")
    await form.getByLabel("Description").fill("ui scheduled")
    await form.getByRole("button", { name: "Add to the changes" }).click()
    await page.getByRole("button", { name: "Review and apply (1)" }).click()
    const dialog = page.getByRole("dialog")
    await expect(dialog.getByText("passed")).toBeVisible()
    await dialog.getByRole("switch", { name: "Apply later" }).click()
    await expect(dialog.getByRole("switch", { name: "Commit confirmed" })).toBeDisabled()
    await dialog.getByLabel("Apply at").fill("25:00")
    await expect(dialog.getByText("25:00 is not a time")).toBeVisible()
    await expect(dialog.getByRole("button", { name: /^Schedule/ })).toBeDisabled()
    await dialog.getByLabel("Apply at").fill("in 3 hours")
    await dialog.getByRole("button", { name: "Schedule for in 3 hours" }).click()
    await expect(dialog).toBeHidden()
    await expect(page.getByText("Scheduled: commit scheduled for")).toBeVisible()

    await page.goto(`/routers/${routerId()}`)
    const card = page.locator("[data-schedule]")
    const row = card.locator('[data-schedule-row="commit"]')
    await expect(row).toHaveAttribute("data-scheduled", "true")
    await expect(row).toContainText(/The staged change is applied .* \(in (2 h 59 min|3 h)\)/)
    await row.getByRole("button", { name: "Cancel the change" }).click()
    // Nothing waits any more: the overview shows the card only while something does.
    await expect(card).toHaveCount(0)
  } finally {
    await clearAll(page)
  }
})

test("a reboot is scheduled from the System page and cancelled there", async ({ page }) => {
  await clearAll(page)
  const name = ((await (await page.request.get("/api/routers")).json()) as { id: string; name: string }[]).find((r) => r.id === routerId())!.name
  try {
    await page.goto(`/routers/${routerId()}/system`)
    const card = page.locator("[data-schedule]")
    await expect(card.locator('[data-schedule-row="reboot"]')).toContainText("No reboot is scheduled.")
    await page.getByRole("button", { name: "Reboot at…" }).click()
    const dialog = page.getByRole("dialog")
    await dialog.getByLabel(`Type ${name} to confirm`).fill(name)
    await dialog.getByLabel("When").fill("tomorrow 03:00")
    await dialog.getByRole("button", { name: "Reboot at a moment" }).click()
    await expect(dialog).toBeHidden()
    const row = card.locator('[data-schedule-row="reboot"]')
    await expect(row).toHaveAttribute("data-scheduled", "true")
    await expect(row).toContainText("The router reboots")
    await row.getByRole("button", { name: "Cancel the reboot" }).click()
    await expect(row).toHaveAttribute("data-scheduled", "false")
  } finally {
    await clearAll(page)
  }
})

test("a router before 0.159.0 offers no schedule", async ({ page }) => {
  await page.goto(`/routers/${linesRouterId()}/interfaces`)
  await page.getByRole("button", { name: "Edit lan0", exact: true }).click()
  const form = page.getByRole("dialog")
  await form.getByLabel("Description").fill("ui not scheduled")
  await form.getByRole("button", { name: "Add to the changes" }).click()
  await page.getByRole("button", { name: "Review and apply (1)" }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByText("passed")).toBeVisible()
  await expect(dialog.getByRole("switch", { name: "Commit confirmed" })).toBeVisible()
  await expect(dialog.getByRole("switch", { name: "Apply later" })).toHaveCount(0)
  await dialog.getByRole("button", { name: /Discard|Back/ }).click()
  await page.goto(`/routers/${linesRouterId()}`)
  await expect(page.locator("[data-schedule]")).toHaveCount(0)
})
