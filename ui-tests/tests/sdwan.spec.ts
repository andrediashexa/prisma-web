import { expect, test } from "@playwright/test"

// The SD-WAN map (#108): the simulated branch (prisma-mock-sdwan) registered next to the hub
// (prisma-mock), its tunnels joined to the hub's on the map, each path coloured and labelled, and
// the hub's steering rules on the paths they use (#110).

test("the map joins a branch to its hub; a path shows both ends, its quality and the BGP over it", async ({ page }) => {
  const res = await page.request.post("/api/routers", { data: { name: `ui-branch-${Date.now().toString(36)}`, api_url: "http://prisma-mock-sdwan:50051" } })
  expect(res.ok()).toBeTruthy()
  const branch = (await res.json()) as { id: string; name: string }
  try {
    await page.goto("/sdwan")
    const map = page.locator("[data-sdwan-map]")
    await expect(map.locator(`[data-sdwan-node="${branch.name}"]`)).toHaveAttribute("data-role", "branch")
    await expect(map.locator('[data-role="hub"]').first()).toBeVisible()
    await expect(map.locator('[data-sdwan-edge][data-status="demoted"]').first()).toBeVisible()
    await expect(page.locator("[data-sdwan-legend]")).toContainText("demoted")

    const gre = page.locator(`[data-sdwan-path*="${branch.id}/tun0"]`)
    await expect(gre.locator("[data-status]")).toHaveAttribute("data-status", "good")
    await expect(gre).toContainText(/\d+\.\d ms · loss 0%/)
    await gre.click()
    const details = page.locator("[data-sdwan-details]")
    await expect(details).toContainText("NOT ENCRYPTED")
    await expect(details).toContainText("joined by their overlay")
    await expect(details.locator(`[data-sdwan-side="${branch.name}"] [data-sdwan-bgp]`)).toContainText("172.16.255.1 Established")

    const wg = page.locator(`[data-sdwan-path*="${branch.id}/tun1"]`)
    await wg.click()
    await expect(page.locator("[data-sdwan-details]")).toContainText("encrypted")
    await expect(page.locator("[data-sdwan-details]")).not.toContainText("NOT ENCRYPTED")

    await map.locator(`[data-sdwan-node="${branch.name}"]`).click()
    await expect(page.locator(`[data-sdwan-node-details="${branch.name}"] [data-sdwan-tunnels-link]`)).toHaveAttribute("href", `/routers/${branch.id}/tunnels`)
  } finally {
    await page.request.delete(`/api/routers/${branch.id}`)
  }
})

test("a path says which steering rules it carries, and one fallen back with the box's reason (#110)", async ({ page }) => {
  const res = await page.request.post("/api/routers", { data: { name: `ui-branch-${Date.now().toString(36)}`, api_url: "http://prisma-mock-sdwan:50051" } })
  expect(res.ok()).toBeTruthy()
  const branch = (await res.json()) as { id: string; name: string }
  try {
    await page.goto("/sdwan")
    const map = page.locator("[data-sdwan-map]")
    await expect(map.locator(`[data-sdwan-steering="steers 1 rule · 1 fallen back"]`).first()).toBeVisible()

    const wg = page.locator(`[data-sdwan-path*="${branch.id}/tun1"]`)
    await expect(wg.locator("[data-sdwan-path-steering]")).toHaveText("BRANCH-NET")
    await wg.click()
    const net = page.locator('[data-sdwan-details] [data-sdwan-steering-rule="BRANCH-NET"]')
    await expect(net).toHaveAttribute("data-state", "steering")
    await expect(net).toContainText("10.20.0.0/16, any DSCP")
    await expect(page.locator(`[data-sdwan-details] [data-sdwan-side="${branch.name}"] [data-sdwan-steering-side]`)).toHaveCount(0)

    const voicePath = page.locator("[data-sdwan-path]").filter({ hasText: "VOICE" }).first()
    await expect(voicePath.locator('[data-state="fallen back"]')).toHaveText("VOICE (fallen back)")
    await voicePath.click()
    const voice = page.locator('[data-sdwan-details] [data-sdwan-steering-rule="VOICE"]')
    await expect(voice).toContainText("any destination, DSCP ef")
    await expect(voice.locator("[data-sdwan-steering-reason]")).toContainText(/^tun2 demoted: .+: its traffic follows the routing table$/)
  } finally {
    await page.request.delete(`/api/routers/${branch.id}`)
  }
})
