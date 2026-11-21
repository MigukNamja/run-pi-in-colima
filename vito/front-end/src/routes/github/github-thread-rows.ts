import type { GithubComment, GithubTimelineEvent } from '@open-mercato/cezar-api-client'

/** One row in the interleaved thread (#525) — a conversation comment/review, or a timeline event.
 *  A discriminated union rather than a widened `GithubComment['kind']`, so each branch keeps its
 *  own narrowing. */
export type ThreadRow =
  | { row: 'comment'; comment: GithubComment }
  | { row: 'event'; event: GithubTimelineEvent }

/** Sort key for either row shape. */
export const at = (entry: ThreadRow): string =>
  entry.row === 'comment' ? entry.comment.createdAt : entry.event.createdAt

/** A rendered row after commit-run grouping: either a single row, or a run of consecutive commits
 *  by one author that collapses behind an expander. */
export type GroupedRow =
  | { group: 'single'; entry: ThreadRow }
  | { group: 'commits'; commits: GithubTimelineEvent[] }

/**
 * Collapse runs of consecutive `committed` events by the same author (#525), the way github.com
 * does — otherwise a 40-commit PR buries the discussion.
 *
 * Entirely client-side and purely presentational: the wire stays a flat list where every commit
 * keeps its own message and CI glyph, so nothing is lost to a collapse and the heuristic can
 * change without a §2 conversation.
 *
 * A run ends at an author change or at any non-commit row. A run of one is not a group — a lone
 * commit should render as a plain row, not a "1 commit" expander. Exported for unit tests.
 */
export function groupCommitRuns(entries: ThreadRow[]): GroupedRow[] {
  const out: GroupedRow[] = []
  let run: GithubTimelineEvent[] = []

  const flush = () => {
    if (run.length === 0) return
    if (run.length === 1) out.push({ group: 'single', entry: { row: 'event', event: run[0]! } })
    else out.push({ group: 'commits', commits: run })
    run = []
  }

  for (const entry of entries) {
    const isCommit = entry.row === 'event' && entry.event.kind === 'committed'
    if (isCommit && entry.row === 'event') {
      const prev = run[run.length - 1]
      if (prev && prev.actor !== entry.event.actor) flush()
      run.push(entry.event)
      continue
    }
    flush()
    out.push({ group: 'single', entry })
  }
  flush()
  return out
}
