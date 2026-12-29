"use client"

import Link from "next/link"
import { Fragment } from "react"
import useSWR from "swr"
import { usePathname, useRouter } from "next/navigation"
import {
  ArrowUpCircleIcon,
  NetworkIcon,
  GlobeIcon,
  FileSearchIcon,
  ChevronsUpDownIcon,
  HeartIcon,
  HistoryIcon,
  KeyRoundIcon,
  LayoutDashboardIcon,
  LogOutIcon,
  ServerIcon,
  UsersIcon,
} from "lucide-react"

import { PrismaLogo } from "@/components/prisma-logo"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
} from "@/components/ui/sidebar"
import { useFleetStatus, useRouters } from "@/hooks/use-routers"
import { tx } from "@/lib/i18n"
import { cn } from "@/lib/utils"
import { api, fetcher } from "@/lib/api"
import type { Releases } from "@/lib/self-update"
import { hasRole, ROLE_LABEL, type CurrentUser, type Role } from "@/lib/types"
import { useT } from "@/components/i18n-provider"

type NavItem = { href: string; label: string; icon: React.ComponentType; role?: Role }

const NAV: { label: string; items: NavItem[] }[] = [
  {
    label: tx("General"),
    items: [
      { href: "/", label: tx("Overview"), icon: LayoutDashboardIcon },
      { href: "/routers", label: tx("Routers"), icon: ServerIcon },
      // The SD-WAN map of the fleet (#108).
      { href: "/sdwan", label: "SD-WAN", icon: NetworkIcon },
      // Whose content an address is (#130).
      { href: "/contents", label: tx("Contents"), icon: GlobeIcon },
      // A capture read like Wireshark, in the browser (#136).
      { href: "/packets", label: tx("Packet viewer"), icon: FileSearchIcon },
    ],
  },
  {
    label: tx("Administration"),
    items: [
      { href: "/audit", label: tx("Change log"), icon: HistoryIcon, role: "operator" },
      { href: "/users", label: tx("Users"), icon: UsersIcon, role: "admin" },
      // Single sign-on on its own page (#175).
      { href: "/settings/sso", label: tx("Single sign-on"), icon: KeyRoundIcon, role: "admin" },
      // prisma-web's own version and update (#103): every user sees it.
      { href: "/settings/update", label: tx("Update"), icon: ArrowUpCircleIcon },
    ],
  },
]

export function AppSidebar({ user }: { user: CurrentUser }) {
  const { t } = useT()
  const pathname = usePathname()
  const router = useRouter()
  const { data: routers } = useRouters()
  const { data: fleet } = useFleetStatus()
  // A global administrator is told when a newer prisma-web exists (#103); the back end asks GitHub
  // at most every 10 minutes.
  const { data: releases } = useSWR<Releases>(hasRole(user, "admin") ? "/system/releases" : null, fetcher, { refreshInterval: 600_000, revalidateOnFocus: false })
  const newer = releases?.releases.length ?? 0

  async function logout() {
    await api.post("/auth/logout").catch(() => {})
    router.replace("/login")
  }

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            {/* The kit's signature; its symbol alone when the menu is folded to icons (#170). */}
            <SidebarMenuButton size="lg" asChild className="hover:bg-transparent">
              <Link href="/" aria-label={t("Overview")}>
                <span className="contents group-data-[collapsible=icon]:hidden">
                  <PrismaLogo variant="horizontal" className="h-6! w-auto" />
                </span>
                <span className="hidden group-data-[collapsible=icon]:contents">
                  <PrismaLogo className="size-8! shrink-0" />
                </span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      <SidebarContent>
        {NAV.map((group, gi) => {
          const items = group.items.filter((i) => !i.role || hasRole(user, i.role))
          if (items.length === 0) return null
          return (
            <Fragment key={group.label}>
            {gi === 0 && routers && routers.length > 0 && (
              <SidebarGroup>
                <SidebarGroupLabel className="justify-between">
                  {t("Prisma routers")}
                  {fleet && (
                    <span className="font-mono tabular-nums" data-fleet-count>
                      {fleet.filter((f) => f.online).length}/{fleet.length}
                    </span>
                  )}
                </SidebarGroupLabel>
                <SidebarGroupContent>
                  {/* One line per router (#170): its pages are the tabs at the top of its page. */}
                  <SidebarMenu>
                    {routers.map((r) => {
                      const base = `/routers/${r.id}`
                      const status = fleet?.find((f) => f.id === r.id)
                      const inside = pathname === base || pathname.startsWith(base + "/")
                      return (
                        <SidebarMenuItem key={r.id}>
                          <SidebarMenuButton asChild isActive={inside} tooltip={r.name}>
                            <Link href={base} aria-current={inside ? "page" : undefined}>
                              <span className="flex size-4 shrink-0 items-center justify-center">
                                <span
                                  className={cn(
                                    "size-2 rounded-full",
                                    !status ? "bg-muted-foreground/50" : status.online ? "bg-primary" : "bg-destructive",
                                  )}
                                />
                              </span>
                              <span className="truncate font-mono text-[0.8125rem]">{r.name}</span>
                              {status && !status.online && <span className="text-destructive ml-auto text-xs">{t("offline")}</span>}
                            </Link>
                          </SidebarMenuButton>
                        </SidebarMenuItem>
                      )
                    })}
                  </SidebarMenu>
                </SidebarGroupContent>
              </SidebarGroup>
            )}
            <SidebarGroup>
              <SidebarGroupLabel>{t(group.label)}</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  {items.map((item) => {
                    const active = item.href === "/" || item.href === "/routers" ? pathname === item.href : pathname.startsWith(item.href)
                    return (
                      <SidebarMenuItem key={item.href}>
                        <SidebarMenuButton asChild isActive={active} tooltip={t(item.label)}>
                          <Link href={item.href}>
                            <item.icon />
                            <span>{t(item.label)}</span>
                          </Link>
                        </SidebarMenuButton>
                        {item.href === "/settings/update" && newer > 0 && (
                          <SidebarMenuBadge data-update-badge title={newer > 1 ? t("{n} newer releases", { n: newer }) : t("1 newer release")}>
                            {t("new")}
                          </SidebarMenuBadge>
                        )}
                      </SidebarMenuItem>
                    )
                  })}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
            </Fragment>
          )
        })}
      </SidebarContent>

      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuItem>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <SidebarMenuButton size="lg">
                  <Avatar className="size-8 rounded-md">
                    <AvatarFallback className="bg-sidebar-border text-sidebar-foreground rounded-md font-medium uppercase">
                      {user.username.slice(0, 2)}
                    </AvatarFallback>
                  </Avatar>
                  <div className="grid flex-1 text-left text-sm leading-tight">
                    <span className="truncate font-medium">{user.username}</span>
                    <span className="text-muted-foreground truncate text-xs">{t(ROLE_LABEL[user.role])}</span>
                  </div>
                  <ChevronsUpDownIcon className="ml-auto size-4" />
                </SidebarMenuButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent side="top" align="start" className="w-(--radix-dropdown-menu-trigger-width) min-w-56">
                <DropdownMenuLabel className="text-muted-foreground text-xs font-normal">
                  {t("Signed in as {name}", { name: user.username })}
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild>
                  <Link href="/settings">
                    <KeyRoundIcon /> {t("Change password")}
                  </Link>
                </DropdownMenuItem>
                {/* A link and nothing else (#162): prisma-web is free software and asks for nothing. Nothing
                    is fetched from the donation site; the page only opens it when it is followed. */}
                <DropdownMenuItem asChild>
                  <a href="https://buymeacoffee.com/andrediashexa" target="_blank" rel="noopener noreferrer">
                    <HeartIcon /> {t("Support the project")}
                  </a>
                </DropdownMenuItem>
                <DropdownMenuItem variant="destructive" onSelect={logout}>
                  <LogOutIcon /> {t("Sign out")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  )
}
