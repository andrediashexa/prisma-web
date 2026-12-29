import { expect, test } from "@playwright/test"

// The Segments page (Prisma 0.163.3, prismarouting #758; #178): layer-2 segments over VXLAN.
import { linesRouterId, routerId, undoLastCommit } from "./helpers"

test("Routing > Segments says when no segment is configured", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/routing/segments`)
  await expect(page.locator('[data-segments="0"]')).toContainText("No segment is configured.")
  await expect(page.locator('[data-segments="0"]')).toContainText("VXLAN does not encrypt")
})

test("a segment shows its ports and far ends, what is not in the dataplane, and the MACs heard", async ({ page }) => {
  const R = `/api/routers/${routerId()}/config`
  const c = await (await page.request.post(`${R}/candidates`)).json()
  const edit = await page.request.post(`${R}/candidates/${c.candidate_id}/edit`, {
    data: { path: ["segment ui-l2"], lines: ["vni 4200", "source 192.0.2.1", "remote 198.51.100.2", "interface lan0", "interface ui-nope0"] },
  })
  expect(edit.ok()).toBeTruthy()
  const commit = await page.request.post(`${R}/candidates/${c.candidate_id}/commit`, {
    data: { comment: "ui tests: a segment", acknowledge_diverge: true, acknowledge_remap: true },
  })
  expect(commit.ok(), await commit.text()).toBeTruthy()
  try {
    await page.goto(`/routers/${routerId()}/routing/segments`)
    const card = page.locator('[data-segment="ui-l2"]')
    await expect(card).toContainText("VNI 4200")
    await expect(card).toHaveAttribute("data-segment-whole", "no")
    await expect(card.locator("[data-segment-warning]")).toContainText("ui-nope0")
    await expect(card.locator("[data-segment-ports]")).toContainText("lan0")
    await expect(card.locator("[data-segment-remotes]")).toContainText("198.51.100.2")
    await expect(card).toContainText("50 bytes more")
    await card.locator("[data-show-macs]").click()
    const macs = card.locator('[data-segment-macs="ui-l2"]')
    await expect(macs.locator('[data-mac-behind="port"]')).toContainText("lan0")
    await expect(macs.locator('[data-mac-behind="remote"]')).toContainText("198.51.100.2")
  } finally {
    await undoLastCommit(page.request)
  }
})

test("a router before 0.163.3 gets a note, not an error", async ({ page }) => {
  await page.goto(`/routers/${linesRouterId()}/routing/segments`)
  await expect(page.locator("[data-segments-unavailable]")).toContainText("Prisma 0.163.3")
})
