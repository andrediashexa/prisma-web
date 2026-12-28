import { useT } from "@/components/i18n-provider"
import { Badge } from "@/components/ui/badge"
import { tx } from "@/lib/i18n"

export const ACTION_LABEL: Record<string, string> = {
  "auth.login": tx("login"),
  "auth.login_blocked": tx("login blocked"),
  "auth.logout": tx("logout"),
  "auth.password_change": tx("password change"),
  "user.bootstrap": tx("initial admin"),
  "user.create": tx("created user"),
  "user.update": tx("updated user"),
  "user.delete": tx("deleted user"),
  "user.access.grant": tx("router access"),
  "user.access.revoke": tx("router access removed"),
  "system.update": tx("prisma-web update"),
  "router.interface.update": tx("updated interface"),
  "router.command": tx("command"),
  "router.clear": tx("clear"),
  "router.log_watch": tx("live log"),
  "router.translation": tx("translation lookup"),
  "router.system.reboot": tx("reboot"),
  "router.system.shutdown": tx("shutdown"),
  "router.system.restart-dataplane": tx("dataplane restart"),
  "router.system.upgrade": tx("upgrade"),
  "router.system.upgrade-check": tx("upgrade check"),
  "router.system.reboot_scheduled": tx("scheduled reboot"),
  "router.ipsec_pki.import": tx("imported certificate"),
  "router.ipsec_pki.delete": tx("removed certificate"),
  "router.pppoe-history": tx("PPPoE history search"),
  "config.commit": tx("commit"),
  "config.commit_scheduled": tx("scheduled commit"),
  "config.confirm": tx("confirmed commit"),
  "config.save": tx("saved configuration"),
  "box.commit": tx("commit on device"),
  "box.confirm-pending": tx("commit confirmed on device"),
  "box.confirmed": tx("confirmed on device"),
  "box.rolled-back": tx("automatic rollback"),
  "box.saved": tx("saved on device"),
  "router.create": tx("added router"),
  "router.update": tx("updated router"),
  "router.delete": tx("removed router"),
}

export function AuditActionBadge({ action, success }: { action: string; success: boolean }) {
  const { t } = useT()
  const label = ACTION_LABEL[action] ? t(ACTION_LABEL[action]) : action
  if (!success) return <Badge variant="destructive">{label} · {t("failed")}</Badge>
  if (action === "box.rolled-back") return <Badge variant="destructive">{label}</Badge>
  const tone = action.startsWith("config.") || action.startsWith("box.")
    ? "bg-chart-1/15 text-primary-ink"
    : action.startsWith("router.")
      ? "bg-chart-2/15 text-chart-2"
      : action.startsWith("user.")
        ? "bg-chart-4/20 text-amber-700 dark:text-chart-4"
        : ""
  return (
    <Badge variant="secondary" className={tone}>
      {label}
    </Badge>
  )
}
