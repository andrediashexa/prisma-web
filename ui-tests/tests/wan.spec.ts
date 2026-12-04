import { expect, test, type APIRequestContext, type Page } from "@playwright/test"

import { routerId } from "./helpers"

// A branch's WAN and a hub's BGP ranges (Prisma 0.156.13 and 0.156.14, #104) on the main mock, which
// reports 0.156.14 or newer and seeds wan1 by DHCP (default route distance 200).

const R = () => `/api/routers/${routerId()}`
const BGP = "router bgp 65000"

async function commit(api: APIRequestContext, path: string[], lines: string[], comment: string) {
  const c = await (await api.post(`${R()}/config/candidates`)).json()
  await api.post(`${R()}/config/candidates/${c.candidate_id}/edit`, { data: { path, lines } })
  const res = await api.post(`${R()}/config/candidates/${c.candidate_id}/commit`, { data: { comment, acknowledge_diverge: true } })
  if (!res.ok()) {
    await api.delete(`${R()}/config/candidates/${c.candidate_id}`)
    throw new Error(`${comment}: ${res.status()} ${await res.text()}`)
  }
}

async function discard(page: Page) {
  await page.getByRole("button", { name: /Review and apply/ }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Discard" }).click()
}

test("a lease shows under its interface's addresses, and DHCP is refused beside a typed address", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/interfaces`)
  const lease = page.locator('[data-dhcp="wan1"]:visible')
  await expect(lease).toHaveAttribute("data-dhcp-state", "bound")
  await expect(lease).toContainText("leased")
  await expect(lease).toContainText("distance 200, the preferred default route")
  await expect(page.locator("[data-dhcp]:visible")).toHaveCount(1)

  await page.getByRole("button", { name: "Edit lan0.20" }).click()
  const form = page.getByRole("dialog")
  await form.getByRole("switch", { name: "IPv4 by DHCP" }).click()
  await expect(form.getByText("an IPv4 address is leased or typed, not both")).toBeVisible()
  await expect(form.getByRole("button", { name: "Add to the changes" })).toBeDisabled()
  await form.getByRole("button", { name: "Remove 192.168.20.1/24" }).click()
  // With the lease, the IPv4 list goes: the address is the lease's.
  await expect(form.getByRole("textbox", { name: "New IPv4 address" })).toBeHidden()
  await form.getByLabel("Default route distance").fill("300")
  await expect(form.getByText("a distance from 1 to 255")).toBeVisible()
  await form.getByLabel("Default route distance").fill("180")
  await expect(form.getByTestId("interface-fields")).toContainText("ipv4_dhcp true")
  await form.getByRole("button", { name: "Add to the changes" }).click()
  await expect(form).toBeHidden()
  await expect(page.getByText("Changes to review")).toBeVisible()
  await discard(page)
})

test("the loopback is not offered DHCP", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/interfaces`)
  await page.getByRole("button", { name: "Edit lo" }).click()
  const form = page.getByRole("dialog")
  await expect(form.getByLabel("Description")).toBeVisible()
  await expect(form.locator("[data-dhcp-fields]")).toHaveCount(0)
})

test("a tunnel's source follows an interface, a lease's address too", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/tunnels`)
  await page.locator("[data-add-tunnel]").click()
  const dialog = page.locator("[data-tunnel-dialog]")
  await dialog.getByRole("combobox", { name: "Address or interface" }).click()
  await page.getByRole("option", { name: "an interface's address" }).click()
  await dialog.getByRole("combobox", { name: "Interface followed" }).click()
  await page.getByRole("option", { name: "wan1", exact: true }).click()
  await expect(dialog.getByText("the far end is told nothing when it changes")).toBeVisible()
  await dialog.getByLabel("Destination").fill("198.51.100.78")
  await dialog.getByLabel("Addresses").fill("172.16.8.1/30")
  await dialog.getByRole("button", { name: "Add to the changes" }).click()
  await expect(dialog).toBeHidden()
  const staged = page.locator("[data-staged]")
  await expect(staged).toContainText("tunnel source wan1")
  await discard(page)
})

test("a hub's listen range: the sessions it accepted, its group kept, a range refused as the box would", async ({ page }) => {
  const api = page.request
  await commit(api, [BGP], ["neighbor BRANCHES peer-group", "neighbor BRANCHES remote-as external", "bgp listen range 10.255.0.0/16 peer-group BRANCHES"], "ui tests: a listen range")
  try {
    await page.goto(`/routers/${routerId()}/routing/bgp`)
    const listen = page.locator("[data-listen]")
    await expect(listen.locator('[data-listen-range="10.255.0.0/16"]')).toContainText("BRANCHES")
    await expect(listen).toContainText("2 accepted of 100 (the default)")
    const dynamic = page.locator("[data-dynamic]")
    await expect(dynamic).toHaveCount(2)
    await expect(dynamic.first()).toContainText("dynamic")
    await expect(dynamic.first()).toContainText("accepted by a listen range")
    await expect(page.getByRole("button", { name: "Remove BRANCHES" })).toBeDisabled()

    const add = listen.locator("[data-listen-add]")
    await add.getByLabel("Range").fill("10.255.1.1/24")
    await expect(add.getByText("10.255.1.1/24 has host bits: type 10.255.1.0/24").first()).toBeVisible()
    await add.getByLabel("Range").fill("10.255.4.0/24")
    await expect(add.getByText("overlaps the range 10.255.0.0/16").first()).toBeVisible()
    await add.getByLabel("Range").fill("10.254.0.0/16")
    await add.getByRole("combobox", { name: "Peer-group" }).click()
    await page.getByRole("option", { name: /^BRANCHES/ }).click()
    await add.getByRole("button", { name: "Add range" }).click()
    await listen.locator("[data-listen-limit]").getByLabel("Limit").fill("50")
    await listen.getByRole("button", { name: "Set the limit" }).click()
    const staged = page.locator("[data-staged]")
    await expect(staged.filter({ hasText: "bgp listen range 10.254.0.0/16 peer-group BRANCHES" })).toHaveCount(1)
    await expect(staged.filter({ hasText: "bgp listen limit 50" })).toHaveCount(1)
    await discard(page)
  } finally {
    await commit(api, [BGP], ["no bgp listen range 10.255.0.0/16 peer-group BRANCHES", "no neighbor BRANCHES"], "ui tests: the listen range removed")
  }
})
