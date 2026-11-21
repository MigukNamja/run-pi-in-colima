import { ExternalLinkIcon } from 'lucide-react'
import { useState } from 'react'
import type { GithubComment } from '@open-mercato/cezar-api-client'
import { shortAge } from '@/lib/format'
import { cn } from '@/lib/utils'
import { GithubMarkdown as Markdown } from './github-markdown'

/** Review-state chip tones — the same success/danger/muted vocabulary the checks badge uses, so
 *  approved reads green and changes-requested reads red without a new color system. */
const REVIEW_CHIP: Record<NonNullable<GithubComment['reviewState']>, { label: string; tone: string }> = {
  approved: { label: 'approved', tone: 'border-success/40 text-success' },
  changes_requested: { label: 'changes requested', tone: 'border-danger/40 text-danger' },
  commented: { label: 'commented', tone: 'border-border text-muted-foreground' },
  dismissed: { label: 'dismissed', tone: 'border-border text-muted-foreground' },
}

/** One thread entry: avatar (letter fallback), author, age, an optional review-state chip, and the
 *  body via the shared `Markdown` component (images/code fences render as in the issue body). */
export function ThreadEntry({ comment }: { comment: GithubComment }) {
  const chip = comment.reviewState ? REVIEW_CHIP[comment.reviewState] : null
  return (
    <li data-slot="gh-thread-entry" data-kind={comment.kind} className="min-w-0">
      <div className="mb-1.5 flex items-center gap-1.5 font-mono text-meta text-soft-foreground">
        <Avatar url={comment.avatarUrl} login={comment.author} />
        <span className="font-sans font-medium text-foreground">{comment.author}</span>
        <span>{shortAge(comment.createdAt)}</span>
        {chip ? (
          <span
            data-slot="gh-review-chip"
            data-review-state={comment.reviewState}
            className={cn('rounded-full border px-1.5 py-px font-sans text-micro font-medium', chip.tone)}
          >
            {chip.label}
          </span>
        ) : null}
        <a
          href={comment.url}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="open comment on GitHub"
          className="ml-auto shrink-0 text-muted-foreground hover:text-foreground"
        >
          <ExternalLinkIcon aria-hidden="true" className="size-2.5" />
        </a>
      </div>
      <div data-slot="gh-thread-body" className="text-sm">
        {comment.body ? <Markdown>{comment.body}</Markdown> : <p className="text-soft-foreground">(no body)</p>}
      </div>
    </li>
  )
}

/** A 16 px comment avatar. Falls back to a letter block when no URL is known or the image fails to
 *  load (private-repo attachments, deleted avatars) — never a broken-image glyph. */
function Avatar({ url, login }: { url?: string; login: string }) {
  const [failed, setFailed] = useState(false)
  if (url && !failed) {
    return (
      <img
        src={url}
        alt=""
        width={16}
        height={16}
        loading="lazy"
        onError={() => setFailed(true)}
        data-slot="gh-avatar"
        className="size-4 shrink-0 rounded-full"
      />
    )
  }
  return (
    <span
      data-slot="gh-avatar-fallback"
      aria-hidden="true"
      className="flex size-4 shrink-0 items-center justify-center rounded-full bg-muted text-[8px] font-semibold text-muted-foreground uppercase"
    >
      {login.slice(0, 1) || '?'}
    </span>
  )
}
