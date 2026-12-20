import { expect, test } from "@playwright/test"

import { linesRouterId, routerId } from "./helpers"

// The capture of one subscriber (Prisma 0.161.0, #140).

test("an administrator captures a subscriber, reads its ports and opens it in the packet viewer", async ({ page }) => {
  test.setTimeout(90_000)
  // Nothing left running by another test.
  const R = `/api/routers/${routerId()}/captures`
  for (const c of await (await page.request.get(R)).json()) if (c.state === "running") await page.request.post(`${R}/${c.id}/stop`)

  await page.goto(`/routers/${routerId()}/capture`)
  const start = page.locator("[data-capture-start]")
  await start.getByLabel("Subscriber", { exact: true }).fill("100.64.0.10")
  await start.getByLabel("Seconds").fill("3")
  await start.getByRole("button", { name: "Start capture" }).click()

  const card = page.locator("[data-capture]").first()
  await expect(card).toHaveAttribute("data-capture-state", "running")
  await expect(card).toContainText("capturing")
  await expect(card).toHaveAttribute("data-capture-state", "ended", { timeout: 15_000 })

  // The table per port, said plainly.
  const ports = card.locator("[data-capture-ports]")
  await expect(ports.locator('[data-capture-port="udp/3074"] [data-reading]')).toHaveText("Reached from outside first")
  await expect(ports.locator('[data-capture-port="udp/5060"] [data-reading]')).toHaveText("Only received")
  await expect(ports.locator('[data-capture-port="tcp/52344"] [data-reading]')).toHaveText("Both ways")

  // Opened in the packet viewer, right there.
  await card.getByRole("button", { name: "Open in the packet viewer" }).click()
  const viewer = card.locator("[data-packet-viewer]")
  await expect(viewer.locator("[data-packet-count]")).toContainText("packets")
  await viewer.getByLabel("Display filter").fill("udp.port == 3074")
  await expect(viewer.locator("[data-packet]").first()).toContainText("3074")
  await expect(card.getByRole("link", { name: "Download .pcap" })).toHaveAttribute("href", /\/captures\/\d+\/pcap$/)
})

test("a router before 0.161.0 offers no capture", async ({ page }) => {
  await page.goto(`/routers/${linesRouterId()}/capture`)
  await expect(page.getByText("needs Prisma 0.161.0 or later")).toBeVisible()
})
