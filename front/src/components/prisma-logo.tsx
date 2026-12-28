import Image from "next/image"

import { cn } from "@/lib/utils"
import horizontalNegative from "@/assets/brand/prisma-horizontal-negative.png"
import horizontalPositive from "@/assets/brand/prisma-horizontal-positive.png"
import symbolNegative from "@/assets/brand/prisma-symbol-negative.png"
import symbolPositive from "@/assets/brand/prisma-symbol.png"

/**
 * Prisma's official mark (#166), from the brand kit in prismarouting (`docs/brand`): positive on the
 * light theme, negative (white instead of black, the green kept) on the dark one. Never recoloured
 * or redrawn; the kit's PNGs are only trimmed of empty margins.
 */
export function PrismaLogo({ className, variant = "symbol" }: { className?: string; variant?: "symbol" | "horizontal" }) {
  const [pos, neg] = variant === "horizontal" ? [horizontalPositive, horizontalNegative] : [symbolPositive, symbolNegative]
  const size = variant === "horizontal" ? "h-12 w-auto" : "size-8 object-contain"
  return (
    <span className="contents" data-prisma-logo={variant}>
      <Image src={pos} alt="Prisma" priority className={cn(size, "dark:hidden", className)} />
      <Image src={neg} alt="Prisma" priority className={cn(size, "hidden dark:block", className)} />
    </span>
  )
}
