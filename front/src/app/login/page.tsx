import type { Metadata } from "next"
import Image from "next/image"
import { Suspense } from "react"

import { PrismaLogo } from "@/components/prisma-logo"
import symbolNegative from "@/assets/brand/prisma-symbol-negative.png"

import { LoginForm } from "./login-form"
import { LanguageSelect, LoginHeading, LoginTagline } from "./login-heading"

export const metadata: Metadata = { title: "Sign in" }

/**
 * The sign-in page (#170): the form on a plain ground, the kit's black beside it with its symbol.
 * Nothing about the network is shown before signing in.
 */
export default function LoginPage() {
  return (
    <main className="flex min-h-svh">
      <div className="flex min-w-0 flex-1 flex-col gap-10 p-6 md:p-10">
        <div className="flex items-center justify-between">
          <PrismaLogo variant="horizontal" className="h-7" />
          <LanguageSelect />
        </div>
        <div className="my-auto flex w-full max-w-sm flex-col gap-6 self-center md:self-start md:pl-[8%]">
          <div className="space-y-1">
            <h1 className="sr-only">Prisma</h1>
            <LoginHeading />
          </div>
          <Suspense>
            <LoginForm />
          </Suspense>
        </div>
      </div>
      <aside aria-hidden className="hidden flex-1 flex-col justify-end gap-6 border-l border-[#232B27] bg-[#080B0A] p-10 text-white md:flex">
        <Image src={symbolNegative} alt="" className="h-14 w-auto self-start" priority />
        <LoginTagline />
      </aside>
    </main>
  )
}
