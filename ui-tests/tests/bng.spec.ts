import { expect, test } from "@playwright/test"

import { linesRouterId, routerId } from "./helpers"

// The BNG's PPPoE sessions (Prisma 0.155.7, #98) on the main mock, which reports 0.156.12.

test("the BNG lists the PPPoE sessions, and a session's detail says how its plan is enforced", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/bng`)
  await expect(page.getByRole("navigation", { name: "BNG" })).toBeVisible()
  const alice = page.locator('[data-pppoe-sessions] tr[data-session="0a1b2c3d4e5f6071"]')
  await expect(alice).toContainText("alice")
  await expect(alice).toContainText("100.64.0.10")
  await expect(alice).toContainText("PD 2001:db8:200::/56")
  await expect(alice).toContainText("300 Mbit/s down, 150 Mbit/s up")
  await expect(page.locator('tr[data-session="0a1b2c3d4e5f6073"]')).toContainText("authenticating")

  await alice.getByRole("button", { name: "Details of alice" }).click()
  const detail = page.locator("[data-session-detail]")
  await expect(detail.locator('[data-shaper="down"]')).toContainText("Download: shaped at 300 Mbit/s")
  await expect(detail.locator('[data-policer="up"]')).toContainText("Upload: policed")
})

test("an operator ends a PPPoE session after saying what it does", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/bng`)
  const bob = page.locator('tr[data-session="0a1b2c3d4e5f6072"]')
  await bob.getByRole("button", { name: /^End bob session/ }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("the CPE dials again")
  await dialog.getByRole("button", { name: "Clear", exact: true }).click()
  await expect(page.getByText("Done: clear pppoe session 0a1b2c3d4e5f6072")).toBeVisible()
})

test("the BNG's status shows the control plane and each RADIUS server's state", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/bng/status`)
  await expect(page.locator("[data-control-plane]")).toHaveText("running")
  await expect(page.locator("[data-pppoe-summary]")).toContainText("2 active, 1 starting")
  await expect(page.locator("[data-pppoe-summary]")).toContainText("download shaper, upload policer")
  await expect(page.locator('[data-radius="192.0.2.11"]')).toContainText("failed")
  await expect(page.getByText("192.168.20.1:3799")).toBeVisible()
})

test("the session trail says who held an address, and its chain is intact", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/bng/history`)
  const form = page.locator("[data-history-form]")
  await form.getByLabel("Address").fill("alice")
  await expect(form.getByText("an IPv4 or IPv6 address")).toBeVisible()
  await expect(form.getByRole("button", { name: "Search" })).toBeDisabled()
  await form.getByLabel("Address").fill("100.64.0.10")
  await form.getByRole("button", { name: "Search" }).click()
  const rows = page.locator("[data-history] tbody tr")
  await expect(rows).toHaveCount(2)
  await expect(rows.nth(0)).toContainText("dave")
  await expect(rows.nth(0)).toContainText("User-Request")
  await expect(rows.nth(1)).toContainText("alice")
  await expect(rows.nth(1)).toHaveAttribute("data-held", "yes")
  await expect(page.locator("[data-trail-verdict]")).toHaveAttribute("data-trail-verdict", "INTACT")
})

test("BNG is a router tab, and its pages a list beside them (#170)", async ({ page }) => {
  await page.goto(`/routers/${routerId()}`)
  await page.getByRole("navigation", { name: "Router sections" }).getByRole("link", { name: "BNG", exact: true }).click()
  await expect(page.getByRole("navigation", { name: "BNG" }).getByRole("link", { name: "Session trail" })).toBeVisible()
})

// The BNG's configuration as fields (Prisma 0.155.7, #99): staged and reviewed, never committed here.

const SEEDED_SECRETS = ["lab-secret", "radius-one", "radius-two", "coa-secret"]

test("the BNG's configuration shows the pppoe and aaa blocks, never a secret", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/bng/config`)
  const pppoe = page.locator("[data-pppoe-config]")
  await expect(pppoe).toContainText("100.64.0.1")
  await expect(pppoe).toContainText("every session redials")
  await expect(pppoe.locator("[data-pppoe-ipv6]")).toContainText("PD 2001:db8:200::/40 as /56")
  await expect(pppoe.locator('[data-local-user="lab"]')).toContainText("password set")
  const radius = page.locator("[data-radius-config]")
  await expect(radius.locator('[data-radius-server="192.0.2.10"]')).toContainText("secret set")
  await expect(radius).toContainText("192.168.20.1:3799")
  await expect(radius.locator('[data-rate-profile="PLAN-300M"]')).toContainText("300 Mbit/s down")
  const html = await page.content()
  for (const s of SEEDED_SECRETS) expect(html).not.toContain(s)
})

test("PPPoE settings and a new local user are staged, the redial said, the password never shown", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/bng/config`)
  const pppoe = page.locator("[data-pppoe-config]")
  await pppoe.getByRole("button", { name: "Edit", exact: true }).click()
  let dialog = page.locator("[data-pppoe-dialog]")
  await dialog.getByLabel("Session limit").fill("20000")
  await dialog.getByLabel("MTU").fill("1600")
  await expect(dialog.getByText("576 to 1500")).toBeVisible()
  await expect(dialog.getByRole("button", { name: "Add to the changes" })).toBeDisabled()
  await dialog.getByLabel("MTU").fill("")
  await dialog.getByRole("button", { name: "Add to the changes" }).click()
  await expect(page.getByText("Committing restarts the PPPoE control plane").first()).toBeVisible()

  await pppoe.getByRole("button", { name: "Edit local users" }).click()
  dialog = page.getByRole("dialog")
  await dialog.getByRole("button", { name: "Add a user" }).click()
  await dialog.getByLabel("Name").last().fill("ui-user")
  await expect(dialog.getByText("ui-user is new: it needs a password")).toBeVisible()
  await dialog.getByLabel("ui-user password").fill("ui-secret-pw")
  await dialog.getByRole("button", { name: "Add to the changes" }).click()
  await expect(page.getByText("add ui-user (password set, not shown)")).toBeVisible()

  await page.getByRole("button", { name: /Review and apply \(2\)/ }).click()
  const review = page.getByRole("dialog")
  await expect(review.getByText("session-limit 20000").first()).toBeVisible()
  await expect(review.getByText("local-user ui-user password <set, not shown>").first()).toBeVisible()
  expect(await page.content()).not.toContain("ui-secret-pw")
  await review.getByRole("button", { name: "Discard" }).click()
})

test("RADIUS servers: a new one needs a secret, an old one keeps its own, and a refusal of the commit check is said", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/bng/config`)
  const radius = page.locator("[data-radius-config]")
  await radius.getByRole("button", { name: "Edit servers" }).click()
  const dialog = page.locator("[data-radius-servers-dialog]")
  await dialog.getByRole("button", { name: "Add a server" }).click()
  await dialog.getByLabel("Address").last().fill("192.0.2.12")
  await expect(dialog.getByText("192.0.2.12 is new: it needs a secret")).toBeVisible()
  await dialog.getByLabel("192.0.2.12 secret").fill("ui-radius-secret")
  await dialog.getByRole("button", { name: "Add to the changes" }).click()

  // An address pool no CGNAT pool covers: the box's commit check refuses it at SetConfig (0.156.5).
  await page.locator("[data-pppoe-config]").getByRole("button", { name: "Edit", exact: true }).click()
  const pppoe = page.locator("[data-pppoe-dialog]")
  await pppoe.getByLabel("Address pools").fill("100.64.0.0/22, 10.99.0.0/24")
  await pppoe.getByRole("button", { name: "Add to the changes" }).click()
  await page.getByRole("button", { name: /Review and apply \(2\)/ }).click()
  await expect(page.getByText(/10\.99\.0\.0\/24 not covered/).first()).toBeVisible()
  expect(await page.content()).not.toContain("ui-radius-secret")
})

test("a router before 0.155.7 has no BNG configuration through its API, and says which release has", async ({ page }) => {
  await page.goto(`/routers/${linesRouterId()}/bng/config`)
  await expect(page.locator("[data-bng-error]")).toContainText("0.155.7")
})
