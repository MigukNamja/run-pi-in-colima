import { MessageSquareIcon } from 'lucide-react'
import type { GithubItem } from '@open-mercato/cezar-api-client'
import { cn } from '@/lib/utils'

/** Glyph + tone shared by the list row's compact indicator and the detail pane's full badge
 *  (#400) — one source of truth so the two surfaces can't drift out of sync. */
export type Checks = NonNullable<GithubItem['checks']>
export const CHECKS_GLYPH: Record<Checks, string> = { passing: '✓', failing: '✗', pending: '○' }
export const CHECKS_TONE: Record<Checks, string> = {
  passing: 'text-success',
  failing: 'text-danger',
  pending: 'text-muted-foreground',
}

/** The comment-count badge (#499): a muted speech-bubble glyph + count, shown on issue/PR rows
 *  and in the detail meta line. Renders nothing for a zero (or absent) count, so quiet items look
 *  exactly as they did before real counts arrived. Shared so the row and detail can't drift. */
export function CommentCount({ count }: { count: number }) {
  if (!count) return null
  return (
    <span
      data-slot="gh-comment-count"
      data-count={count}
      aria-label={`${count} comment${count === 1 ? '' : 's'}`}
      className="inline-flex shrink-0 items-center gap-0.5"
    >
      <MessageSquareIcon aria-hidden="true" className="size-3" />
      {count}
    </span>
  )
}

/** The checks badge — the legacy tab's three phrases, tinted by outcome. Links out
 *  to the PR's checks tab on GitHub (issue #415) when a URL is available. */
export function ChecksBadge({ checks, url }: { checks: Checks; url?: string }) {
  const className = cn('text-meta font-medium', CHECKS_TONE[checks], url && 'hover:underline')
  const label = `${CHECKS_GLYPH[checks]} checks ${checks}`

  if (!url) {
    return (
      <span data-slot="gh-checks" data-checks={checks} className={className}>
        {label}
      </span>
    )
  }

  return (
    <a
      href={`${url}/checks`}
      target="_blank"
      rel="noopener noreferrer"
      data-slot="gh-checks"
      data-checks={checks}
      className={className}
    >
      {label}
    </a>
  )
}

/** The PR row's compact checks indicator (#400) — same tones as `ChecksBadge`, just the glyph
 *  (the row is too narrow for the full phrase). Issues never have `checks`, so this only ever
 *  shows up on PR rows. */
export function ChecksGlyph({ checks }: { checks: Checks }) {
  return (
    <span
      data-slot="gh-row-checks"
      data-checks={checks}
      title={`checks ${checks}`}
      aria-label={`checks ${checks}`}
      className={cn('shrink-0 font-sans text-meta font-semibold', CHECKS_TONE[checks])}
    >
      {CHECKS_GLYPH[checks]}
    </span>
  )
}
