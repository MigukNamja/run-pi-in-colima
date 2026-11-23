import * as React from "react"

import { StatusDot, type StatusDotTone } from "@/components/status-dot"
import { cn } from "@/lib/utils"

function Pill({
  className,
  dot,
  pulse = false,
  children,
  ...props
}: React.ComponentProps<"span"> & {
  /** Render a leading StatusDot in this tone. Omit for a plain chip. */
  dot?: StatusDotTone
  /** Pulse the dot to mark a transitioning state. Ignored without `dot`. */
  pulse?: boolean
}) {
  return (
    <span
      data-slot="pill"
      className={cn(
        "inline-flex h-5 items-center gap-1.5 rounded-full bg-muted px-2 text-ui font-medium whitespace-nowrap text-muted-foreground",
        className
      )}
      {...props}
    >
      {dot ? <StatusDot tone={dot} pulse={pulse} /> : null}
      {children}
    </span>
  )
}

export { Pill }
