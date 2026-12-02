import { expect, test } from "@playwright/test"

import { linesRouterId, routerId } from "./helpers"

// Tunnels (Prisma 0.156.10 and 0.156.11, #101) on the main mock, which reports 0.156.12 and
// seeds a GRE tunnel (tun0), a WireGuard one (tun1) and an IPsec one (tun2, #102).

const KEY = "aGVsbG8gd29ybGQsIHRoaXMgaXMgYSBrZXkgb2YgMzI="
const PEER = "cGVlciBrZXksIHRoaXJ0eS10d28gYnl0ZXMgb2YgayE="

test("the tunnels say which are not encrypted, what each costs a packet, and the WireGuard peer's state", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/tunnels`)
  const gre = page.locator('[data-tunnel="tun0"]')
  await expect(gre.locator("[data-not-encrypted]")).toHaveText(/NOT ENCRYPTED/)
  await expect(gre).toContainText("203.0.113.10 → 198.51.100.9")
  await expect(gre).toContainText("1476 / 24 bytes")
  await expect(gre).toContainText("1436 (IPv6 1416)")
  const wg = page.locator('[data-tunnel="tun1"]')
  await expect(wg.locator("[data-encrypted]")).toBeVisible()
  await expect(wg.locator('[data-peer-state="established"]')).toBeVisible()
  await expect(wg.locator("[data-peer-endpoint]")).toHaveText("198.51.100.20:51820")
  await expect(wg.locator("[data-handshake]")).toContainText("37 s ago")
  await expect(wg.locator("[data-public-key]")).toHaveText(/^[A-Za-z0-9+/]{43}=$/)
  await expect(page.locator("[data-cgnat-translates]")).toContainText("bypass destination")
})

test("a new WireGuard tunnel is refused as the box would, then staged with its key never shown", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/tunnels`)
  await page.locator("[data-add-tunnel]").click()
  const dialog = page.locator("[data-tunnel-dialog]")
  await expect(dialog.getByLabel("Name")).toHaveValue("tun3")
  await dialog.getByRole("combobox", { name: "Mode" }).click()
  await page.getByRole("option", { name: /WireGuard/ }).click()
  await dialog.getByLabel("Source").fill("203.0.113.10")
  await dialog.getByLabel("Addresses").fill("172.16.9.0/24")
  await dialog.getByLabel("Peer's public key").fill(PEER)
  await dialog.getByLabel("Listen port").fill("51829")
  await expect(dialog.getByText("a WireGuard tunnel's address is a /30, /31, /126 or /127").first()).toBeVisible()
  await expect(dialog.getByRole("button", { name: "Add to the changes" })).toBeDisabled()
  await dialog.getByLabel("Addresses").fill("172.16.9.1/31")
  await dialog.getByRole("combobox", { name: "Private key" }).click()
  await page.getByRole("option", { name: "type one" }).click()
  await dialog.getByLabel("Private key, base64").fill(KEY)
  await dialog.getByRole("button", { name: "Add to the changes" }).click()
  // The form, with the key typed into it, is gone: only what the page keeps is left to read.
  await expect(dialog).toBeHidden()

  const staged = page.locator("[data-staged]")
  await expect(staged).toContainText("tunnel wireguard private-key <set, not shown>")
  await expect(staged).toContainText("tunnel mode wireguard")
  expect(await page.content()).not.toContain(KEY)

  await page.getByRole("button", { name: /Review and apply \(1\)/ }).click()
  const review = page.getByRole("dialog")
  await expect(review.getByText("tunnel wireguard private-key <set, not shown>").first()).toBeVisible()
  expect(await page.content()).not.toContain(KEY)
  await review.getByRole("button", { name: "Discard" }).click()
})

test("editing a WireGuard tunnel says the peer re-handshakes; a key held is kept", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/tunnels`)
  await page.locator('[data-tunnel="tun1"]').getByRole("button", { name: "Edit" }).click()
  const dialog = page.locator("[data-tunnel-dialog]")
  await expect(dialog.getByRole("combobox", { name: "Private key" })).toContainText("keep the one set")
  await dialog.getByLabel("Keepalive (s)").fill("15")
  await dialog.getByRole("button", { name: "Add to the changes" }).click()
  await expect(page.locator("[data-staged]")).toContainText("tunnel wireguard keepalive 15")
  await expect(page.getByText("the peer re-handshakes").first()).toBeVisible()
})

test("the interface form clamps the TCP MSS on a box with 0.156.10", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/interfaces`)
  await page.getByRole("button", { name: "Edit wan0" }).click()
  const form = page.getByRole("dialog")
  await form.getByLabel("TCP MSS clamp").fill("9001")
  await expect(form.getByText("a number from 536 to 9000")).toBeVisible()
  await form.getByLabel("TCP MSS clamp").fill("1400")
  await form.getByRole("button", { name: "Add to the changes" }).click()
  await expect(page.locator("[data-staged]")).toContainText("tcp_mss 1400")
})

test("CGNAT block lending is switched as a line of nat > cgnat", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/cgnat`)
  await expect(page.locator("[data-rebalance]")).toHaveText("off")
  await page.getByRole("button", { name: "Edit settings" }).click()
  const form = page.getByRole("dialog")
  await form.getByRole("combobox", { name: "Lend blocks between workers" }).click()
  await page.getByRole("option", { name: /^on:/ }).click()
  await expect(form.getByText("rebalance enable")).toBeVisible()
})

test("a router before 0.156.10 has no tunnels through its API, and says which release has", async ({ page }) => {
  await page.goto(`/routers/${linesRouterId()}/tunnels`)
  await expect(page.locator("[data-tunnels-error]")).toContainText("0.156.10")
})
