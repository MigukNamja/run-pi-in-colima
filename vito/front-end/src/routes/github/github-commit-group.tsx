import { useState } from 'react'
import type { GithubTimelineEvent } from '@open-mercato/cezar-api-client'
import { shortAge } from '@/lib/format'
import { EVENT_GLYPH, EventRow } from './github-thread-events'

/** A collapsed run of consecutive commits — `{actor} added {n} commits`, expanding to the
 *  individual rows, each of which keeps its own message and CI glyph. */
export function CommitGroup({ commits, colors }: { commits: GithubTimelineEvent[]; colors: Record<string, string> }) {
  const [open, setOpen] = useState(false)
  const actor = commits[0]?.actor ?? '?'

  if (open) {
    return (
      <>
        <li data-slot="gh-commit-group" data-open="true" className="min-w-0">
          <button
            type="button"
            aria-expanded={true}
            onClick={() => setOpen(false)}
            className="flex items-center gap-1.5 font-mono text-meta text-soft-foreground hover:text-foreground"
          >
            <span aria-hidden="true">{EVENT_GLYPH.committed}</span>
            <span className="font-sans font-medium text-foreground">{actor}</span>
            <span>added {commits.length} commits</span>
          </button>
        </li>
        {commits.map((commit) => (
          <EventRow key={commit.id} event={commit} colors={colors} />
        ))}
      </>
    )
  }

  return (
    <li data-slot="gh-commit-group" data-open="false" className="min-w-0">
      <button
        type="button"
        aria-expanded={false}
        onClick={() => setOpen(true)}
        className="flex items-center gap-1.5 font-mono text-meta text-soft-foreground hover:text-foreground"
      >
        <span aria-hidden="true">{EVENT_GLYPH.committed}</span>
        <span className="font-sans font-medium text-foreground">{actor}</span>
        <span>added {commits.length} commits</span>
        <span className="shrink-0">{shortAge(commits[commits.length - 1]!.createdAt)}</span>
      </button>
    </li>
  )
}
