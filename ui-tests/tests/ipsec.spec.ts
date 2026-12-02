import { expect, test } from "@playwright/test"

import { routerId } from "./helpers"

// IPsec (Prisma 0.156.12, #102) on the main mock, which reports 0.156.12 and seeds tun2: IPsec with a
// preshared key, its IKE SA established, and a store holding a certificate "hub" and a CA "lab-ca".

const SEEDED_PSK = "Zk3x9pQ2-vB7sT4mN8wR1yC6dF0hJ5aL"
// A CA certificate made for these tests; its key was thrown away.
const CA_PEM = "-----BEGIN CERTIFICATE-----\nMIIBgDCCASWgAwIBAgIUAq5VnFXOA+zy0eYmriUi6mLVlcswCgYIKoZIzj0EAwIw\nFTETMBEGA1UEAwwKVUkgdGVzdCBDQTAeFw0yNjEyMDIwNTQwMTRaFw0zNjExMjkw\nNTQwMTRaMBUxEzARBgNVBAMMClVJIHRlc3QgQ0EwWTATBgcqhkjOPQIBBggqhkjO\nPQMBBwNCAASUUqyQ43Svy2WhyeuXX9v5A+H5/CyF0eKFJZY9/nUJj17f3qybbXYl\nUBBu8sjg4EQxcsvt9nUlVl2fMsj7m+lto1MwUTAdBgNVHQ4EFgQUk8ND7EsWjBZy\n6SkfZp19+Tso+w0wHwYDVR0jBBgwFoAUk8ND7EsWjBZy6SkfZp19+Tso+w0wDwYD\nVR0TAQH/BAUwAwEB/zAKBggqhkjOPQQDAgNJADBGAiEAljdPXbYaXA5WgozdVEcT\ngweqIDnJWzOoNiJh3OHhke4CIQCAWpEh4krjoIG0KSXmaf7HMFMxgp4CD1KLLq8N\ns09PnA==\n-----END CERTIFICATE-----\n"

test("an IPsec tunnel shows its IKE SA, its CHILD SA and its last failure, never its key", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/tunnels`)
  const t = page.locator('[data-tunnel="tun2"]')
  await expect(t.locator("[data-encrypted]")).toBeVisible()
  await expect(t.locator('[data-ike-state="ESTABLISHED"]')).toBeVisible()
  await expect(t.locator("[data-ike-peer]")).toHaveText("198.51.100.30:500")
  await expect(t.locator("[data-child-sa]")).toHaveCount(1)
  await expect(t.locator("[data-child-sa]")).toContainText("INSTALLED")
  await expect(t.locator("[data-last-failure]")).toContainText("AUTHENTICATION_FAILED")
  await expect(t).toContainText("preshared key, set")
  await expect(t).toContainText("branch2.example")
  expect(await page.content()).not.toContain(SEEDED_PSK)
})

test("a hub's IPsec tunnel: its key generated in the form, shown there once, then never again", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/tunnels`)
  await page.locator("[data-add-tunnel]").click()
  const dialog = page.locator("[data-tunnel-dialog]")
  await dialog.getByRole("combobox", { name: "Mode" }).click()
  await page.getByRole("option", { name: /^IPsec/ }).click()
  await dialog.getByLabel("Source").fill("203.0.113.10")
  await dialog.getByLabel("Addresses").fill("172.16.3.1/30")
  await dialog.getByLabel("Remote id").fill("branch3.example")
  await expect(dialog.getByText("type a key or generate one").first()).toBeVisible()
  await dialog.getByLabel("IKE proposals").fill("3des-sha1-modp1024")
  await expect(dialog.getByText(/3DES is a 64-bit block cipher/).first()).toBeVisible()
  await dialog.getByLabel("IKE proposals").fill("")
  await dialog.getByRole("combobox", { name: "Preshared key" }).click()
  await page.getByRole("option", { name: "generate here" }).click()
  const key = (await dialog.locator("[data-generated-psk]").textContent()) ?? ""
  expect(key).toMatch(/^[A-Za-z0-9]{32}$/)
  await dialog.getByRole("button", { name: "Add to the changes" }).click()
  await expect(dialog).toBeHidden()

  const staged = page.locator("[data-staged]")
  await expect(staged).toContainText("tunnel mode ipsec")
  await expect(staged).toContainText("tunnel ipsec preshared-key <set, not shown>")
  expect(await page.content()).not.toContain(key)
  await page.getByRole("button", { name: /Review and apply \(1\)/ }).click()
  const review = page.getByRole("dialog")
  await expect(review.getByText("tunnel ipsec preshared-key <set, not shown>").first()).toBeVisible()
  expect(await page.content()).not.toContain(key)
  await review.getByRole("button", { name: "Discard" }).click()
})

test("a certificate is named from the store, and one the store lacks cannot be", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/tunnels`)
  await page.locator('[data-tunnel="tun2"]').getByRole("button", { name: "Edit" }).click()
  const dialog = page.locator("[data-tunnel-dialog]")
  await expect(dialog.getByRole("combobox", { name: "Preshared key" })).toContainText("keep the one set")
  await dialog.getByRole("combobox", { name: "Authentication" }).click()
  await page.getByRole("option", { name: "a certificate from the store" }).click()
  await expect(dialog.getByRole("button", { name: "Add to the changes" })).toBeDisabled()
  await dialog.getByRole("combobox", { name: "Certificate" }).click()
  await page.getByRole("option", { name: "hub" }).click()
  await dialog.getByRole("combobox", { name: "CA", exact: true }).click()
  await page.getByRole("option", { name: "lab-ca" }).click()
  await dialog.getByRole("button", { name: "Add to the changes" }).click()
  const staged = page.locator("[data-staged]")
  await expect(staged).toContainText("no tunnel ipsec preshared-key <set, not shown>")
  await expect(staged).toContainText("tunnel ipsec certificate hub")
  await expect(page.getByText("negotiates it again").first()).toBeVisible()
})

test("the store lists what the router holds, imports a CA and removes it", async ({ page }) => {
  await page.goto(`/routers/${routerId()}/tunnels`)
  const store = page.locator("[data-pki]")
  await expect(store.locator('[data-pki-item="hub"] [data-key-held]')).toBeVisible()
  await expect(store.locator('[data-pki-item="lab-ca"]')).toContainText("CN=Lab CA")
  const name = `ui-ca-${Date.now().toString(36)}`
  await store.locator("[data-pki-import]").click()
  const dialog = page.locator("[data-pki-dialog]")
  await dialog.getByRole("combobox", { name: "Kind" }).click()
  await page.getByRole("option", { name: "a CA" }).click()
  await dialog.getByLabel("Name").fill(name)
  await dialog.locator("[data-pem]").fill(CA_PEM + "-----BEGIN PRIVATE KEY-----\nAA\n-----END PRIVATE KEY-----\n")
  await expect(dialog.getByText("a CA is one CERTIFICATE block and no key")).toBeVisible()
  await dialog.locator("[data-pem]").fill(CA_PEM)
  await dialog.getByRole("button", { name: "Import" }).click()
  await expect(dialog).toBeHidden()
  const item = store.locator(`[data-pki-item="${name}"]`)
  await expect(item).toContainText("CN=UI test CA")
  await item.getByRole("button", { name: `Remove ${name}` }).click()
  await expect(item).toBeHidden()
})
