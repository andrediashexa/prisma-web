import { expect, test } from "@playwright/test"

import { routerId } from "./helpers"

// The sidebar (#170, in place of the sub-menus of #90): one line per router, its state beside it;
// a router's sections are the tabs at the top of its page.

test("the sidebar lists each router on one line, and marks the one shown", async ({ page }) => {
  const name = (await (await page.request.get("/api/routers")).json()).find((r: { id: string }) => r.id === routerId()).name
  await page.goto(`/routers/${routerId()}/interfaces`)
  const sidebar = page.locator("[data-sidebar=sidebar]")
  const link = sidebar.getByRole("link", { name, exact: true })
  await expect(link).toHaveAttribute("aria-current", "page")
  await expect(sidebar.getByRole("button", { name: `${name} pages` })).toHaveCount(0)
  await expect(sidebar.getByRole("link", { name: "Interfaces", exact: true })).toHaveCount(0)
  await expect(sidebar.locator("[data-fleet-count]")).toHaveText(/^\d+\/\d+$/)
})

test("the sidebar folds to icons and opens again", async ({ page }) => {
  await page.goto(`/routers/${routerId()}`)
  const wrapper = page.locator("[data-slot=sidebar][data-state]").first()
  await expect(wrapper).toHaveAttribute("data-state", "expanded")
  await page.getByRole("button", { name: "Toggle Sidebar" }).first().click()
  await expect(wrapper).toHaveAttribute("data-state", "collapsed")
  await page.getByRole("button", { name: "Toggle Sidebar" }).first().click()
  await expect(wrapper).toHaveAttribute("data-state", "expanded")
})
