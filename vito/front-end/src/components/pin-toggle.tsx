import { PinIcon } from 'lucide-react'
import { IconTooltip } from '@/components/ui/icon-tooltip'
import { cn } from '@/lib/utils'

/**
 * The pin control (#935) — one button, shared by every surface that lists a task: the sidebar
 * quick-list row, the Tasks table row, the mobile card. (The thread header has its own icon
 * button for it, styled ON with the same `TOGGLE_ON_CLASS`.)
 *
 * Shared rather than re-styled per surface for the reason the status dot is: a pin is one idea,
 * and three hand-rolled variants of it would drift into three different meanings of "filled".
 * The filled pin means pinned, the outline one means "pinnable"; the surface decides only when
 * the outline is *visible* (a row reveals it on hover so it is not permanently busy — see the
 * width-priority rule in `task-quick-list.tsx`) by passing its own classes.
 *
 * `stopPropagation` because two of the three surfaces are row-click navigation targets: the
 * click belongs to the pin, not to "open the task".
 */
/**
 * The ON state of every icon toggle — pinned, unread, archived: the icon turns violet and its
 * shape fills with a translucent violet. One pattern, so a reader learns it once. Translucent
 * rather than solid because a solid fill erases the inner lines of an envelope or an archive box
 * (the pin, which has none, reads the same either way). Pair it with `aria-pressed`.
 */
export const TOGGLE_ON_CLASS = 'text-violet hover:text-violet [&_svg]:fill-violet/25'
/** The same ON state for an icon on its own — a menu row, whose label must keep its own colour. */
export const TOGGLE_ON_ICON_CLASS = 'text-violet fill-violet/25'

export function PinToggle({
  pinned,
  onToggle,
  className,
}: {
  pinned: boolean
  /** Called with the state the user is asking for — `true` to pin, `false` to unpin. */
  onToggle: (pinned: boolean) => void
  className?: string
}) {
  return (
    <IconTooltip label={pinned ? 'Unpin from the top of the list' : 'Pin to the top of the list'}>
      <button
        type="button"
        data-slot="pin-toggle"
        data-pinned={pinned ? 'true' : undefined}
        aria-pressed={pinned}
        aria-label={pinned ? 'Unpin task' : 'Pin task'}
        onClick={(event) => {
          event.stopPropagation()
          onToggle(!pinned)
        }}
        className={cn(
          'inline-flex size-5 shrink-0 items-center justify-center rounded-sm text-soft-foreground transition-colors hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none',
          pinned && TOGGLE_ON_CLASS,
          className,
        )}
      >
        <PinIcon className="size-3" aria-hidden="true" />
      </button>
    </IconTooltip>
  )
}
