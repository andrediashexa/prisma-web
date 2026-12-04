import { expect, test } from "@playwright/test"

// prisma-web's own update (#103). The releases GitHub lists are replaced by one that does not
// exist (99.0.0), so the request goes all the way to the test stack's updater, which refuses it
// before touching anything; the page shows each phase and the reason.

const FAKE = {
  reachable: true,
  checked_seconds_ago: 0,
  releases: [{ tag: "99.0.0", name: "99.0.0 - Far future", published_at: "2099-01-01T00:00:00Z", prerelease: false, body: "### Added\n- Everything.", url: "" }],
}

test("the installed version, a newer release with its notes, and an update refused with its reason", async ({ page }) => {
  const installed = (await (await page.request.get("/api/health")).json()).version as string
  await page.route("**/api/system/releases", (r) => r.fulfill({ json: { installed, ...FAKE } }))
  await page.goto("/settings/update")
  await expect(page.locator("[data-installed-version]")).toHaveText(installed)
  await expect(page.locator("[data-update-badge]")).toHaveText("new")
  const rel = page.locator('[data-release="99.0.0"]')
  await expect(rel).toContainText("99.0.0 - Far future")
  await expect(rel).toContainText("release (minor)")
  await expect(rel).toContainText("- Everything.")

  await rel.getByRole("button", { name: "Update to 99.0.0" }).click()
  const dialog = page.locator("[data-update-dialog]")
  await expect(dialog).toContainText("down for about a minute")
  await expect(dialog).toContainText("The routers are not touched")
  const go = dialog.getByRole("button", { name: "Update", exact: true })
  await expect(go).toBeDisabled()
  await dialog.getByLabel("Type 99.0.0 to confirm").fill("99.0")
  await dialog.getByLabel("Your password").fill("not-the-password")
  await expect(go).toBeDisabled()
  await dialog.getByLabel("Type 99.0.0 to confirm").fill("99.0.0")
  await go.click()
  await expect(dialog.locator("[data-update-error]")).toHaveText("wrong password")

  await dialog.getByLabel("Your password").fill(process.env.E2E_PASSWORD!)
  await go.click()
  await expect(dialog).toBeHidden()
  const progress = page.locator("[data-update-progress]")
  await expect(progress.locator('[data-update-phase="verifying"]')).toBeVisible()
  await expect(progress).toHaveAttribute("data-update-progress", "refused", { timeout: 30_000 })
  await expect(progress.locator('[data-update-phase="refused"]')).toContainText("release 99.0.0 does not exist")

  // Opened again, the page says how the last update ended, and why.
  await page.reload()
  await expect(page.locator('[data-update-outcome="refused"]')).toContainText("release 99.0.0 does not exist")
})

test("GitHub out of reach is said, never 'up to date'", async ({ page }) => {
  await page.route("**/api/system/releases", (r) =>
    r.fulfill({ json: { installed: "0.56.0", reachable: false, error: "GitHub cannot be reached: dns error", releases: [], checked_seconds_ago: 0 } }),
  )
  await page.goto("/settings/update")
  await expect(page.locator("[data-releases-unreachable]")).toContainText("GitHub cannot be reached")
  await expect(page.locator("[data-up-to-date]")).toHaveCount(0)
})
