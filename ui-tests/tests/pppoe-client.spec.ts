import { expect, test, type APIRequestContext, type Page } from "@playwright/test"

import { routerId } from "./helpers"

// A WAN that dials by PPPoE (Prisma 0.157.5, #109) on the main mock, which reports 0.157.5 or newer.

const R = () => `/api/routers/${routerId()}`
const SECRET = "ui-dial-s3cret"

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

test("the form dials a WAN by PPPoE, asks what the box asks, and never shows the password", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/interfaces`)
  await page.getByRole("button", { name: "Edit wg0" }).click()
  const form = page.getByRole("dialog")
  const pppoe = form.locator("[data-pppoe-fields]")
  await pppoe.getByRole("switch", { name: "IPv4 by PPPoE" }).click()
  await expect(pppoe.getByText("an IPv4 address is dialled, leased or typed: remove the typed ones")).toBeVisible()
  await expect(pppoe.getByText("the concentrator asks for a username")).toBeVisible()
  await expect(pppoe.getByText("the concentrator asks for a password")).toBeVisible()
  await expect(form.getByRole("button", { name: "Add to the changes" })).toBeDisabled()
  await form.getByRole("button", { name: "Remove 10.8.0.1/24" }).click()
  await expect(form.getByRole("textbox", { name: "New IPv4 address" })).toBeHidden()
  await pppoe.getByLabel("Username").fill("branch1")
  await pppoe.getByLabel("Password").fill(SECRET)
  await pppoe.getByLabel("Default route distance").fill("10")
  const fields = form.getByTestId("interface-fields")
  await expect(fields).toContainText("ipv4_pppoe true")
  await expect(fields).toContainText("pppoe_password (set, not shown)")
  await expect(fields).not.toContainText(SECRET)
  await form.getByRole("button", { name: "Add to the changes" }).click()
  await expect(form).toBeHidden()
  const staged = page.locator("[data-staged]")
  await expect(staged).toContainText("pppoe_username branch1")
  await expect(staged).not.toContainText(SECRET)
  await discard(page)
})

test("a WAN that dials shows its session; the password is only said to be set", async ({ page }) => {
  const api = page.request
  const wan = ["interface wg0"]
  await commit(api, wan, ["no ipv4 address 10.8.0.1/24", "ipv4 address pppoe", "pppoe username branch1", `pppoe password ${SECRET}`, "pppoe default-route distance 10"], "ui tests: a WAN by PPPoE")
  try {
    await page.goto(`/routers/${routerId()}/interfaces`)
    const session = page.locator('[data-pppoe-client="wg0"]:visible')
    await expect(session).toHaveAttribute("data-pppoe-state", "up")
    await expect(session).toContainText("dialled")
    await expect(session).toContainText("on pppoe-client0")
    await expect(session).toContainText("distance 10, the preferred default route")
    await expect(session).toContainText("username branch1")
    // The session's own interface is the box's: nothing to edit on it.
    await expect(page.getByRole("button", { name: "Edit pppoe-client0" })).toBeHidden()

    await page.getByRole("button", { name: "Edit wg0" }).click()
    const pppoe = page.getByRole("dialog").locator("[data-pppoe-fields]")
    await expect(pppoe.getByRole("switch", { name: "IPv4 by PPPoE" })).toBeChecked()
    await expect(pppoe.getByLabel("Username")).toHaveValue("branch1")
    await expect(pppoe.getByLabel("Password")).toHaveValue("")
    await expect(pppoe.getByLabel("Password")).toHaveAttribute("placeholder", "unchanged")
    await expect(pppoe).toContainText("A password is set. The router never shows it")
    await expect(page.locator("body")).not.toContainText(SECRET)
  } finally {
    await commit(api, wan, ["no ipv4 address pppoe", "ipv4 address 10.8.0.1/24"], "ui tests: wg0 typed again")
  }
})
