import { useQueryClient } from '@tanstack/react-query'
import { CircleDotIcon, GitPullRequestIcon } from 'lucide-react'
import { memo, type DragEvent } from 'react'
import { Link } from '@/lib/project-router'
import { getGithubComments } from '@/api/client'
import { queryKeys } from '@/api/queries'
import type { GithubItem } from '@open-mercato/cezar-api-client'
import { shortAge } from '@/lib/format'
import { githubTaskPrompt } from '@/lib/github-task'
import { cn } from '@/lib/utils'
import { IssueOwnership } from './issue-ownership'
import { SwipeReveal, useRowSwipe } from './swipe-launch'
import { ChecksGlyph, CommentCount } from './github-checks'
import { LabelChip } from './github-label'
import type { GithubView } from './github-route-hooks'

export interface GithubRowProps {
  item: GithubItem
  view: GithubView
  colors: Record<string, string>
  active: boolean
  queued: boolean
  /** Resolved checks glyph — the lazily-hydrated value overrides the list's `null` (#664). */
  checks?: GithubItem['checks']
  /** Touch swipe-left opens the run launcher for this row. Must be referentially stable. */
  onSwipe?: (item: GithubItem) => void
}

/**
 * Memoized, but not virtualized: a row's height depends on whether it carries labels and how many
 * lines they wrap to, so there is no fixed row height to window by. `colors` is rebuilt every
 * render of the page, so only the entries for this row's own labels are compared.
 */
export const GithubRow = memo(function GithubRow({
  item,
  view,
  colors,
  active,
  queued,
  checks,
  onSwipe,
}: GithubRowProps) {
  const Icon = item.kind === 'issue' ? CircleDotIcon : GitPullRequestIcon
  const queryClient = useQueryClient()
  const swipe = useRowSwipe(() => onSwipe?.(item))

  const prefetchThread = () => {
    void queryClient.prefetchQuery({
      queryKey: queryKeys.githubComments(item.kind, item.number),
      queryFn: ({ signal }) => getGithubComments(item.kind, item.number, {}, { signal }),
      staleTime: 60_000,
    })
  }

  const onDragStart = (event: DragEvent) => {
    try {
      event.dataTransfer.setData('text/plain', githubTaskPrompt(item))
      event.dataTransfer.effectAllowed = 'copy'
    } catch {
    }
  }

  return (
    <li className={cn('relative rounded-md', swipe.offset !== 0 && 'overflow-hidden')}>
      {onSwipe ? <SwipeReveal offset={swipe.offset} /> : null}
      <Link
        to={`${view === 'issues' ? '/github/issues' : '/github/prs'}/${item.number}`}
        draggable
        onDragStart={onDragStart}
        {...(onSwipe ? swipe.handlers : {})}
        style={swipe.offset ? { transform: `translateX(${swipe.offset}px)` } : undefined}
        onMouseEnter={prefetchThread}
        onFocus={prefetchThread}
        data-slot="gh-row"
        data-number={item.number}
        aria-current={active ? 'page' : undefined}
        title="Drag into the composer to prefill a task"
        className={cn(
          'relative flex touch-pan-y flex-col gap-1 rounded-md bg-background px-2.5 py-2 transition-colors hover:bg-muted',
          active && 'bg-muted',
        )}
      >
        <span className="flex min-w-0 items-center gap-2">
          <Icon
            aria-hidden="true"
            className={cn('size-3.5 shrink-0', item.kind === 'issue' ? 'text-success' : 'text-violet')}
          />
          <span className={cn('min-w-0 truncate text-ui font-medium', active && 'font-semibold')}>
            {item.title}
          </span>
        </span>
        <span className="flex items-center gap-2 pl-[22px] font-mono text-micro text-muted-foreground">
          <span>#{item.number}</span>
          <span className="min-w-0 truncate">{item.author}</span>
          <span>{shortAge(item.createdAt)}</span>
          <CommentCount count={item.comments} />
          {checks ? <ChecksGlyph checks={checks} /> : null}
          {queued ? (
            <span data-slot="gh-queued-flag" className="font-sans font-medium text-violet">
              ↗ run queued
            </span>
          ) : null}
        </span>
        {item.labels.length > 0 ? (
          <span className="flex flex-wrap gap-1 pl-[22px]">
            {item.labels.map((label) => (
              <LabelChip key={label} label={label} color={colors[label]} />
            ))}
          </span>
        ) : null}
      </Link>
      <IssueOwnership item={item} />
    </li>
  )
}, sameGithubRow)

function sameGithubRow(previous: GithubRowProps, next: GithubRowProps): boolean {
  return (
    previous.item === next.item &&
    previous.view === next.view &&
    previous.active === next.active &&
    previous.queued === next.queued &&
    previous.checks === next.checks &&
    previous.onSwipe === next.onSwipe &&
    next.item.labels.every((label) => previous.colors[label] === next.colors[label])
  )
}
