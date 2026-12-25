import { expect, test, type APIRequestContext, type Page } from "@playwright/test"

import { routerId } from "./helpers"

// The rings of the dataplane card (Prisma 0.161.12, #154), and the save they need to survive a
// boot (Prisma 0.161.13, #155).

const revisions = async (api: APIRequestContext) => (await (await api.get(`/api/routers/${routerId()}/config/revisions`)).json()).revisions.length as number

/** Puts the mock back on the revision before `made` commits. */
async function rollBack(api: APIRequestContext, made: number) {
  if (made <= 0) return
  const R = `/api/routers/${routerId()}/config`
  const c = await (await api.post(`${R}/candidates`, { data: { from_revision: made } })).json()
  const res = await api.post(`${R}/candidates/${c.candidate_id}/commit`, { data: { comment: "ui tests: undo", acknowledge_remap: true } })
  if (!res.ok()) throw new Error(`undo failed: ${res.status()} ${await res.text()}`)
}

async function reviewAndApply(page: Page, staged: number) {
  await page.getByRole("button", { name: `Review and apply (${staged})` }).click()
  const review = page.getByRole("dialog")
  await expect(review.getByRole("heading", { name: "What changes" })).toBeVisible()
  await expect(review.getByText(/\+\s+rx-ring 2048/)).toBeVisible()
  const confirmed = review.getByRole("switch", { name: "Commit confirmed" })
  if ((await confirmed.getAttribute("aria-checked")) === "true") await confirmed.click()
  await review.getByRole("button", { name: "Apply", exact: true }).click()
  await expect(review).toBeHidden()
}

test("a ring is staged from the card, committed, and the router asks for a save for boot", async ({ page }) => {
  const before = await revisions(page.request)
  try {
    await page.goto(`/routers/${routerId()}/interfaces`)
    const card = page.locator("[data-card-rings]")
    await expect(card).toContainText("card's default")
    await card.getByLabel("Receive ring (RX)").fill("2048")
    await card.getByRole("button", { name: "Stage" }).first().click()
    await expect(page.getByText("rx-ring 2048", { exact: true })).toBeVisible()
    await expect(page.getByText(/once saved for boot/)).toBeVisible()
    await reviewAndApply(page, 1)
    // A boot replays the saved file: the commit is followed by the offer to save (#155).
    await expect(page.getByText("Save it for boot, or the next boot loses it")).toBeVisible()
    await expect(page.getByRole("button", { name: "Save for boot" })).toBeVisible()
    // The card reads the ring from the running configuration now.
    await expect(card.locator(".font-mono", { hasText: "2048" }).first()).toBeVisible()
  } finally {
    await rollBack(page.request, (await revisions(page.request)) - before)
  }
})
