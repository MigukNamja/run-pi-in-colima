import { ExternalLinkIcon } from 'lucide-react'
import { useMemo } from 'react'
import { useGithubComments } from '@/api/queries'
import type { GithubItem } from '@open-mercato/cezar-api-client'
import { Skeleton } from '@/components/ui/skeleton'
import { CommitGroup } from './github-commit-group'
import { EventRow } from './github-thread-events'
import { ThreadEntry } from './github-thread-entry'
import { at, groupCommitRuns, type ThreadRow } from './github-thread-rows'

/** The conversation thread (#499): comments (+ PR review summaries) rendered under the body, each
 *  body through the shared `Markdown` component so images and code fences render exactly as the
 *  issue body does. Lazy — only fetched while this detail view is mounted. Everything degrades:
 *  loading → skeleton, unreachable → one-line reason + "open on GitHub", empty → nothing (the
 *  count badge already said there were none). */
export function GithubThread({ item, colors }: { item: GithubItem; colors: Record<string, string> }) {
  const thread = useGithubComments(item.kind, item.number)
  const data = thread.data

  const entries = useMemo(() => {
    const merged: ThreadRow[] = [
      ...(data?.comments ?? []).map((comment) => ({ row: 'comment' as const, comment })),
      ...(data?.events ?? []).map((event) => ({ row: 'event' as const, event })),
    ]
    const key = (entry: ThreadRow): number => {
      const parsed = Date.parse(at(entry))
      return Number.isNaN(parsed) ? -Infinity : parsed
    }
    return merged.sort((a, b) => key(a) - key(b))
  }, [data?.comments, data?.events])

  if (thread.isPending) {
    return (
      <section data-slot="gh-thread-loading" className="mt-6 border-t border-border pt-5">
        <Skeleton className="mb-3 h-3 w-24" />
        <div className="flex flex-col gap-3">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      </section>
    )
  }

  if (!data || !data.available) {
    const reason = data?.reason ?? (thread.error instanceof Error ? thread.error.message : 'could not load comments')
    return (
      <section data-slot="gh-thread-error" className="mt-6 border-t border-border pt-5 text-label text-muted-foreground">
        <span>Couldn’t load comments — {reason}. </span>
        <a
          href={item.url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-0.5 text-muted-foreground hover:text-foreground hover:underline"
        >
          open on GitHub
          <ExternalLinkIcon aria-hidden="true" className="size-2.5" />
        </a>
      </section>
    )
  }

  if (entries.length === 0) return null

  return (
    <section data-slot="gh-thread" className="mt-6 border-t border-border pt-5">
      <h3
        data-slot="gh-thread-header"
        className="mb-4 eyebrow text-soft-foreground"
      >
        {}
        Activity · {data.comments.length} comment{data.comments.length === 1 ? '' : 's'}
      </h3>
      <ul className="flex flex-col gap-5">
        {groupCommitRuns(entries).map((grouped) =>
          grouped.group === 'commits' ? (
            <CommitGroup key={grouped.commits[0]!.id} commits={grouped.commits} colors={colors} />
          ) : grouped.entry.row === 'comment' ? (
            <ThreadEntry
              key={`${grouped.entry.comment.kind}-${grouped.entry.comment.id}`}
              comment={grouped.entry.comment}
            />
          ) : (
            <EventRow key={grouped.entry.event.id} event={grouped.entry.event} colors={colors} />
          ),
        )}
      </ul>
      {data.truncated ? (
        <a
          href={item.url}
          target="_blank"
          rel="noopener noreferrer"
          data-slot="gh-thread-truncated"
          className="mt-4 inline-flex items-center gap-0.5 text-label text-muted-foreground hover:text-foreground hover:underline"
        >
          thread truncated — open on GitHub
          <ExternalLinkIcon aria-hidden="true" className="size-2.5" />
        </a>
      ) : null}
    </section>
  )
}
