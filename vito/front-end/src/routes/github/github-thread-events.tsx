import { ExternalLinkIcon } from 'lucide-react'
import type { GithubTimelineEvent, GithubTimelineEventKind } from '@open-mercato/cezar-api-client'
import { shortAge } from '@/lib/format'
import { cn } from '@/lib/utils'
import { labelChipStyle } from './github-filter'
import { CHECKS_GLYPH, CHECKS_TONE } from './github-checks'

/** Per-kind glyph. Deliberately text glyphs rather than icon components: `EventRow` is a single
 *  muted line and an icon set would pull it visually level with the comment cards it sits
 *  between. */
export const EVENT_GLYPH: Record<GithubTimelineEventKind, string> = {
  committed: '⚙',
  labeled: '◆',
  unlabeled: '◇',
  assigned: '◍',
  unassigned: '◌',
  merged: '⑃',
  closed: '⊘',
  reopened: '⊙',
  head_ref_force_pushed: '↻',
  'cross-referenced': '↗',
  renamed: '✎',
}

/**
 * One timeline event — deliberately NOT a `ThreadEntry`: single line, muted, no card, no avatar
 * block, so events read as connective tissue between comments rather than competing with them.
 * Mirrors github.com's density.
 */
export function EventRow({ event, colors }: { event: GithubTimelineEvent; colors: Record<string, string> }) {
  return (
    <li
      data-slot="gh-event-row"
      data-kind={event.kind}
      className={cn(
        'flex min-w-0 items-center gap-1.5 font-mono text-meta text-soft-foreground',
        event.kind === 'merged' && 'text-accent-foreground',
      )}
    >
      <span aria-hidden="true" className="shrink-0">
        {EVENT_GLYPH[event.kind]}
      </span>
      <span className="font-sans font-medium text-foreground">{event.actor}</span>
      <EventPhrase event={event} colors={colors} />
      <span className="shrink-0">{shortAge(event.createdAt)}</span>
      {event.url ? (
        <a
          href={event.url}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`open ${event.kind} on GitHub`}
          className="ml-auto shrink-0 text-muted-foreground hover:text-foreground"
        >
          <ExternalLinkIcon aria-hidden="true" className="size-2.5" />
        </a>
      ) : null}
    </li>
  )
}

/** The kind-specific middle of an event row. Split out so `EventRow` stays a layout shell and
 *  each phrase can be asserted on its own in tests. */
function EventPhrase({ event, colors }: { event: GithubTimelineEvent; colors: Record<string, string> }) {
  switch (event.kind) {
    case 'committed':
      return (
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="shrink-0">committed</span>
          {event.sha ? <span className="shrink-0 text-muted-foreground">{event.sha.slice(0, 7)}</span> : null}
          {event.message ? (
            <span className="truncate font-sans text-foreground">{event.message}</span>
          ) : null}
          <CommitChecks checks={event.checks} />
        </span>
      )
    case 'labeled':
    case 'unlabeled':
      return (
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="shrink-0">{event.kind === 'labeled' ? 'added the' : 'removed the'}</span>
          {event.label ? (
            <span
              data-slot="gh-event-label"
              style={labelChipStyle(event.label.color ?? colors[event.label.name])}
              className="max-w-[12rem] truncate rounded-full border px-1.5 py-px font-sans text-micro"
            >
              {event.label.name}
            </span>
          ) : null}
          <span className="shrink-0">label</span>
        </span>
      )
    case 'assigned':
    case 'unassigned':
      return (
        <span className="truncate">
          {event.kind === 'assigned' ? 'assigned' : 'unassigned'} {event.subject ?? 'someone'}
        </span>
      )
    case 'merged':
      return <span>merged this</span>
    case 'closed':
      return <span>closed this</span>
    case 'reopened':
      return <span>reopened this</span>
    case 'head_ref_force_pushed':
      return <span>force-pushed</span>
    case 'renamed':
      return <span className="truncate">renamed this to {event.subject ?? '—'}</span>
    case 'cross-referenced':
      return (
        <span className="truncate">
          referenced this in {event.refNumber ? `#${event.refNumber}` : 'another thread'}
          {event.refTitle ? ` ${event.refTitle}` : ''}
        </span>
      )
  }
}

/** The rolled-up CI glyph on a commit row (#525) — reuses `CHECKS_GLYPH`/`CHECKS_TONE`, the same
 *  source of truth as the list row's indicator and the detail pane's badge.
 *
 *  Renders nothing for BOTH `null` (the commit has no CI configured) and `undefined` (the rollup
 *  query failed or was skipped). The two are deliberately distinct values on the wire even though
 *  they look identical here — absence of a glyph should not have to mean "we know there is no CI". */
function CommitChecks({ checks }: { checks: GithubTimelineEvent['checks'] }) {
  if (!checks) return null
  return (
    <span
      data-slot="gh-commit-checks"
      data-checks={checks}
      aria-label={`checks ${checks}`}
      className={cn('shrink-0', CHECKS_TONE[checks])}
    >
      {CHECKS_GLYPH[checks]}
    </span>
  )
}
