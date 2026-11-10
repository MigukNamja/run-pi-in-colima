import { useParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'

import { runQueryOptions } from '@/api/queries'
import type { ApiRun } from '@open-mercato/cezar-api-client'
import { CenteredState } from '@/components/centered-state'
import { StatusDot } from '@/components/status-dot'
import { statusLabel, statusTone } from '@/lib/automation-format'
import { shortAge } from '@/lib/format'

const RUN_POLL_MS = 4000

const TERMINAL_RUN_STATUSES = ['done', 'failed', 'cancelled'] as const

/**
 * The facts page's polling rule: every few seconds while the run can still move, never once it
 * is terminal. Exported so the polling contract is testable without a server.
 */
export function runPollInterval(status: string | undefined): number | false {
  return status !== undefined && (TERMINAL_RUN_STATUSES as readonly string[]).includes(status) ? false : RUN_POLL_MS
}

function FactRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div data-slot="run-fact" className="flex items-baseline gap-3 py-1.5 text-sm max-md:flex-col max-md:gap-0.5">
      <dt className="w-28 shrink-0 text-xs font-medium uppercase tracking-wide text-muted-foreground max-md:w-auto">
        {label}
      </dt>
      <dd className="min-w-0 flex-1 break-words text-foreground">{children}</dd>
    </div>
  )
}

function TimestampFact({ label, iso }: { label: string; iso: string | undefined }) {
  return (
    <FactRow label={label}>
      {iso ? (
        <time dateTime={iso} title={iso}>
          {iso} <span className="text-muted-foreground">({shortAge(iso)} ago)</span>
        </time>
      ) : (
        <span className="text-muted-foreground">—</span>
      )}
    </FactRow>
  )
}

/**
 * The run's facts, and only the run's facts — status, task, model, branch, worktree, container,
 * timestamps, attachment names. No transcript, diff, terminal or composer: those reads are the
 * reads this steward cannot answer, so this page never fires them.
 */
export function RunFacts({ run }: { run: ApiRun }) {
  const failed = run.status === 'failed'
  return (
    <div data-route="task-facts" className="mx-auto w-full max-w-2xl px-6 py-10 max-md:px-4">
      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-balance text-foreground">{run.title}</h1>
        <p data-slot="run-facts-status" className="mt-2 inline-flex items-center gap-2 text-sm text-muted-foreground">
          <StatusDot tone={statusTone(run.status)} pulse={run.status === 'running'} />
          {statusLabel(run.status)}
        </p>
      </header>
      <dl data-slot="run-facts" className="divide-y divide-border rounded-lg border bg-card px-4 py-2">
        <FactRow label="Task">
          <span className="whitespace-pre-wrap">{run.task}</span>
        </FactRow>
        <FactRow label="Model">{run.model ?? <span className="text-muted-foreground">—</span>}</FactRow>
        <FactRow label="Branch">
          {run.branch ? <code className="text-xs">{run.branch}</code> : <span className="text-muted-foreground">—</span>}
        </FactRow>
        <FactRow label="Worktree">
          {run.worktreePath ? (
            <code className="text-xs">{run.worktreePath}</code>
          ) : (
            <span className="text-muted-foreground">—</span>
          )}
        </FactRow>
        <FactRow label="Container">
          {run.container?.name ? (
            <code className="text-xs">{run.container.name}</code>
          ) : (
            <span className="text-muted-foreground">—</span>
          )}
        </FactRow>
        <FactRow label="Attachments">
          {run.taskImages?.length ? (
            <ul className="flex flex-wrap gap-1.5">
              {run.taskImages.map((name) => (
                <li key={name} className="rounded border bg-muted px-1.5 py-0.5 text-xs">
                  {name}
                </li>
              ))}
            </ul>
          ) : (
            <span className="text-muted-foreground">—</span>
          )}
        </FactRow>
        <TimestampFact label="Created" iso={run.createdAt} />
        <TimestampFact label="Started" iso={run.startedAt} />
        <TimestampFact label="Finished" iso={run.finishedAt} />
      </dl>
      {failed && run.error ? (
        <p
          data-slot="run-facts-error"
          role="alert"
          className="mt-4 whitespace-pre-wrap rounded-lg border border-danger/20 bg-danger/10 px-4 py-3 text-sm text-danger"
        >
          {run.error}
        </p>
      ) : null}
    </div>
  )
}

/**
 * `/tasks/:id` — the Vito steward's run page. It polls `GET /api/v1/runs/:id` every few seconds
 * and stops at a terminal status; a `view` deep link lands here too, because every workspace
 * view beyond the facts is a read this steward does not answer.
 */
export function TaskWorkspaceRoute({ view: _view }: { view?: string }) {
  const { id } = useParams<{ id: string }>()
  const run = useQuery({ ...runQueryOptions(id ?? ''), enabled: Boolean(id), refetchInterval: (query) => runPollInterval(query.state.data?.status) })

  if (run.isPending) {
    return (
      <CenteredState
        icon={<span className="animate-pulse text-2xl">···</span>}
        title="Loading run"
        subtitle={id ? `Run ${id}` : undefined}
      />
    )
  }
  if (run.isError) {
    const status = run.error instanceof ApiError ? run.error.status : 0
    return (
      <CenteredState
        icon={<span aria-hidden>?</span>}
        tone={status === 404 ? 'neutral' : 'danger'}
        title={status === 404 ? 'No such run' : 'The run could not be loaded'}
        subtitle={
          status === 404
            ? 'The steward has no record under this id — it may not have started, or the id is wrong.'
            : run.error instanceof Error
              ? run.error.message
              : 'The steward did not answer.'
        }
      />
    )
  }
  return <RunFacts run={run.data} />
}
