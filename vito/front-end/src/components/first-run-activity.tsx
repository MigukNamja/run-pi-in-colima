import { ArrowRightIcon, MessageSquareIcon } from 'lucide-react'
import * as React from 'react'
import { useRepo, useRuns, useSkills } from '@/api/queries'
import type { GithubItem } from '@open-mercato/cezar-api-client'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { Link } from '@/lib/project-router'
import { newTaskPrefillHref } from '@/routes/new-task-params'
import { shortAge } from '@/lib/format'
import { githubTaskRef } from '@/lib/github-task'
import { labelChipStyle } from '@/routes/github/github-filter'
import { cn } from '@/lib/utils'
import { chip } from '@/components/first-run-shared'

const ACTIVITY_DAYS = 30
const ACTIVITY_MAX_SQUARES = 6

/** Tasks per day over the last month — the project's pulse. Shown only once there is history
 *  (an empty month of bars would say "nothing happens here"), so a brand-new project never sees it. */
export function ActivityStrip() {
  const runs = useRuns()
  const days = React.useMemo(() => {
    const today = new Date()
    today.setHours(0, 0, 0, 0)
    const buckets = Array.from({ length: ACTIVITY_DAYS }, (_, i) => {
      const date = new Date(today)
      date.setDate(today.getDate() - (ACTIVITY_DAYS - 1 - i))
      return { date, count: 0 }
    })
    const first = buckets[0]?.date.getTime() ?? 0
    for (const run of runs.data ?? []) {
      const at = new Date(run.createdAt)
      at.setHours(0, 0, 0, 0)
      const index = Math.round((at.getTime() - first) / 86_400_000)
      const bucket = buckets[index]
      if (bucket) bucket.count += 1
    }
    return buckets
  }, [runs.data])
  const total = days.reduce((sum, day) => sum + day.count, 0)
  if (total === 0) return null
  const max = Math.max(1, ...days.map((day) => day.count))
  const squares = (count: number) => (count === 0 ? 0 : Math.max(1, Math.round((count / max) * Math.min(max, ACTIVITY_MAX_SQUARES))))
  const label = (date: Date) => date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  return (
    <div data-slot="activity-strip" className="mt-12 w-full">
      <div className="mb-3 flex items-baseline justify-between text-ui">
        <span className="text-soft-foreground">Activity</span>
        <span className="text-soft-foreground">
          {total} {total === 1 ? 'task' : 'tasks'} in the last {ACTIVITY_DAYS} days
        </span>
      </div>
      <TooltipProvider delayDuration={100}>
        <div className="flex items-end justify-between" role="img" aria-label={`${total} tasks in the last ${ACTIVITY_DAYS} days`}>
          {days.map((day) => (
            <Tooltip key={day.date.toISOString()}>
              <TooltipTrigger asChild>
                <span className="flex flex-col-reverse gap-1 py-1">
                  {Array.from({ length: Math.max(1, squares(day.count)) }, (_, i) => (
                    <span key={i} className={cn('size-2.5 rounded-[3px]', day.count > 0 ? 'bg-violet' : 'bg-muted')} />
                  ))}
                </span>
              </TooltipTrigger>
              <TooltipContent>{`${label(day.date)}: ${day.count} ${day.count === 1 ? 'task' : 'tasks'}`}</TooltipContent>
            </Tooltip>
          ))}
        </div>
      </TooltipProvider>
      <div className="mt-2 flex justify-between font-mono text-micro text-soft-foreground">
        {days.filter((_, i) => i % 7 === 1 || i === ACTIVITY_DAYS - 1).map((day) => (
          <span key={day.date.toISOString()}>{label(day.date)}</span>
        ))}
      </div>
    </div>
  )
}

/** Something real to start from: the repository's open issues when GitHub answers, else the
 *  project's skills. Both are one click into the composer; nothing is stored. */
export function StartFrom({ fresh, issues, colors }: { fresh: boolean; issues: GithubItem[]; colors: Record<string, string> }) {
  const repo = useRepo()
  const commits = repo.data?.info && !fresh ? repo.data.log.slice(0, 3) : []
  const skills = useSkills(issues.length === 0 && commits.length === 0)
  const picks = pickSkills(skills.data ?? [])
  if (issues.length > 0) {
    return (
      <StartSection label="Or pick up an issue" slot="issues">
        <ul className="w-full divide-y divide-border rounded-xl border border-border bg-card p-1.5 text-left">
          {issues.map((item) => (
            <li key={item.number} className="first:[&>a]:rounded-t-lg last:[&>a]:rounded-b-lg">
              <Link
                to={newTaskPrefillHref({ ref: githubTaskRef(item) })}
                className="group flex flex-col gap-1.5 px-3 py-2.5 transition-colors hover:bg-muted"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span className="min-w-0 truncate text-body text-foreground">{item.title}</span>
                  <ArrowRightIcon className="ml-auto size-3.5 shrink-0 text-soft-foreground opacity-0 transition-opacity group-hover:opacity-100" aria-hidden="true" />
                </span>
                <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-meta text-soft-foreground">
                  <span className="font-mono">#{item.number}</span>
                  <span>{item.author}</span>
                  <span>{shortAge(item.createdAt)} ago</span>
                  {item.comments > 0 ? (
                    <span className="inline-flex items-center gap-1">
                      <MessageSquareIcon className="size-3" aria-hidden="true" />
                      {item.comments}
                    </span>
                  ) : null}
                  {item.labels.map((label) => (
                    <span key={label} style={labelChipStyle(colors[label])} className="rounded-full border px-1.5 py-px text-micro">
                      {label}
                    </span>
                  ))}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </StartSection>
    )
  }
  if (commits.length > 0) {
    return (
      <StartSection label="Or continue recent work" slot="commits">
        <ul className="w-full divide-y divide-border rounded-xl border border-border bg-card p-1.5 text-left">
          {commits.map((commit) => (
            <li key={commit.hash} className="first:[&>a]:rounded-t-lg last:[&>a]:rounded-b-lg">
              <Link
                to={newTaskPrefillHref({ ref: `Continue the work from commit ${commit.hash} (${commit.subject}).` })}
                className="group flex flex-col gap-1 px-3 py-2.5 transition-colors hover:bg-muted"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span className="min-w-0 truncate text-body text-foreground">{commit.subject}</span>
                  <ArrowRightIcon className="ml-auto size-3.5 shrink-0 text-soft-foreground opacity-0 transition-opacity group-hover:opacity-100" aria-hidden="true" />
                </span>
                <span className="flex items-center gap-2 text-meta text-soft-foreground">
                  <span className="font-mono">{commit.hash}</span>
                  <span>{commit.author}</span>
                  <span>{commit.when}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </StartSection>
    )
  }
  if (picks.length > 0) {
    return (
      <StartSection label="Or start with a skill" slot="skills">
        <div className="flex flex-wrap justify-center gap-2">
          {picks.map((skill) => (
            <Link key={skill.name} to={newTaskPrefillHref({ skill: skill.name })} className={chip} title={skill.description}>
              {skill.name}
            </Link>
          ))}
        </div>
      </StartSection>
    )
  }
  return null
}

function StartSection({ label, slot, children }: { label: string; slot: string; children: React.ReactNode }) {
  return (
    <div data-slot="start-from" data-start-from={slot} className="mt-14 flex w-full flex-col items-center gap-3">
      <div className="text-ui text-soft-foreground">{label}</div>
      {children}
    </div>
  )
}

/** Up to four skills, the project's own before the user's global ones. */
function pickSkills<T extends { name: string; source: string }>(skills: readonly T[]): T[] {
  const own = skills.filter((skill) => skill.source !== 'global' && skill.source !== 'builtin')
  const rest = skills.filter((skill) => skill.source === 'global')
  return [...own, ...rest].slice(0, 4)
}
