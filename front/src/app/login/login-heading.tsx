"use client"

import { ArrowLeftRightIcon, NetworkIcon, RouteIcon } from "lucide-react"

import { useT } from "@/components/i18n-provider"
import { LanguageSelect } from "@/components/language-select"

/** The sign-in page's heading, in the chosen language, and the language picker (#122, #170). */
export function LoginHeading() {
  const { t } = useT()
  return (
    <>
      <p className="text-2xl font-semibold tracking-tight">{t("Sign in")}</p>
      <p className="text-muted-foreground text-sm">{t("Sign in to manage the router")}</p>
    </>
  )
}

/** The line beside the form, on the kit's black (#170). */
export function LoginTagline() {
  const { t } = useT()
  return <p className="max-w-md text-3xl leading-tight font-medium tracking-tight [@media(max-height:820px)]:text-2xl">{t("Management for the Prisma routers of your network.")}</p>
}

/** What prisma-web manages, under the line (#179): the product, never the network behind it. */
export function LoginFeatures() {
  const { t } = useT()
  const items = [
    { icon: RouteIcon, text: t("Routing, BGP, MPLS and FlowSpec, live") },
    { icon: ArrowLeftRightIcon, text: t("CGNAT, BNG and the traffic of each content") },
    { icon: NetworkIcon, text: t("Tunnels and an SD-WAN map of the whole fleet") },
  ]
  return (
    <ul className="flex max-w-md flex-col gap-3 text-sm text-white/70 [@media(max-height:820px)]:gap-2" data-login-features>
      {items.map(({ icon: Icon, text }) => (
        <li key={text} className="flex items-center gap-3">
          <span className="flex size-8 shrink-0 [@media(max-height:820px)]:size-7 items-center justify-center rounded-md border border-white/10 bg-white/5 text-[#5FD35F]">
            <Icon className="size-4" />
          </span>
          {text}
        </li>
      ))}
    </ul>
  )
}

export { LanguageSelect }
