import type { Metadata } from "next"
import Image from "next/image"
import { Suspense } from "react"

import { PrismaLogo } from "@/components/prisma-logo"
import symbolNegative from "@/assets/brand/prisma-symbol-negative.png"

import { LoginForm } from "./login-form"
import { LanguageSelect, LoginFeatures, LoginHeading, LoginTagline } from "./login-heading"
import { NetworkDrawing } from "./network-drawing"

export const metadata: Metadata = { title: "Sign in" }

/**
 * The sign-in page (#170, #179): the form centred on a plain ground, the kit's black beside it with
 * a drawing of linked routers, the green as light, the symbol and what prisma-web manages. Nothing
 * about the network is shown before signing in.
 */
export default function LoginPage() {
  return (
    <main className="flex min-h-svh">
      <div className="relative flex min-w-0 flex-1 flex-col p-6 md:p-10" data-login-form-side>
        <div className="flex items-center justify-between">
          <PrismaLogo variant="horizontal" className="h-7" />
          <LanguageSelect />
        </div>
        <div className="flex flex-1 items-center justify-center py-10">
          <div className="flex w-full max-w-sm flex-col gap-8">
            <div className="space-y-2">
              <h1 className="sr-only">Prisma</h1>
              <LoginHeading />
            </div>
            <Suspense>
              <LoginForm />
            </Suspense>
          </div>
        </div>
      </div>
      <aside
        aria-hidden
        data-login-panel
        className="relative hidden h-svh flex-1 flex-col gap-8 overflow-hidden border-l border-[#232B27] bg-[#080B0A] p-12 text-white md:sticky md:top-0 md:flex [@media(max-height:820px)]:gap-5 [@media(max-height:820px)]:p-8"
      >
        {/* A faint grid, fading towards the edges. */}
        <div className="absolute inset-0 [background-image:radial-gradient(rgb(255_255_255/0.07)_1px,transparent_1px)] [background-size:24px_24px] [mask-image:radial-gradient(ellipse_at_60%_40%,black_30%,transparent_75%)]" />
        {/* The brand green as light. */}
        <div className="absolute -top-40 -right-40 size-[36rem] rounded-full bg-[#33CC33]/15 blur-3xl" />
        <div className="absolute -bottom-48 -left-32 size-[28rem] rounded-full bg-[#33CC33]/10 blur-3xl" />
        {/* The drawing takes the height the text leaves, at any height, scaled to fit (#182). */}
        <div className="relative flex min-h-0 flex-1 items-center justify-center" data-login-drawing>
          <NetworkDrawing className="h-full max-h-[34rem] w-full max-w-3xl" />
        </div>
        <div className="relative flex shrink-0 flex-col gap-8 [@media(max-height:820px)]:gap-4" data-login-text>
          {/* The drawing's hub already echoes it: left out where the height is short. */}
          <Image src={symbolNegative} alt="" className="h-14 w-auto self-start [@media(max-height:820px)]:hidden" priority />
          <LoginTagline />
          <LoginFeatures />
        </div>
      </aside>
    </main>
  )
}
