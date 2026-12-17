import { expect, test } from "@playwright/test"

import { routerId } from "./helpers"

// Recent activity: what exactly was done, on click (#119).

test("an entry of Recent activity opens what was done: the sentence, the facts and the diff", async ({ page }) => {
  const R = `/api/routers/${routerId()}`
  const mark = `ui activity ${Date.now() % 100000}`
  const c = await (await page.request.post(`${R}/config/candidates`)).json()
  const C = `${R}/config/candidates/${c.candidate_id}`
  expect((await page.request.post(`${C}/edit`, { data: { path: ["interface lan0"], lines: [`description ${mark}`] } })).ok()).toBeTruthy()
  const res = await page.request.post(`${C}/commit`, { data: { comment: "ui: what was done", confirmed_minutes: 0, acknowledge_diverge: true } })
  expect(res.ok(), await res.text()).toBeTruthy()

  await page.goto(`/routers/${routerId()}`)
  const first = page.locator("[data-activity]").first()
  await expect(first).toContainText("applied a change to")
  await first.getByRole("button").click()
  const dialog = page.getByRole("dialog")
  await expect(dialog.locator("[data-audit-sentence]")).toContainText(/applied a change to \S+\./)
  await expect(dialog.locator('[data-audit-fact="Who"]')).not.toContainText("—")
  await expect(dialog.locator('[data-audit-fact="Result"]')).toContainText("done")
  await expect(dialog.locator('[data-audit-fact="Comment"]')).toContainText("ui: what was done")
  await expect(dialog.locator("[data-audit-diff]")).toContainText(`description ${mark}`)
})

test("the change log's expanded row says the same", async ({ page }) => {
  await page.goto("/audit")
  await page.getByRole("row").filter({ has: page.getByText("commit", { exact: true }) }).first().click()
  await expect(page.locator("[data-audit-entry] [data-audit-sentence]").first()).toContainText("applied a change to")
})
