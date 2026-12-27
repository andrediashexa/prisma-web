import { expect, test } from "@playwright/test"

// MPLS on an interface and show license (Prisma 0.161.19, prismarouting #733 and #735; #163).
import { linesRouterId, routerId } from "./helpers"

test("mpls is a named field of the interface form, staged and discarded", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/interfaces`)
  await page.getByRole("button", { name: "Edit lan0", exact: true }).click()
  const form = page.getByRole("dialog")
  const mpls = form.locator("[data-mpls]")
  await expect(mpls).toBeVisible()
  await form.getByLabel("Forward MPLS labels").click()
  await expect(form.getByTestId("interface-fields")).toHaveText("mpls true")
  await form.getByLabel("Forward MPLS labels").click()
  await expect(form.getByText("Nothing changed yet.")).toBeVisible()
  await form.getByRole("button", { name: "Cancel" }).click()
})

test("a router before 0.161.19 is not offered mpls", async ({ page }) => {
  await page.goto(`/routers/${linesRouterId()}/interfaces`)
  await page.getByRole("button", { name: "Edit lan0", exact: true }).click()
  await expect(page.getByRole("dialog").getByLabel("Description")).toBeVisible()
  await expect(page.getByRole("dialog").locator("[data-mpls]")).toHaveCount(0)
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click()
})

test("the overview shows the router's license, linked to its source, and the donation link", async ({ page }) => {
  await page.goto(`/routers/${routerId()}`)
  const license = page.locator("[data-license]")
  await expect(license).toHaveText("GPL-3.0-or-later")
  await expect(license).toHaveAttribute("href", /^https:\/\//)
  await expect(page.locator("[data-donate]")).toHaveAttribute("href", /^https:\/\//)
})
