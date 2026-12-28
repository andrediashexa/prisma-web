import { HelpMark } from "@/components/ui/help-mark"

/**
 * A page's title and its actions. A short description, or one with figures, is a muted line under
 * the title; a long explanation sits behind a help mark beside it (#170).
 */
export function PageHeader({
  title,
  description,
  children,
}: {
  title: string
  description?: string
  children?: React.ReactNode
}) {
  const help = !!description && description.length > 48 && !/\d/.test(description)
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div className="space-y-1">
        <div className="flex items-center gap-1.5">
          <h1 className="text-xl font-semibold">{title}</h1>
          {help && <HelpMark>{description}</HelpMark>}
        </div>
        {description && !help && <p className="text-muted-foreground text-sm">{description}</p>}
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  )
}
