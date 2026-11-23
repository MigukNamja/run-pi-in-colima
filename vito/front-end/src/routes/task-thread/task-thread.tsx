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
  useRunArtifacts,
  useRuns,
  useContinueRun,
} from '@/api/queries'
import { ReconnectSurfaceContext, type ReconnectSurface } from '@/components/reconnect/surface'
import { ReconnectCard } from '@/components/reconnect/reconnect-card'
import { useRunHistory, type RunHistoryState } from '@/api/run-history'
import type { ApiRun } from '@open-mercato/cezar-api-client'
import { MyMessagesPill } from '@/components/my-messages/my-messages-pill'
import { CenteredState } from '@/components/centered-state'
import { TaskLifecycleCard } from '@/components/worktree-lifecycle-operation'
import { StatusDot } from '@/components/status-dot'
import { Button } from '@/components/ui/button'
import { IconTooltip } from '@/components/ui/icon-tooltip'
import { useKeyboardInsetVar } from '@/lib/keyboard-inset'
import { budgetStop, isAwaitingAnswer, isIdleClosed } from '@/lib/attention'
import { isUnread } from '@/lib/read-state'
import { taskIssueUrl, taskPrUrl } from '@/lib/tasks-table'
import { isHttpUrl } from '@/lib/utils'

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
import { RunUsage } from './run-usage'
import { AskCard } from './ask-card'
import { FooterLabel, OutcomeCard } from './outcome-card'
import { useRunRecordReconcile } from './run-reconcile'
import { ThreadLoading } from './thread-loading'
import { threadRenderMode } from './thread-scroll'
import { JumpToLatestPill, useThreadScroll } from './thread-scroller'
import { useThreadMyMessages } from './use-thread-my-messages'
import {
  SessionTranscript,
  buildTranscriptRows,
  mainTranscriptSections,
  placeArtifactRows,
  type TranscriptMessageActions,
} from './session-transcript'
import {
  latestPlanEntries,
  reduceThread,
  trackedAsks,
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
  const asks = trackedAsks(run.data)
  const thread = useMemo(
    () => reduceThread(history.visibleEvents, { activeTurn: runStatus === 'running', runner: run.data?.runner, trackedAsks: asks }),
    [history.visibleEvents, runStatus, run.data?.runner, asks],
  )
  const currentThread = useMemo(
    () => reduceThread(history.currentEvents, { activeTurn: runStatus === 'running', runner: run.data?.runner, trackedAsks: asks }),
    [history.currentEvents, runStatus, run.data?.runner, asks],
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
              <Link to="/tasks">Back to tasks</Link>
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
  const footer = threadFooter(run.status, run.error, isAwaitingAnswer(run), isIdleClosed(run), thread, { reason: run.cancelReason, by: run.cancelledBy })
  const markedUnread = useCallback(() => onMarkedUnread?.(run.id), [onMarkedUnread, run.id])
  const plan = latestPlanEntries(currentThread)
  const budget = budgetStop(run)
  const planTally = plan !== undefined && plan.length > 0 ? planCounts(plan) : undefined
  const sessionOpen = run.status === 'running' || run.status === 'waiting'
  const queued = run.status === 'queued'
  const continueAction = useContinueAction(run)
  const hasContinuation = !sessionOpen && !queued && continueAction.available
  const continuable = hasContinuation && continueAction.canContinue
  const continueBlockedReason = continuable
    ? undefined
    : continueAction.providerPending
      ? 'Checking the agent provider…'
      : (continueAction.reason ?? 'Connect an agent provider to continue.')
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
  const artifacts = useRunArtifacts(run.id).data?.artifacts
  const rows = useMemo(
    () => placeArtifactRows(buildTranscriptRows(sections, run.id), sections, artifacts ?? []),
    [sections, run.id, artifacts],
  )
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
  const { search, hash } = useLocation()
  const focusComposer = useCallback(() => {
    document.querySelector<HTMLTextAreaElement>('[data-slot="composer"] textarea')?.focus()
  }, [])
  useEffect(() => {
    if (hash === '#reply') focusComposer()
  }, [hash, focusComposer, run.id])
  const mode = threadRenderMode(search, rows.length)
  const hasAskTarget = hash === '#ask' && sections.some((section) =>
    section.entries.some((entry) => entry.kind === 'ask' && !entry.resolved),
  )
  const scroll = useThreadScroll(`${run.id}:main`, {
    onLoadOlder: history?.hasOlder ? history.loadOlder : undefined,
    onJumpToLatest: history?.jumpToLatest,
    startAtLatest: hash === '#latest' || (hash === '#ask' && !hasAskTarget),
    rowKeys: rows.map(({ key }) => key),
  })
  const myMessages = useThreadMyMessages({ runId: run.id, sections, rowKeys: rows.map(({ key }) => key), history, scroll })
  useKeyboardInsetVar(scroll.restickIfStuck)

  const continueOn = useContinueRun(run.id)
  const parked = run.status === 'waiting' && run.parked?.kind === 'auth' ? run.parked : undefined
  const reconnectSurface = useMemo<ReconnectSurface>(() => ({
    kind: 'task',
    ownId: run.id,
    switchTo: (agentProfile: string) => continueOn.mutateAsync({ agentProfile }),
    parked: parked ? { provider: parked.provider, profileId: parked.profileId } : null,
  }), [continueOn.mutateAsync, run.id, parked?.provider, parked?.profileId])
  const transcriptCard = useMemo(
    () => parked !== undefined && thread.turns.some((turn) => turn.items.some((item) =>
      item.kind === 'provider-auth-required' && item.state === undefined
      && item.provider === parked.provider && (item.profileId ?? 'default') === parked.profileId)),
    [thread.turns, parked],
  )

  return (
    <ReconnectSurfaceContext.Provider value={reconnectSurface}>
    <div data-route="task-thread" data-run-id={run.id} className="flex min-h-full flex-col">
      {embedded ? null : <RunHeader run={run} planTally={planTally} onMarkedUnread={markedUnread} />}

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

        {thread.turns.length === 0 ? (
          run.status === 'queued' ? (
            <QueuedPlaceholder run={run} />
          ) : (
            <p data-slot="thread-empty" className="py-6 text-center text-label text-soft-foreground">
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
          isAwaitingAnswer(run) ? (
            <div
              data-slot="thread-footer"
              data-state={footer.state}
              className="mt-auto flex items-center gap-2 border-t border-border pt-3 text-label text-muted-foreground"
            >
              {}
              <FooterLabel
                label={footer.label}
                onContinue={hasContinuation ? () => deliverPrompt('', []) : undefined}
                blockedReason={continueBlockedReason}
              />
              {isHttpUrl(taskPrUrl(run)) ? (
                <a data-slot="pr-link" href={taskPrUrl(run)} target="_blank" rel="noopener noreferrer" className="font-medium text-foreground underline-offset-2 hover:underline">
                  PR ↗
                </a>
              ) : null}
              {isHttpUrl(issueUrl) ? (
                <a data-slot="issue-link" href={issueUrl} target="_blank" rel="noopener noreferrer" className="font-medium text-foreground underline-offset-2 hover:underline">
                  Issue ↗
                </a>
              ) : null}
            </div>
          ) : (
            <OutcomeCard
              run={run}
              thread={thread}
              footer={footer}
              offerContinue={footer.tone === 'danger' && !run.autoResumeAt}
              onContinue={hasContinuation ? () => deliverPrompt('', []) : undefined}
              blockedReason={continueBlockedReason}
              onContinueWithHint={focusComposer}
              issueUrl={issueUrl}
            />
          )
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
              {myMessages.items.length > 0
                ? <MyMessagesPill nav={myMessages} onLatest={scroll.jumpToLatest} />
                : <JumpToLatestPill onJump={scroll.jumpToLatest} />}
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
          <div data-slot="budget-hint" className={HINT_ROW}>
            <StatusDot tone="pending" pulse />
            <span className={HINT_TEXT}>
              Budget reached — spent ${budget.spent.toFixed(2)} of ${budget.ceiling.toFixed(2)}; send a message to continue.
            </span>
            {run.status === 'waiting' ? (
              <>
                <span aria-hidden="true" className="max-sm:hidden">·</span>
                <EndSessionButton runId={run.id} />
              </>
            ) : null}
          </div>
        ) : !lifecycleGate && parked !== undefined ? (
          transcriptCard ? (
            <div data-slot="sign-in-hint" className={HINT_ROW}>
              <StatusDot tone="pending" />
              <span className={HINT_TEXT}>Reconnect the account above and the task continues where it stopped</span>
            </div>
          ) : (
            <div data-slot="provider-auth-required" data-profile-id={parked.profileId}>
              <ReconnectCard provider={parked.provider} profileId={parked.profileId} place="task" />
            </div>
          )
        ) : !lifecycleGate && run.status === 'waiting' ? (
          <div data-slot="paused-hint" className={HINT_ROW}>
            <StatusDot tone="pending" pulse />
            <span className={HINT_TEXT}>The agent is paused, waiting for your reply</span>
            {}
            <span aria-hidden="true" className="max-sm:hidden">·</span>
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
        {}
        {!lifecycleGate ? (
          <div data-slot="session-usage" className="flex justify-end px-1">
            <RunUsage
              run={run}
              continuationEngine={continuable ? continueAction.pills : undefined}
              reportedModel={currentThread.sessionModel ?? thread.sessionModel}
            />
          </div>
        ) : null}
      </TaskDock>
    </div>
    </ReconnectSurfaceContext.Provider>
  )
}

const HINT_ROW = 'flex items-center gap-2 px-1 text-xs text-muted-foreground'
const HINT_TEXT = 'max-sm:min-w-0 max-sm:flex-1'

/** Ends a waiting session (`POST /finish`): the run completes as done, or parks at review when
 *  the worktree holds changes. A text button, like the footer's Continue — part of the hint line
 *  it answers, not a toolbar control. */
function EndSessionButton({ runId }: { runId: string }) {
  const finish = useFinishRun(runId)
  return (
    <IconTooltip label="Closes the session — the task finishes, or goes to review if it changed files">
      <button
        type="button"
        data-slot="end-session"
        disabled={finish.isPending}
        onClick={() => finish.mutate()}
        className="shrink-0 rounded-sm font-medium whitespace-nowrap text-foreground underline-offset-2 hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-60 pointer-coarse:max-md:min-h-11 pointer-coarse:max-md:px-2"
      >
        End session
      </button>
    </IconTooltip>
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
      <p data-slot="history-fallback" className="text-center text-label text-muted-foreground" role="status">
        {error ?
          'Progressive history is unavailable; earlier items could not be loaded.'
        : loading ?
          'Progressive history is unavailable; loading earlier items…'
        : fallbackTruncated ?
          'Progressive history is unavailable; showing only the most recent part of the session.'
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
      <p className="text-label text-muted-foreground">
        {run.workflow} · {run.queueWaitReason ? 'starts automatically when the account and a slot are available' : 'starts automatically when a slot frees up'}
      </p>
      <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
        {}
        {!run.queueWaitReason && (
          <IconTooltip label="Start this task now, over the parallel-task limit">
            <Button
              data-slot="start-now"
              size="sm"
              variant="outline"
              disabled={startNow.isPending || startNow.isSuccess}
              onClick={() => startNow.mutate()}
            >
              Start now
            </Button>
          </IconTooltip>
        )}
        {}
        {runActionFlags(run).promote && (
          <IconTooltip label="Start this task in the next free slot, ahead of the rest of the queue">
            <Button
              data-slot="promote-run"
              size="sm"
              variant="outline"
              disabled={promote.isPending}
              onClick={() => promote.mutate()}
            >
              Run First
            </Button>
          </IconTooltip>
        )}
      </div>
    </div>
  )
}
