import { useState } from 'react'
import type { ApiRun } from '@open-mercato/cezar-api-client'

import { useProjectRun } from '@/api/queries'
import { ReferenceChip, useCloseReferenceCard } from '@/components/reference-chip'
import { ReferenceOverflow } from '@/components/reference-overflow'
import { useReferenceStatusLookup } from '@/components/reference-status'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toaster'
import { runTitle } from '@/lib/task-groups'
import { prioritizeTaskReferences, taskReferences, type TaskReferenceInput } from '@/lib/tasks-table'
import { useAskAnswer } from '@/routes/task-thread/ask-answer'
import { resolveConflictsPrompt } from '@/routes/task-thread/run-actions'

/**
 * "Resolve conflicts" — the one thing every surface hands to a conflicting chip's panel.
 *
 * One component, and that is the point: the chip was already shared (same orange, same glyph,
 * same words wherever a reference is painted) while the ACTION was the task page's alone. Four
 * copies of "build the prompt, pick the delivery seam, disable it with a reason, toast the
 * failure" is four chances for one page to send differently-worded text or to swallow an error.
 *
 * It is only ever MOUNTED inside an open panel (`conflictAction` is a node, see `ReferenceChip`),
 * which is what lets a hundred-row table pass it per row for free: no delivery exists until a
 * user hovers a chip that is actually conflicting.
 */
export function ResolveConflictsButton({
  run,
  projectId,
  prNumber,
}: {
  run: ApiRun
  /** Named only by a surface standing OUTSIDE this run's project — the global Tasks page, whose
   *  rows span the registry. Elsewhere the scope is already right. */
  projectId?: string
  prNumber?: number
}) {
  const delivery = useAskAnswer(run, projectId)
  const close = useCloseReferenceCard()
  const [busy, setBusy] = useState(false)
  const pending = busy || delivery.isPending
  const blocked = Boolean(delivery.blockedBy)

  const press = async () => {
    if (pending || blocked) return
    const reopened = delivery.mode === 'resume'
    setBusy(true)
    try {
      const failure = await delivery.send(resolveConflictsPrompt(prNumber))
      if (failure) toast(failure, { tone: 'danger' })
      else {
        toast(
          `${reopened ? 'Task reopened' : 'Sent to the task'} — resolving conflicts${
            prNumber ? ` in PR #${prNumber}` : ''
          }`,
        )
        close()
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      {}
      <Button
        type="button"
        size="sm"
        data-slot="reference-conflict-action"
        disabled={blocked || pending}
        onClick={() => void press()}
        className="h-7 w-full text-xs"
      >
        {pending ? 'Sending…' : 'Resolve conflicts'}
      </Button>
      {}
      {blocked && delivery.reason ? <span className="block opacity-70">{delivery.reason}</span> : null}
    </>
  )
}

/**
 * The same button for a row that only has an ID — the cross-project case.
 *
 * The global Tasks index ships a deliberately slim entry (no `steps`, no `runner`), and whether a
 * finished task can be reopened is a question only the full record answers. So it fetches one —
 * but only here, inside a panel that is already open, which is the whole reason the action is a
 * lazily mounted node: a hundred-row table costs nothing until somebody hovers a chip that is
 * actually conflicting, and then costs exactly one record.
 */
export function ResolveConflictsForRun({
  projectId,
  runId,
  prNumber,
}: {
  projectId: string
  runId: string
  prNumber?: number
}) {
  const run = useProjectRun(projectId, runId)
  if (!run.data) {
    return (
      <Button type="button" size="sm" disabled className="h-7 w-full text-xs">
        {run.isError ? 'Unavailable' : 'Loading…'}
      </Button>
    )
  }
  return <ResolveConflictsButton run={run.data} projectId={projectId} prNumber={prNumber} />
}

/** The run a `TaskReferenceChip` paints for: its full record (the chip's own project, from the
 *  provider), or a slim row plus the project it belongs to — the conflict action then loads the
 *  record itself (`ResolveConflictsForRun`). */
type TaskReferenceChipRun =
  | { run: ApiRun; projectId?: undefined }
  | { run: TaskReferenceInput & Parameters<typeof runTitle>[0] & { id: string }; projectId: string }

/**
 * A reference chip for a row that HAS its run record — the chip plus the action, in one call.
 *
 * What the tasks tables render, so a conflicting pull request behaves the same whether the user
 * is looking at the task or at the list it came from. The task page keeps the bare `ReferenceChip`
 * because it builds its own nodes; everywhere else this is the whole of it — one chip, plus a
 * `+N` overflow when the task has further PRs.
 */
export function TaskReferenceChip({
  run,
  reference,
  className,
  compact = false,
  projectId: rowProjectId,
}: TaskReferenceChipRun & {
  reference: { kind: 'PR' | 'Issue'; number?: number; url?: string }
  className?: string
  /** The narrow sidebar row — the chip's own abbreviation. The panel it opens is the full one:
   *  there is room for words in a panel wherever the row it hangs off is. */
  compact?: boolean
}) {
  const statuses = useReferenceStatusLookup()
  const { lookup } = statuses
  const projectId = rowProjectId ?? statuses.projectId
  const additional =
    reference.kind === 'PR'
      ? taskReferences(run).filter(
          (candidate) =>
            candidate.kind === 'PR' &&
            (candidate.number !== reference.number ||
              (!!candidate.url && !!reference.url && candidate.url !== reference.url)),
        )
      : []
  const prioritized =
    reference.number === undefined
      ? [reference, ...additional]
      : prioritizeTaskReferences(
          [{ ...reference, number: reference.number }, ...additional],
          (candidate) =>
            projectId
              ? lookup({ projectId, kind: candidate.kind, number: candidate.number }).status
              : undefined,
        )
  const conflicting = (item: (typeof prioritized)[number]) =>
    item.kind === 'PR' &&
    item.number !== undefined &&
    !!projectId &&
    lookup({ projectId, kind: 'PR', number: item.number }).conflicting === true
  const chips = [...prioritized.filter(conflicting), ...prioritized.filter((item) => !conflicting(item))]
  const [first] = chips
  if (!first) return null
  const conflictActionFor = (item: { number?: number }) =>
    rowProjectId === undefined ? (
      <ResolveConflictsButton run={run as ApiRun} prNumber={item.number} />
    ) : (
      <ResolveConflictsForRun projectId={rowProjectId} runId={run.id} prNumber={item.number} />
    )
  const chip = (
    <ReferenceChip
      reference={first}
      taskTitle={runTitle(run)}
      projectId={rowProjectId}
      conflictAction={conflictActionFor(first)}
      className={className}
      compact={compact}
    />
  )
  if (chips.length === 1) return chip
  return (
    <span data-slot="task-reference-chips" className="flex shrink-0 flex-nowrap items-center gap-1">
      {chip}
      <ReferenceOverflow
        references={chips}
        taskTitle={runTitle(run)}
        hidden={chips.length - 1}
        projectId={rowProjectId}
        conflictActionFor={conflictActionFor}
      />
    </span>
  )
}
