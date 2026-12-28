"use client"

import * as React from "react"
import { cn } from "cn"

import { HelpMark } from "@/components/ui/help-mark"

function Card({
  className,
  size = "default",
  ...props
}: React.ComponentProps<"div"> & { size?: "default" | "sm" }) {
  return (
    <div
      data-slot="card"
      data-size={size}
      className={cn(
        "group/card flex flex-col gap-(--card-spacing) overflow-hidden rounded-md border bg-card py-(--card-spacing) text-sm text-card-foreground [--card-spacing:--spacing(4)] has-data-[slot=card-footer]:pb-0 has-[>img:first-child]:pt-0 data-[size=sm]:[--card-spacing:--spacing(3)] data-[size=sm]:has-data-[slot=card-footer]:pb-0 *:[img:first-child]:rounded-t-md *:[img:last-child]:rounded-b-md",
        className
      )}
      {...props}
    />
  )
}

function CardHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-header"
      className={cn(
        "group/card-header @container/card-header grid auto-rows-min items-start gap-1 rounded-t-md px-(--card-spacing) has-data-[slot=card-action]:grid-cols-[1fr_auto] has-data-[slot=card-description]:grid-rows-[auto_auto] has-data-help:grid-cols-[auto_1fr] has-data-help:grid-rows-1 has-data-help:has-data-[slot=card-action]:grid-cols-[auto_1fr_auto] [&>[data-help]]:col-start-2 [&>[data-help]]:row-start-1 [.border-b]:pb-(--card-spacing)",
        className
      )}
      {...props}
    />
  )
}

function CardTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-title"
      className={cn(
        "font-heading text-[0.9375rem] leading-snug font-semibold group-data-[size=sm]/card:text-sm",
        className
      )}
      {...props}
    />
  )
}

/**
 * A card's description. A short one, or one that carries figures ("AS 65000 · 2 neighbors"), is a
 * muted line under the title; a long explanation sits behind a help mark beside the title (#170),
 * read out to a screen reader and shown on hover or focus.
 */
function isExplanation(children: React.ReactNode) {
  return typeof children === "string" && children.length > 48 && !/\d/.test(children)
}

function CardDescription({ className, children, ...props }: React.ComponentProps<"div">) {
  if (isExplanation(children)) {
    return (
      <div data-slot="card-description" data-help className={cn("text-muted-foreground flex self-center", className)} {...props}>
        <HelpMark>{children}</HelpMark>
      </div>
    )
  }
  return (
    <div data-slot="card-description" className={cn("text-[0.8125rem] text-muted-foreground", className)} {...props}>
      {children}
    </div>
  )
}

function CardAction({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-action"
      className={cn(
        "col-start-2 row-span-2 row-start-1 self-start justify-self-end group-has-data-help/card-header:col-start-3 group-has-data-help/card-header:row-span-1",
        className
      )}
      {...props}
    />
  )
}

function CardContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-content"
      className={cn("px-(--card-spacing)", className)}
      {...props}
    />
  )
}

function CardFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-footer"
      className={cn(
        "flex items-center rounded-b-md border-t bg-muted/50 p-(--card-spacing)",
        className
      )}
      {...props}
    />
  )
}

export {
  Card,
  CardHeader,
  CardFooter,
  CardTitle,
  CardAction,
  CardDescription,
  CardContent,
}
