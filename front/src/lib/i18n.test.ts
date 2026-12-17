// Run with `npm test` (node:test, types stripped; no dependency).
import assert from "node:assert/strict"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

import { DICTIONARIES, pickLocale, translate } from "./i18n.ts"
import { markedTexts } from "./i18n-keys.ts"

test("a text is translated with its placeholders, and a missing one shows in English (#122)", () => {
  assert.equal(translate("pt", "Sign in"), "Entrar")
  assert.equal(translate("es", "{online} of {total} routers online", { online: 2, total: 3 }), "2 de 3 routers en línea")
  assert.equal(translate("en", "{online} of {total} routers online", { online: 2, total: 3 }), "2 of 3 routers online")
  assert.equal(translate("pt", "A text nobody translated yet"), "A text nobody translated yet")
  assert.equal(translate("pt", "{who} signed in.", {}), "{who} entrou.", "a placeholder with no value stays")
})

test("the language is the one chosen, else the browser's, else English (#122)", () => {
  assert.equal(pickLocale("es", ["pt-BR"]), "es")
  assert.equal(pickLocale(null, ["pt-BR", "en-US"]), "pt")
  assert.equal(pickLocale(null, ["fr-FR", "es-AR"]), "es")
  assert.equal(pickLocale("xx", ["fr-FR"]), "en")
})

test("every text marked for translation has its Portuguese and Spanish, with the same placeholders (#122)", () => {
  const src = join(dirname(fileURLToPath(import.meta.url)), "..")
  const marked = markedTexts(src)
  assert.ok(marked.size > 400, `found ${marked.size} texts`)
  const holes = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",")
  for (const [code, dict] of Object.entries(DICTIONARIES)) {
    const missing = [...marked].filter(([text]) => !(text in dict)).map(([text, file]) => `${file}: ${text}`)
    assert.deepEqual(missing, [], `${code} lacks these`)
    const wrong = Object.entries(dict).filter(([en, tr]) => holes(en) !== holes(tr)).map(([en]) => en)
    assert.deepEqual(wrong, [], `${code} changes the placeholders of these`)
  }
})
