import { ArrowLeftIcon, ExternalLinkIcon } from 'lucide-react'
import { type ReactNode } from 'react'
import { Link } from '@/lib/project-router'
import { useGithubComments } from '@/api/queries'
import type { GithubItem } from '@open-mercato/cezar-api-client'
import { TabLink } from '@/components/tab-link'
import { shortAge } from '@/lib/format'
import { isHttpUrl } from '@/lib/utils'
import { GithubMarkdown as Markdown } from './github-markdown'
import { ChecksBadge, CommentCount } from './github-checks'
import { LabelChip } from './github-label'
import { GithubMergeBox } from './github-merge-box'
import { PrImpactControl } from './github-merge-parts'
import { GithubPrChanges } from './github-pr-changes'
import { GithubThread } from './github-thread'
import { GithubRelatedTasks } from './related-tasks'

export function GithubDetail({
  item,
  listPath,
  colors,
  children,
  changes,
  checks,
}: {
  item: GithubItem
  listPath: string
  colors: Record<string, string>
  children: ReactNode
  changes: boolean
  /** Resolved checks glyph — the lazily-hydrated value overrides the list's `null` (#664). */
  checks?: GithubItem['checks']
}) {
  const kindWord = item.kind === 'pr' ? 'pull request' : 'issue'
  const detailQuery = useGithubComments(item.kind, item.number)
  const detailBody = detailQuery.data?.detail?.body ?? item.body
  const detailAdditions = detailQuery.data?.detail?.additions ?? item.additions
  const detailDeletions = detailQuery.data?.detail?.deletions ?? item.deletions
  const hasDiffStat = item.kind === 'pr' && Boolean(detailAdditions || detailDeletions)
  return (
    <article data-slot="gh-detail-inner" className="min-w-0 px-4 py-4 md:px-7 md:py-5">
      <Link
        to={listPath}
        data-slot="gh-back"
        className="mb-3 inline-flex items-center gap-1.5 text-label font-medium text-muted-foreground hover:text-foreground md:hidden"
      >
        <ArrowLeftIcon aria-hidden="true" className="size-3.5" />
        Back to the list
      </Link>

      <p data-slot="gh-meta" className="flex flex-wrap items-center gap-x-1.5 font-mono text-micro text-soft-foreground">
        <span>#{item.number}</span>·<span>{kindWord}</span>·<span>opened by {item.author}</span>·
        <span>{shortAge(item.createdAt)} ago</span>
        {item.comments ? (
          <>
            ·<CommentCount count={item.comments} />
          </>
        ) : null}
        {hasDiffStat ? (
          <>
            ·
            <span data-slot="gh-diffstat">
              <span className="text-success">+{detailAdditions ?? 0}</span>{' '}
              <span className="text-danger">−{detailDeletions ?? 0}</span>
            </span>
          </>
        ) : null}
        ·
        {}
        {isHttpUrl(item.url) ? (
          <a
            href={item.url}
            target="_blank"
            rel="noopener noreferrer"
            data-slot="gh-open-link"
            className="inline-flex items-center gap-0.5 text-muted-foreground hover:text-foreground hover:underline"
          >
            open on GitHub
            <ExternalLinkIcon aria-hidden="true" className="size-2.5" />
          </a>
        ) : (
          <span data-slot="gh-open-link" className="text-muted-foreground">
            open on GitHub
          </span>
        )}
      </p>

      <h2 className="mt-2 text-xl leading-snug font-semibold">{item.title}</h2>

      {item.kind === 'pr' ? (
        <nav aria-label="Pull request detail" className="mt-4 flex border-b border-border">
          <TabLink to={`/github/prs/${item.number}`} active={!changes}>Conversation</TabLink>
          <TabLink to={`/github/prs/${item.number}/changes`} active={changes}>Changes</TabLink>
        </nav>
      ) : null}

      {item.labels.length > 0 || checks ? (
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          {item.labels.map((label) => (
            <LabelChip key={label} label={label} color={colors[label]} />
          ))}
          {checks ? <ChecksBadge checks={checks} url={item.url} /> : null}
        </div>
      ) : null}

      {changes && item.kind === 'pr' ? <GithubPrChanges item={item} /> : <>
      <div data-slot="gh-body" className="mt-5 text-sm">
        {detailBody ? (
          <Markdown>{detailBody}</Markdown>
        ) : (
          <p className="text-soft-foreground">(no description)</p>
        )}
      </div>

      <GithubThread item={item} colors={colors} />

      {item.kind === 'pr' ? <PrImpactControl number={item.number} /> : null}

      {item.kind === 'pr' ? <GithubMergeBox number={item.number} /> : null}

      {children}
      </>}

      {}
      <GithubRelatedTasks item={item} />
    </article>
  )
}
