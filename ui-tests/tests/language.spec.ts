import { expect, test } from "@playwright/test"

import { routerId } from "./helpers"

// The interface in English, Portuguese and Spanish (#122).

test("the language is chosen in the header, kept across a reload, and back to English", async ({ page }) => {
  await page.goto("/")
  await expect(page.getByRole("link", { name: "Overview" }).first()).toBeVisible()
  await page.getByRole("button", { name: "Language" }).click()
  await page.getByRole("menuitemradio", { name: "Português" }).click()
  await expect(page.getByRole("link", { name: "Visão geral" }).first()).toBeVisible()
  await expect(page.locator("html")).toHaveAttribute("lang", "pt-BR")
  await page.reload()
  await expect(page.getByRole("link", { name: "Visão geral" }).first()).toBeVisible()
  await page.goto(`/routers/${routerId()}`)
  await expect(page.getByText("Atividade recente")).toBeVisible()
  await expect(page.getByRole("link", { name: "Interfaces" }).first()).toBeVisible()
  await page.getByRole("button", { name: "Idioma" }).click()
  await page.getByRole("menuitemradio", { name: "Español" }).click()
  await expect(page.getByText("Actividad reciente")).toBeVisible()
  await expect(page.getByText("Carga del dataplane")).toBeVisible()
  await page.getByRole("button", { name: "Idioma" }).click()
  await page.getByRole("menuitemradio", { name: "English" }).click()
  await expect(page.getByText("Recent activity")).toBeVisible()
  await expect(page.locator("html")).toHaveAttribute("lang", "en-US")
})

test("the sign-in page has the picker and follows it", async ({ browser }) => {
  const context = await browser.newContext({ baseURL: test.info().project.use.baseURL, storageState: { cookies: [], origins: [] } })
  const page = await context.newPage()
  await page.goto("/login")
  await expect(page.getByText("Sign in to manage the router")).toBeVisible()
  await page.getByRole("button", { name: "Language" }).click()
  await page.getByRole("menuitemradio", { name: "Español" }).click()
  await expect(page.getByText("Inicie sesión para gestionar el router")).toBeVisible()
  await expect(page.getByLabel("Contraseña")).toBeVisible()
  await context.close()
})

test("a browser in Portuguese starts in Portuguese", async ({ browser }) => {
  const context = await browser.newContext({ baseURL: test.info().project.use.baseURL, storageState: { cookies: [], origins: [] }, locale: "pt-BR" })
  const page = await context.newPage()
  await page.goto("/login")
  await expect(page.getByText("Entre para gerenciar o roteador")).toBeVisible()
  await context.close()
})
