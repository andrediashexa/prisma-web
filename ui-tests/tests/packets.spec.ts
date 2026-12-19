import { expect, test } from "@playwright/test"

// The packet viewer: a capture read like Wireshark, in the browser (#136).

test("the example capture: packets, a display filter, the layers and their bytes", async ({ page }) => {
  await page.goto("/packets")
  await expect(page.locator("[data-capture-drop]")).toContainText("Nothing is uploaded")
  await page.getByRole("button", { name: "Open an example" }).click()
  const viewer = page.locator("[data-packet-viewer]")
  await expect(viewer.locator("[data-packet-count]")).toContainText("13 of 13 packets")
  await expect(viewer.locator('[data-packet="3"]')).toContainText("Standard query response 0x1a2b A www.example.com CNAME edge.example.net A 203.0.113.80")

  // A display filter, applied as it is typed; a wrong one says why.
  const filter = viewer.getByLabel("Display filter")
  await filter.fill("tcp.port == 443 and tcp.flags.syn")
  await expect(viewer.locator("[data-packet-count]")).toContainText("3 of 13 packets")
  await filter.fill("tcp.port ==")
  await expect(viewer.locator("[data-filter-error]")).toContainText("needs a value")
  await viewer.getByRole("button", { name: "Clear filter" }).click()
  await viewer.locator('[data-proto-chip="DNS"]').click()
  await expect(viewer.locator("[data-packet-count]")).toContainText("2 of 13 packets")
  await viewer.getByRole("button", { name: "Clear filter" }).click()

  // A packet's layers; a field lights its bytes in the hex view, and a byte selects its field.
  await viewer.locator('[data-packet="2"]').click()
  const detail = viewer.locator("[data-packet-detail]")
  await expect(detail.locator('[data-layer="Domain Name System (query)"]')).toBeVisible()
  await detail.locator('[data-layer="Internet Protocol Version 4"] [data-field="Source"]').click()
  const hex = viewer.locator("[data-packet-hex]")
  await expect(hex.locator('[data-byte="26"]')).toHaveClass(/bg-primary/)
  await expect(hex.locator('[data-byte="30"]')).not.toHaveClass(/bg-primary/)
  await hex.locator('[data-byte="23"]').click()
  await expect(detail.locator('[data-field="Protocol"]').first()).toHaveClass(/bg-primary/)

  // The keyboard walks the list.
  await viewer.locator("[data-packet-list]").focus()
  await page.keyboard.press("ArrowDown")
  await expect(viewer.locator('[data-packet="3"]')).toHaveAttribute("aria-selected", "true")
})

test("a file that is not a capture is refused in words", async ({ page }) => {
  await page.goto("/packets")
  await page.locator("[data-capture-input]").setInputFiles({ name: "notes.pcap", mimeType: "application/octet-stream", buffer: Buffer.from("this is not a capture, only text long enough") })
  await expect(page.locator("[data-capture-error]")).toContainText("This is not a pcap or pcapng file.")
})
