import { queueWaitLabel } from '@/lib/queue-wait-label'
import { MessageSquareTextIcon, SearchXIcon } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useParams } from 'react-router'

import { Link } from '@/lib/project-router'

import { ApiError } from '@/api/client'
import {
  useEditQueuedMessage,
  useMarkRunSeen,
  usePatchRun,
  useRemoveQueuedMessage,
  useRun,
  useProjectRepoBase,
  useRuns,
} from '@/api/queries'
import { useRunHistory, type RunHistoryState } from '@/api/run-history'
import type { ApiRun } from '@open-mercato/cezar-api-client'
import { CenteredState } from '@/components/centered-state'
import { TaskLifecycleCard } from '@/components/worktree-lifecycle-operation'
import { StatusDot } from '@/components/status-dot'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toaster'
import { useKeyboardInsetVar } from '@/lib/keyboard-inset'
import { budgetStop, isAwaitingAnswer, isIdleClosed } from '@/lib/attention'
import { isUnread } from '@/lib/read-state'
import { taskIssueUrl, taskPrUrl } from '@/lib/tasks-table'
import { cn, isHttpUrl } from '@/lib/utils'

import { ThreadArtifactCards } from '../task-assets/thread-artifact-cards'
import { AutoResumeHint } from './auto-resume-hint'
import { useFinishRun } from './use-finish-run'
import { usePromoteRun, useStartRunNow } from './use-start-run-now'
import { E2eSetupVerdict } from './e2e-setup-verdict'
import { useDraft } from './thread-draft'
import { useDiffComments } from './diff-comments'
import { TaskComposer, TaskDock } from './task-composer'
import { WorkingIndicator } from './thread-items'
import { useContinueAction } from './follow-up-engine'
import { useDeliverPrompt } from './deliver-prompt'
import { AgentsDock } from './agents-dock'
import { PlanDock, planCounts } from './plan-dock'
import { SkillsDock } from './skills-dock'
import { collectSkills, collectSubagents, findSubagent, subagentChildren } from './subagent-dock'
import { SubagentSheet } from './subagent-sheet'
import { AcceptCelebration, ReviewPanel } from './review-panel'
import { queuePosition, runActionFlags } from './run-actions'
import { RunHeader } from './run-header'
import { AskCard } from './ask-card'
import { useRunRecordReconcile } from './run-reconcile'
import { ThreadLoading } from './thread-loading'
import { threadRenderMode } from './thread-scroll'
import { JumpToLatestPill, useThreadScroll } from './thread-scroller'
import {
  SessionTranscript,
  buildTranscriptRows,
  mainTranscriptSections,
  type TranscriptMessageActions,
} from './session-transcript'
import {
  latestPlanEntries,
  reduceThread,
  threadFilePaths,
  threadFooter,
  type ThreadAsk,
  type ThreadState,
} from './thread-state'

/**
 * `/tasks/:id` — the Session tab (spec, "Task thread"): the run header (title/meta/tabs/
 * actions — see run-header.tsx), turns with user bubbles, assistant markdown, tool cards,
 * dim lifecycle lines, the closed footer, and the docked composer (plan dock · paused hint ·
 * reply box).
 *
 * Data doctrine: `useRun` is authoritative for the record; `useRunHistory` hydrates a bounded
 * visible transcript plus compact current-state context and falls back to `useRunEvents` when
 * the optimized route is unavailable. The rendered rows go through the threshold-switched scroller
 * (thread-scroller.tsx — flat, with content-visibility where scroll anchoring is available,
 * below ~300 rows; virtua above).
 */
export function TaskThreadRoute() {
  const { id } = useParams<{ id: string }>()
  const run = useRun(id)
  const history = useRunHistory(id)
  const runStatus = run.data?.status
  const thread = useMemo(
    () => reduceThread(history.visibleEvents, { activeTurn: runStatus === 'running', runner: run.data?.runner }),
    [history.visibleEvents, runStatus, run.data?.runner],
  )
  const currentThread = useMemo(
    () => reduceThread(history.currentEvents, { activeTurn: runStatus === 'running', runner: run.data?.runner }),
    [history.currentEvents, runStatus, run.data?.runner],
  )

  const suppressAutoRead = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (suppressAutoRead.current !== id) suppressAutoRead.current = undefined
  }, [id])
  const suppressAutoReadFor = useCallback((runId: string) => {
    suppressAutoRead.current = runId
  }, [])
  const { mutate: markRunSeen } = useMarkRunSeen()
  useEffect(() => {
    if (!run.data) return
    if (suppressAutoRead.current === run.data.id) return
    if (isUnread(run.data)) markRunSeen(run.data.id)
  }, [
    markRunSeen,
    run.data?.id,
    run.data?.status,
    run.data?.finishedAt,
    run.data?.seenAt,
    run.data?.archived,
    id,
  ])
  useRunRecordReconcile(run.data, history.visibleEvents)

  if (run.isPending) return <ThreadLoading />

  if (run.isError) {
    const notFound = run.error instanceof ApiError && run.error.status === 404
    return (
      <div data-route="task-thread" className="flex min-h-full flex-col">
        <CenteredState
          icon={notFound ? <SearchXIcon /> : <MessageSquareTextIcon />}
          tone={notFound ? 'neutral' : 'danger'}
          title={notFound ? 'Task not found' : 'Could not load this task'}
          subtitle={
            notFound
              ? 'No run has this id. It may have been deleted, or the link is from another machine.'
              : run.error.message
          }
          actions={
            <Button asChild variant="outline">
              <Link to="/">Back to tasks</Link>
            </Button>
          }
        />
      </div>
    )
  }

  if (history.isPending) return <ThreadLoading />

  return (
    <ThreadView
      run={run.data}
      thread={thread}
      currentThread={currentThread}
      history={history}
      onMarkedUnread={suppressAutoReadFor}
    />
  )
}

/** The loaded thread. The header owns its own data hooks (mutations, the runs list); the
 *  thread body stays presentational — tests drive it with reduced fixture states directly. */
export function ThreadView({
  run,
  thread,
  currentThread = thread,
  history,
  onMarkedUnread,
  embedded = false,
}: {
  run: ApiRun
  thread: ThreadState
  currentThread?: ThreadState
  history?: RunHistoryState
  /** Passed straight through to the header's "Mark unread" (#775) so the route can suppress its
   *  auto-mark-read effect. Optional: every test that drives this view with a fixture, and the
   *  header's other three tabs, have no such effect to suppress. */
  onMarkedUnread?: (runId: string) => void
  /** A task-workspace column: the workspace draws the one run header above every column. */
  embedded?: boolean
}) {
  const footer = threadFooter(run.status, run.error, isAwaitingAnswer(run), isIdleClosed(run), thread)
  const markedUnread = useCallback(() => onMarkedUnread?.(run.id), [onMarkedUnread, run.id])
  const plan = latestPlanEntries(currentThread)
  const budget = budgetStop(run)
  const planTally = plan !== undefined && plan.length > 0 ? planCounts(plan) : undefined
  const sessionOpen = run.status === 'running' || run.status === 'waiting'
  const queued = run.status === 'queued'
  const continueAction = useContinueAction(run)
  const hasContinuation = !sessionOpen && !queued && continueAction.available
  const continuable = hasContinuation && continueAction.canContinue
  const deliverPrompt = useDeliverPrompt(run, continueAction.continueWith, { surface: null })
  const lifecycleGate = !!run.worktreeLifecycle?.activeOperationId
  const runIsTerminal = !sessionOpen && run.status !== 'queued'
  const agents = useMemo(
    () => collectSubagents(currentThread.turns, runIsTerminal),
    [currentThread.turns, runIsTerminal],
  )
  const skills = useMemo(() => collectSkills(currentThread.turns), [currentThread.turns])
  const [openAgentId, setOpenAgentId] = useState<string | undefined>(undefined)
  const [selectionRunId, setSelectionRunId] = useState(run.id)
  if (selectionRunId !== run.id) {
    setSelectionRunId(run.id)
    setOpenAgentId(undefined)
  }
  const openAgent = useMemo(
    () =>
      openAgentId === undefined ?
        undefined
      : findSubagent(currentThread.turns, openAgentId, runIsTerminal),
    [currentThread.turns, openAgentId, runIsTerminal],
  )
  const openAgentChildren = useMemo(
    () => (openAgentId === undefined ? [] : subagentChildren(currentThread.turns, openAgentId)),
    [currentThread.turns, openAgentId],
  )
  const draft = useDraft(run.id, 'composer')
  const diffComments = useDiffComments(run.id)

  const { mutateAsync: patchRunAsync } = usePatchRun(run.id)
  const { mutateAsync: editQueuedAsync } = useEditQueuedMessage(run.id)
  const { mutateAsync: removeQueuedAsync } = useRemoveQueuedMessage(run.id)
  const edit = useMemo(
    () =>
      queued ?
        {
          onEditTask: async (text: string) => { await patchRunAsync({ task: text }) },
          onEditMessage: (msgId: string, text: string) =>
            editQueuedAsync({ msgId, message: { text } }).then(() => undefined),
          onRemoveMessage: (msgId: string) => removeQueuedAsync(msgId).then(() => undefined),
        }
      : undefined,
    [queued, patchRunAsync, editQueuedAsync, removeQueuedAsync],
  )

  const sections = useMemo(() => mainTranscriptSections(run, thread), [run, thread])
  const rows = useMemo(() => buildTranscriptRows(sections, run.id), [sections, run.id])
  const renderAsk = useCallback((ask: ThreadAsk) => <AskCard ask={ask} run={run} />, [run])
  const messageActions = useMemo<Readonly<Record<string, TranscriptMessageActions>> | undefined>(() => {
    if (edit === undefined) return undefined
    const actions: Record<string, TranscriptMessageActions> = {
      task: { onEdit: edit.onEditTask, editLabel: 'Edit the prompt', draftSurface: 'task-prompt' },
    }
    for (const message of run.queuedMessages ?? []) {
      actions[`queued:${message.id}`] = {
        onEdit: (text) => edit.onEditMessage(message.id, text),
        onRemove: () => edit.onRemoveMessage(message.id),
        draftSurface: `message:${message.id}`,
      }
    }
    return actions
  }, [edit, run.queuedMessages])
  const issueUrl = taskIssueUrl(run, useProjectRepoBase())
  const { search } = useLocation()
  const mode = threadRenderMode(search, rows.length)
  const scroll = useThreadScroll(`${run.id}:main`, {
    onLoadOlder: history?.hasOlder ? history.loadOlder : undefined,
    onJumpToLatest: history?.jumpToLatest,
    rowKeys: rows.map(({ key }) => key),
  })
  useKeyboardInsetVar(scroll.restickIfStuck)

  return (
    <div data-route="task-thread" data-run-id={run.id} className="flex min-h-full flex-col">
      {embedded ? null : <RunHeader
        run={run}
        planTally={planTally}
        onMarkedUnread={markedUnread}
        continuationEngine={continuable ? continueAction.pills : undefined}
      />}

      {}
      <div className="mx-auto flex w-full max-w-[var(--measure)] flex-1 flex-col gap-2.5 px-3 py-3 md:gap-3.5 md:px-6 md:py-5">
        {run.worktreeLifecycle ? <TaskLifecycleCard worktreeId={run.worktreeLifecycle.worktreeId} operationId={run.worktreeLifecycle.activeOperationId} worktreePath={run.worktreePath} taskTitle={run.title ?? run.task} /> : null}
        {history ? (
          <HistoryBoundary
            hasOlder={history.hasOlder}
            loading={history.isFetchingOlder}
            error={history.olderError}
            fallback={history.fallback}
            fallbackTruncated={history.fallbackTruncated}
            retainedPages={history.retainedPages}
            onLoad={scroll.loadOlder}
          />
        ) : null}
        <SessionTranscript
          runId={run.id}
          viewId="main"
          sections={sections}
          mode="document"
          renderAsk={renderAsk}
          messageActions={messageActions}
          scrollControls={scroll}
          renderMode={mode}
          rowModels={rows}
        />
        <ThreadArtifactCards runId={run.id} />

        {thread.turns.length === 0 ? (
          run.status === 'queued' ? (
            <QueuedPlaceholder run={run} />
          ) : (
            <p data-slot="thread-empty" className="py-6 text-center text-xs text-soft-foreground">
              No session events yet.
            </p>
          )
        ) : null}

        {}
        {run.status === 'running' && !lifecycleGate ? (
          <WorkingIndicator since={liveTurnStart(run, currentThread)} lastActivityAt={currentThread.lastEventAt} />
        ) : null}

        <E2eSetupVerdict run={run} />

        {}
        {footer && footer.state === 'closed' ? (
          <div
            data-slot="thread-footer"
            data-state={footer.state}
            className={cn(
              'mt-auto flex items-center gap-2 border-t border-border pt-3 text-xs',
              footer.tone === 'danger' ? 'text-danger' : 'text-soft-foreground',
            )}
          >
            <FooterLabel
              label={footer.label}
              offerContinue={footer.tone === 'danger' && !run.autoResumeAt}
              onContinue={hasContinuation ? () => deliverPrompt('', []) : undefined}
              blockedReason={
                continuable
                  ? undefined
                  : continueAction.providerPending
                    ? 'Checking the agent provider…'
                    : (continueAction.reason ?? 'Connect an agent provider to continue.')
              }
            />
            {}
            {isHttpUrl(taskPrUrl(run)) ? (
              <a
                data-slot="pr-link"
                href={taskPrUrl(run)}
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-foreground underline-offset-2 hover:underline"
              >
                PR ↗
              </a>
            ) : null}
            {}
            {isHttpUrl(issueUrl) ? (
              <a
                data-slot="issue-link"
                href={issueUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-foreground underline-offset-2 hover:underline"
              >
                Issue ↗
              </a>
            ) : null}
          </div>
        ) : null}

        {}
        {}
        {run.status === 'review' && !lifecycleGate && run.worktree !== false ? (
          <ReviewPanel run={run} diffComments={diffComments} />
        ) : null}
      </div>

      <AcceptCelebration status={run.status} />

      {}
      <SubagentSheet
        runId={run.id}
        renderAsk={renderAsk}
        agent={openAgent}
        entries={openAgentChildren}
        onClose={() => setOpenAgentId(undefined)}
      />

      {}
      <TaskDock
        overlay={
          scroll.pillVisible ? (
            <div className="pointer-events-none absolute inset-x-0 -top-12 flex justify-center">
              <JumpToLatestPill onJump={scroll.jumpToLatest} />
            </div>
          ) : null
        }
      >
        {}
        <AgentsDock key={`agents:${run.id}`} runId={run.id} agents={agents} onSelect={setOpenAgentId} />

        {}
        <SkillsDock skills={skills} />

        {plan !== undefined && plan.length > 0 ? (
          <PlanDock key={run.id} runId={run.id} entries={plan} settled={runIsTerminal} />
        ) : null}

        {}
        <AutoResumeHint run={run} />

        {!lifecycleGate && budget ? (
          <div
            data-slot="budget-hint"
            className="flex items-center gap-2 px-1 text-xs text-muted-foreground"
          >
            <StatusDot tone="pending" pulse />
            Budget reached — spent ${budget.spent.toFixed(2)} of ${budget.ceiling.toFixed(2)}; send a message to continue.
            {run.status === 'waiting' ? (
              <>
                <span aria-hidden="true">·</span>
                <EndSessionButton runId={run.id} />
              </>
            ) : null}
          </div>
        ) : !lifecycleGate && run.status === 'waiting' ? (
          <div
            data-slot="paused-hint"
            className="flex items-center gap-2 px-1 text-xs text-muted-foreground"
          >
            <StatusDot tone="pending" pulse />
            The agent is paused, waiting for your reply
            {}
            <span aria-hidden="true">·</span>
            <EndSessionButton runId={run.id} />
          </div>
        ) : null}

        {queued ? (
          <div
            data-slot="queued-hint"
            className="flex items-center gap-2 px-1 text-xs text-muted-foreground"
          >
            <StatusDot tone="pending" />
            Messages you add now are folded into the prompt before the run starts.
          </div>
        ) : null}

        {!lifecycleGate ? <TaskComposer
          run={run}
          draft={draft}
          diffComments={diffComments}
          continueAction={continueAction}
          getMentionCandidates={() => threadFilePaths(thread)}
        /> : <p className="px-1 text-xs text-muted-foreground">Resolve the worktree operation above before continuing this task.</p>}
      </TaskDock>
    </div>
  )
}

/** The server's own advice — "… — continue to resume it" — names an action, so where that
 *  action is on offer the word IS the action: the same one-click Continue as an empty send. */
const CONTINUE_ADVICE = /— continue to /i

function FooterLabel({
  label,
  offerContinue = false,
  onContinue,
  blockedReason,
}: {
  label: string
  /** Show Continue after the label even when it carries no "continue to" advice. */
  offerContinue?: boolean
  /** Absent when there is no session to reopen at all — the advice then stays plain text. */
  onContinue?: () => Promise<unknown>
  /** Why it cannot run yet (provider loading or disconnected): the button shows, disabled. */
  blockedReason?: string
}) {
  const match = onContinue ? CONTINUE_ADVICE.exec(label) : null
  if (!onContinue) return <span>{label}</span>
  if (!match) {
    if (!offerContinue) return <span>{label}</span>
    return (
      <span>
        {label} <span aria-hidden="true">·</span>{' '}
        <FooterContinueButton onContinue={onContinue} blockedReason={blockedReason} />
      </span>
    )
  }
  const before = label.slice(0, match.index)
  const after = label.slice(match.index + match[0].length)
  return (
    <span>
      {before}—{' '}
      <FooterContinueButton onContinue={onContinue} blockedReason={blockedReason} /> to {after}
    </span>
  )
}

function FooterContinueButton({
  onContinue,
  blockedReason,
}: {
  onContinue: () => Promise<unknown>
  blockedReason?: string
}) {
  const [pending, setPending] = useState(false)
  return (
    <button
      type="button"
      data-slot="footer-continue"
      disabled={pending || blockedReason !== undefined}
      title={blockedReason ?? 'Reopen the session and pick up where it stopped'}
      onClick={() => {
        setPending(true)
        onContinue()
          .catch((error: unknown) =>
            toast(error instanceof Error ? error.message : String(error), { tone: 'danger' }),
          )
          .finally(() => setPending(false))
      }}
      className="rounded-sm font-semibold underline underline-offset-2 hover:brightness-125 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none disabled:cursor-not-allowed disabled:no-underline disabled:opacity-60"
    >
      Continue
    </button>
  )
}

/** Ends a waiting session (`POST /finish`): the run completes as done, or parks at review when
 *  the worktree holds changes. A text button, like the footer's Continue — part of the hint line
 *  it answers, not a toolbar control. */
function EndSessionButton({ runId }: { runId: string }) {
  const finish = useFinishRun(runId)
  return (
    <button
      type="button"
      data-slot="end-session"
      title="Close the session — the task finishes (or goes to review if it changed files)"
      disabled={finish.isPending}
      onClick={() => finish.mutate()}
      className="rounded-sm font-medium text-foreground underline-offset-2 hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-60"
    >
      End session
    </button>
  )
}

function HistoryBoundary({
  hasOlder,
  loading,
  error,
  fallback,
  fallbackTruncated,
  retainedPages,
  onLoad,
}: {
  hasOlder: boolean
  loading: boolean
  error?: string
  fallback: boolean
  fallbackTruncated?: boolean
  retainedPages: number
  onLoad: () => void
}) {
  if (fallback) {
    return (
      <p data-slot="history-fallback" className="text-center text-xs text-soft-foreground" role="status">
        {fallbackTruncated
          ? 'Progressive history is unavailable; showing only the most recent part of the session.'
          : 'Progressive history is unavailable; showing the complete session.'}
      </p>
    )
  }
  if (!hasOlder && !error) {
    return (
      <div data-slot="history-start" className="flex items-center gap-3 text-meta text-soft-foreground">
        <span aria-hidden className="h-px flex-1 bg-border" />
        Start of session
        <span aria-hidden className="h-px flex-1 bg-border" />
      </div>
    )
  }
  return (
    <div
      data-slot="history-boundary"
      data-retained-pages={retainedPages}
      aria-busy={loading}
      className="flex min-h-8 items-center justify-center text-xs text-muted-foreground"
    >
      <button
        type="button"
        onClick={onLoad}
        disabled={loading}
        className="rounded-md px-3 py-1.5 font-medium hover:bg-muted disabled:cursor-wait"
      >
        {loading ?
          'Loading 100 earlier items…'
        : error ?
          'Couldn’t load earlier items · Retry'
        : 'Load 100 earlier items'}
      </button>
      <span className="sr-only" aria-live="polite">
        {loading ? 'Loading earlier session history' : error ? error : ''}
      </span>
    </div>
  )
}

/** Where the Working… counter starts: the open turn's start; between turns (a turn completed but
 *  the run is still `running` — the next step spinning up), the moment that turn closed; with no
 *  turn at all yet, the run's own start. */
export function liveTurnStart(run: ApiRun, thread: ThreadState): string | undefined {
  const last = thread.turns.at(-1)
  if (last === undefined) return run.startedAt
  if (last.completed === undefined) return last.startedAt ?? run.startedAt
  return last.completed.ts ?? run.startedAt
}

/** The queued run's honest empty state (legacy #351): a queued run has emitted nothing, so
 *  instead of a blank thread the placeholder names the parked state and its live position in
 *  the FIFO queue (from the runs list — the same feed the sidebar uses). */
function QueuedPlaceholder({ run }: { run: ApiRun }) {
  const runs = useRuns()
  const position = queuePosition(runs.data ?? [], run.id)
  const startNow = useStartRunNow(run.id)
  const promote = usePromoteRun(run.id)
  return (
    <div data-slot="queued-state" className="flex flex-col items-center gap-1.5 py-10 text-center">
      <StatusDot tone="pending" pulse />
      <p className="text-ui font-medium">
        {queueWaitLabel(run.queueWaitReason) ?? `Waiting for a free agent slot${position !== undefined ? ` — #${position} in queue` : ''}`}
      </p>
      <p className="text-xs text-soft-foreground">
        {run.workflow} · {run.queueWaitReason ? 'starts automatically when the account and a slot are available' : 'starts automatically when a slot frees up'}
      </p>
      <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
        {}
        {!run.queueWaitReason && (
          <Button
            data-slot="start-now"
            size="sm"
            variant="outline"
            disabled={startNow.isPending || startNow.isSuccess}
            onClick={() => startNow.mutate()}
            title="Start this task now, over the parallel-task limit"
          >
            Start now
          </Button>
        )}
        {}
        {runActionFlags(run).promote && (
          <Button
            data-slot="promote-run"
            size="sm"
            variant="ghost"
            disabled={promote.isPending}
            onClick={() => promote.mutate()}
            title="Start this task in the next free slot, ahead of the rest of the queue"
          >
            Run First
          </Button>
        )}
      </div>
    </div>
  )
}
