import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  BotIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  CircleStopIcon,
  CopyIcon,
  FolderMinusIcon,
  EllipsisIcon,
  EllipsisVerticalIcon,
  MailIcon,
  MailOpenIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  SquareTerminalIcon,
  Trash2Icon,
} from 'lucide-react'
import { cloneElement, Fragment, isValidElement, memo, useEffect, useId, useMemo, useReducer, useRef, useState, type ReactNode } from 'react'
import { Link } from '@/lib/project-router'

import {
  useHealth,
  usePatchRun,
  useProjectRepoBase,
  useReferenceProjectId,
  useRuns,
} from '@/api/queries'
import { useRunClaudeAccount } from '@/api/agent-accounts'
import type { ApiRun, OpenTarget } from '@open-mercato/cezar-api-client'
import { DiffStatLabel } from '@/components/diff-stat'
import { TitleEditInput, useTitleEditor, type TitleEditor } from '@/components/editable-title'
import { TOGGLE_ON_CLASS, TOGGLE_ON_ICON_CLASS } from '@/components/pin-toggle'
import { Pill } from '@/components/pill'
import { ReferenceChip } from '@/components/reference-chip'
import { ReferenceOverflow } from '@/components/reference-overflow'
import { ResolveConflictsButton } from '@/components/reference-conflict-action'
import { ReferenceStatusProvider } from '@/components/reference-status'
import { StatusDot } from '@/components/status-dot'
import { TabLink } from '@/components/tab-link'
import { Button } from '@/components/ui/button'
import { IconTooltip } from '@/components/ui/icon-tooltip'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { OpenInMenu, type OpenInChoice } from '@/components/open-in-menu'
import { toast } from '@/components/ui/toaster'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { DirectionalUsage } from '@/components/directional-usage'
import { accountPart, LiveUsage, liveUsageParts } from '@/components/live-usage'
import { useLiveUsageEnabled } from '@/lib/live-usage-pref'
import { buildTaskCommands, type TaskCommand } from '@/components/task-palette/commands'
import { ATTENTION_RANK, budgetStop, deriveAttention, type AttentionTone } from '@/lib/attention'
import { queuePositions, runTitle } from '@/lib/task-groups'
import {
  formatCost,
  prNumber,
  taskIssueUrl,
  taskPrUrl,
  taskReferences,
  workflowLabel,
} from '@/lib/tasks-table'
import { usageMetricVisibility } from '@/lib/token-metrics'
import { cn, isHttpUrl } from '@/lib/utils'

import {
  isRunActive,
  canRemoveTaskWorktree,
  resumeHint,
  runActionFlags,
} from './run-actions'
import { GitActions } from '../task-git/git-toolbar'
import { useRunGitStep, type RunGitStep } from '../task-git/run-git-step'
import { ImpactChip } from '../task-assets/impact-chip'
import { RunConfirmDialog } from './run-confirm-dialog'
import { TaskWorktreeRemovalDialog } from './task-worktree-removal'
import { useRunEngine } from './run-engine'
import { WorkflowSteps } from './step-rail'
import { useDraft } from './thread-draft'
import { copyToClipboard, useCanOpenTerminal, useRunActions, useRunOpenChoices, type RunActions } from './use-run-actions'
import { writeClipboard } from '@/lib/clipboard'

/**
 * The run header (spec §"Task thread" → Header): editable title + status pill, the meta line,
 * the Session | Changes | Files tabs with the action bar, the workflow step rail and the plan
 * mirror — the whole header region above the thread. It scrolls away on phones so the transcript
 * owns the small viewport, and stays sticky from `md` upward where there is room for persistent
 * run context.
 *
 * Two deliberate omissions, both seams rather than gaps:
 *  - **VS Code** (spec: `POST /api/runs/:id/open-in-editor`) — the endpoint does not exist yet;
 *    R5 adds it driver-detected. Faking the button against nothing would be dishonest.
 *  - **Hosted mode** (spec §"Deployment modes"): Terminal disappears when `capabilities.localHandoff`
 *    is false (`useCanOpenTerminal`); the resume hint still carries its `cd`.
 */
/** Which run-detail tab this header instance sits above — drives the active underline.
 *  A prop rather than a route match so the header stays testable with a bare render. */
export type RunTab = 'session' | 'changes' | 'commits' | 'files' | 'graph' | 'notes' | 'terminal' | 'preview'

/** Which runs the reader has expanded the phone-width meta row for (#765). A module-level map for
 *  the same reason `WorkflowSteps` keeps one (`openByRun` in step-rail.tsx) — and it has to be BOTH
 *  module-level and run-keyed, because the two navigations a reader makes here remount the header
 *  in opposite ways. A Session → Changes hop resolves a different route element, so it DOES remount
 *  and plain `useState` would throw the expand away; run A → run B stays on `/tasks/:id`, so React
 *  reconciles the same element and does NOT remount — the docks below it key themselves by `run.id`
 *  for exactly this reason — so even lazily-initialized `useState` would carry run A's expansion
 *  into run B. Session-lifetime only; no server persistence invented for it. */
const detailsOpenByRun = new Map<string, boolean>()

interface RunHeaderProps {
  run: ApiRun
  planTally?: { done: number; total: number }
  tab?: RunTab
  /** Fired the moment "Mark unread" is invoked, BEFORE the mutation — the Session tab uses it
   *  to suppress its auto-mark-read effect for the rest of the visit (#775). Optional because
   *  the three `task-git` tabs render this same header and run no such effect. */
  onMarkedUnread?: () => void
  /** The Session tab's engine picker for the next continuation. Kept out of the three Git tabs:
   *  they share this header but do not own the continuation draft or its pending selection. */
  continuationEngine?: ReactNode
  /** Replaces the route tab links — the task workspace's layout strip (spec `2026-10-07-task-workspace` §5.2). */
  tabs?: ReactNode
  /** Icon controls in the title row, just before the collapse button — the workspace's full view. */
  headerActions?: ReactNode
  /** Span the whole window, like the workspace columns under it, instead of the reading measure. */
  wide?: boolean
}

const headerPropComparators = {
  run: (before, after) => before.run === after.run,
  tab: (before, after) => before.tab === after.tab,
  onMarkedUnread: (before, after) => before.onMarkedUnread === after.onMarkedUnread,
  continuationEngine: (before, after) => before.continuationEngine === after.continuationEngine,
  tabs: (before, after) => before.tabs === after.tabs,
  headerActions: (before, after) => before.headerActions === after.headerActions,
  wide: (before, after) => before.wide === after.wide,
  planTally: (before, after) => before.planTally?.done === after.planTally?.done &&
    before.planTally?.total === after.planTally?.total,
} satisfies Record<keyof RunHeaderProps, (before: RunHeaderProps, after: RunHeaderProps) => boolean>
const compareHeaderProps = Object.values(headerPropComparators)

export const RunHeader = memo(RunHeaderView, (before, after) =>
  compareHeaderProps.every((compare) => compare(before, after)),
)

function RunHeaderView({
  run,
  planTally,
  tab = 'session',
  onMarkedUnread,
  continuationEngine,
  tabs,
  headerActions,
  wide = false,
}: RunHeaderProps) {
  const attention = deriveAttention(run)
  const budget = budgetStop(run)
  const canTerminal = useCanOpenTerminal(run)
  const hint = resumeHint(run)
  const actions = useRunActions(run, { onMarkedUnread })
  const composerOwnsRunControls = tab === 'session'

  const [, bumpDetails] = useReducer((n: number) => n + 1, 0)
  const detailsId = useId()
  const detailsOpen = detailsOpenByRun.get(run.id) ?? false
  const toggleDetails = () => {
    detailsOpenByRun.set(run.id, !detailsOpen)
    bumpDetails()
  }

  const queuePosition = useRuns(
    useMemo(
      () => (runs: ApiRun[]) =>
        run.status === 'queued' ? queuePositions(runs).get(run.id) : undefined,
      [run.id, run.status],
    ),
  ).data
  const health = useHealth()
  const metricVisibility = usageMetricVisibility(health.data)
  const refs = useRunReferences(run)
  const [collapsed, setCollapsed] = useHeaderCollapsed()

  return (
    <ReferenceStatusProvider projectId={refs.projectId} requests={refs.requests}>
      <header
        data-slot="run-header"
        className="relative z-20 border-b border-border bg-background/95 px-3 pt-2 backdrop-blur md:sticky md:top-0 md:px-6 md:pt-3"
      >
        <div className={cn('mx-auto w-full', !wide && 'max-w-[var(--measure)]')}>
          {}
          <div data-slot="run-title-row" className="flex min-h-[30px] min-w-0 items-center gap-2">
            <span data-slot="run-identity" className="flex min-w-0 flex-1 items-center gap-2.5">
              <EditableTitle run={run} />
              <RunProgress planTally={planTally} budget={budget} />
              <ImpactChip run={run} />
            </span>
            <span className="ml-auto flex shrink-0 items-center gap-2.5">
              {}
              <RunStatus attention={attention} queuePosition={queuePosition} />
              {headerActions}
              {}
              <Button
                variant="ghost"
                size="icon-sm"
                data-action="collapse-header"
                className="hidden text-muted-foreground md:inline-flex"
                aria-label={collapsed ? 'Expand header' : 'Collapse header'}
                aria-expanded={!collapsed}
                title={collapsed ? 'Expand header' : 'Collapse header'}
                onClick={() => setCollapsed(!collapsed)}
              >
                {collapsed ? <ChevronsUpDownIcon aria-hidden="true" /> : <ChevronsDownUpIcon aria-hidden="true" />}
              </Button>
              {}
              <Button
                variant="ghost"
                size="icon-sm"
                className="md:hidden"
                aria-label={detailsOpen ? 'Hide run details' : 'Show run details'}
                aria-controls={detailsId}
                aria-expanded={detailsOpen}
                onClick={toggleDetails}
              >
                <ChevronDownIcon
                  aria-hidden="true"
                  className={cn('transition-transform', detailsOpen && 'rotate-180')}
                />
              </Button>
              {}
              <GitStepAndKebab run={run} actions={actions} showRunControls={!composerOwnsRunControls} />
            </span>
          </div>

          {}
          <div
            id={detailsId}
            data-slot="run-details"
            className={cn(detailsOpen ? 'block' : 'hidden', collapsed ? 'md:hidden' : 'md:block')}
          >
            <MetaRow
              run={run}
              references={refs.references}
              actions={
                <div data-slot="run-actions" className="hidden items-center gap-1 md:flex">
                  <TaskItemActions run={run} actions={actions} showRunControls={!composerOwnsRunControls} />
                  {}
                  <OpenInMenuForRun run={run} canResume={canTerminal} onResume={() => actions.terminal.mutate()} />
                </div>
              }
              continuationEngine={continuationEngine}
              showTokens={metricVisibility.tokens}
              showCost={metricVisibility.cost}
              automationsAvailable={health.data?.capabilities?.automations === true}
            />
          </div>
          {}
          <MonitoringSchedule run={run} />
          {}
          <DispatchParentLine run={run} />
          <DispatchChildrenLine run={run} />

          <div
            data-slot="run-tabs"
            className="mt-1.5 flex items-end gap-1 overflow-x-auto md:mt-2.5 md:overflow-x-visible"
          >
            {tabs ?? (
              <>
                <TabLink to={`/tasks/${run.id}`} active={tab === 'session'}>
                  Session
                </TabLink>
                <TabLink to={`/tasks/${run.id}/changes`} active={tab === 'changes'}>
                  Changes
                </TabLink>
                <TabLink to={`/tasks/${run.id}/commits`} active={tab === 'commits'}>
                  Commits
                </TabLink>
                <TabLink to={`/tasks/${run.id}/files`} active={tab === 'files'}>
                  Files
                </TabLink>
                {}
                {run.workflowDef ? (
                  <TabLink to={`/tasks/${run.id}/graph`} active={tab === 'graph'}>
                    Graph
                  </TabLink>
                ) : null}
                <TabLink to={`/tasks/${run.id}/notes`} active={tab === 'notes'}>
                  Notes
                </TabLink>
                {}
                <TabLink to={`/tasks/${run.id}/preview`} active={tab === 'preview'}>
                  Preview
                </TabLink>
                {health.data?.capabilities?.terminal ? (
                  <TabLink to={`/tasks/${run.id}/terminal`} active={tab === 'terminal'}>
                    Terminal
                  </TabLink>
                ) : null}
              </>
            )}
          </div>

          {run.steps.length > 0 ? (
            <div className={cn('border-t border-border pt-1 pb-0 md:pt-2 md:pb-1', collapsed && 'md:hidden')}>
              <WorkflowSteps runId={run.id} steps={run.steps} />
            </div>
          ) : null}

          {hint ? (
            <div className={collapsed ? 'md:hidden' : undefined}>
              <ResumeHintLine hint={hint} />
            </div>
          ) : null}
        </div>

        <RunConfirmDialog
          run={run}
          confirming={actions.confirming}
          lifecycleDelete={actions.lifecycleDelete}
          onOpenChange={(open) => !open && actions.setConfirming(null)}
          onConfirm={(kind) => (kind === 'delete' ? actions.delete.mutate() : actions.cancel.mutate())}
        />
        {actions.worktreeRemovalOpen ? (
          <TaskWorktreeRemovalDialog key={run.id} run={run} pending={actions.removeWorktree.isPending}
            onClose={() => actions.setWorktreeRemovalOpen(false)} onConfirm={() => actions.removeWorktree.mutate()} />
        ) : null}
      </header>
    </ReferenceStatusProvider>
  )
}

/** The run's state, in the title row's top-right corner beside the git button. */
function RunStatus({
  attention,
  queuePosition,
}: {
  attention: ReturnType<typeof deriveAttention>
  queuePosition: number | undefined
}) {
  return (
    <Pill className="shrink-0" dot={attention.tone} pulse={attention.pulse}>
      {attention.label}
      {queuePosition !== undefined ? ` #${queuePosition}` : ''}
    </Pill>
  )
}

/** How far along the run is, right after its name: the plan mirror and the budget stop. */
function RunProgress({
  planTally,
  budget,
}: {
  planTally?: { done: number; total: number }
  budget: ReturnType<typeof budgetStop>
}) {
  return (
    <>
      {planTally ? (
        <span data-slot="plan-mirror" className="hidden shrink-0 text-meta text-soft-foreground tabular-nums md:inline">
          Plan {planTally.done}/{planTally.total}
        </span>
      ) : null}
      {budget ? (
        <span data-slot="budget-stop" className="shrink-0 text-xs text-muted-foreground tabular-nums">
          Spent {formatCost(budget.spent) || '$0.00'} of {formatCost(budget.ceiling) || '$0.00'}
        </span>
      ) : null}
    </>
  )
}

/** Why a task-management action is unavailable right now, or undefined when it is available. The
 *  controls stay in place either way — a row whose icons come and go with the run's status is a
 *  row where the reader's muscle memory clicks the wrong one. */
function liveRunReason(run: ApiRun): string | undefined {
  return isRunActive(run.status) ? 'Stop the task first' : undefined
}

/**
 * The tabs row's task-management icons (desktop): Pin · Archive · Delete, then a ⋯ for what is
 * only sometimes on offer. The pin's ON look is the one the sidebar row and the Tasks table use, so it
 * is learned once. Unavailable controls are greyed out with their reason as the tooltip rather
 * than removed — `aria-disabled`, not `disabled`, because a disabled button swallows the very
 * hover that would show that reason.
 */
function TaskItemActions({
  run,
  actions,
  showRunControls,
}: {
  run: ApiRun
  actions: RunActions
  /** Offer Stop in the ⋯ menu — off on the Session tab, whose composer carries it. */
  showRunControls: boolean
}) {
  const flags = runActionFlags(run)
  const live = liveRunReason(run)
  const moreStop = showRunControls && flags.cancel
  const moreEnd = showRunControls && run.status === 'waiting' && flags.finish
  const gatedReason = run.worktreeLifecycle?.activeOperationId ? 'Resolve the worktree operation first' : undefined
  return (
    <span data-slot="task-item-actions" className="mx-1 flex items-center gap-0.5">
      {}
      {flags.markRead || flags.markUnread ? (
        <IconAction
          slot="unread-toggle"
          label={flags.markRead ? 'Mark read' : 'Mark unread'}
          title={flags.markRead ? 'Unread — mark it read' : 'Mark unread — put it back in your unread list'}
          pressed={flags.markRead}
          pending={actions.markRead.isPending || actions.markUnread.isPending}
          onClick={() => (flags.markRead ? actions.markRead.mutate() : actions.markUnread.mutate())}
          className={cn(flags.markRead && TOGGLE_ON_CLASS)}
        >
          <MailIcon aria-hidden="true" />
        </IconAction>
      ) : null}
      <IconAction
        slot="pin-run"
        label={run.pinned ? 'Unpin' : 'Pin'}
        title={
          run.pinned
            ? 'Pinned — unpin from the top of this project’s task list'
            : 'Pin to the top of this project’s task list'
        }
        pressed={Boolean(run.pinned)}
        unavailable={flags.pin ? undefined : 'Archived tasks can’t be pinned'}
        pending={actions.pin.isPending}
        onClick={() => actions.pin.mutate()}
        className={cn(run.pinned && TOGGLE_ON_CLASS)}
      >
        <PinIcon aria-hidden="true" />
      </IconAction>
      <IconAction
        slot="archive-run"
        label={run.archived ? 'Unarchive' : 'Archive'}
        title={run.archived ? 'Archived — move it back to the active list' : 'Move to the archived list'}
        pressed={Boolean(run.archived)}
        unavailable={live}
        pending={actions.archive.isPending}
        onClick={() => actions.archive.mutate(undefined)}
        className={cn(run.archived && TOGGLE_ON_CLASS)}
      >
        <ArchiveIcon aria-hidden="true" />
      </IconAction>
      {}
      <IconAction
        slot="delete-run"
        label="Delete"
        title="Delete the task, its worktree and its branch"
        unavailable={live ?? gatedReason}
        danger
        onClick={() => actions.setConfirming('delete')}
        className="ml-1"
      >
        <Trash2Icon aria-hidden="true" />
      </IconAction>
      {moreStop || moreEnd || canRemoveTaskWorktree(run) ? (
        <DropdownMenu>
          <IconTooltip label="More actions">
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label="More actions">
                <EllipsisIcon aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
          </IconTooltip>
          <DropdownMenuContent align="end" data-slot="run-more-menu">
            {canRemoveTaskWorktree(run) ? (
              <DropdownMenuItem disabled={actions.removeWorktree.isPending} onSelect={() => actions.setWorktreeRemovalOpen(true)}>
                <FolderMinusIcon aria-hidden="true" /> Remove worktree…
              </DropdownMenuItem>
            ) : null}
            {moreEnd ? (
              <DropdownMenuItem onSelect={() => actions.finish.mutate()}>
                <CheckIcon aria-hidden="true" /> End session
              </DropdownMenuItem>
            ) : null}
            {moreStop ? (
              <DropdownMenuItem variant="destructive" onSelect={() => actions.setConfirming('cancel')}>
                <CircleStopIcon aria-hidden="true" /> Stop
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </span>
  )
}

function IconAction({
  slot,
  label,
  title,
  unavailable,
  pending = false,
  pressed,
  danger = false,
  onClick,
  className,
  children,
}: {
  slot: string
  label: string
  title: string
  /** The reason it cannot be used right now; greys it out and replaces `title` as its tooltip. */
  unavailable?: string
  pending?: boolean
  pressed?: boolean
  danger?: boolean
  onClick: () => void
  className?: string
  children: ReactNode
}) {
  const blocked = unavailable !== undefined
  return (
    <IconTooltip label={unavailable ?? title}>
      <Button
        variant="ghost"
        size="icon-sm"
        data-slot={slot}
        aria-label={label}
        aria-pressed={pressed}
        aria-disabled={blocked || undefined}
        disabled={pending}
        onClick={blocked ? undefined : onClick}
        className={cn(
          className,
          danger && 'hover:bg-danger/10 hover:text-danger',
          blocked && 'cursor-not-allowed opacity-50 hover:bg-transparent hover:text-muted-foreground',
        )}
      >
        {children}
      </Button>
    </IconTooltip>
  )
}

/**
 * "Open in…" session takeover (#open-in): resume the session in a real terminal, open the run's
 * worktree in a local editor / Finder / terminal / agent CLI, or copy its path.
 *
 * The menu itself is the shared `OpenInMenu` (components/open-in-menu.tsx); what lives here is
 * everything run-SPECIFIC — the resume item, which agent handoffs are currently usable, the
 * `(resume)` labelling, and the copy-path row. Renders when the session can be resumed OR the
 * machine offers worktree targets (both empty in hosted mode → nothing to show).
 */
function OpenInMenuForRun({
  run,
  canResume,
  onResume,
}: {
  run: ApiRun
  canResume: boolean
  onResume: () => void
}) {
  const { choices, canResumeHere, open } = useRunOpenChoices(run, canResume)
  if (!canResumeHere && choices.length === 0) return null

  const copyPath = () => {
    const path = run.worktreePath
    if (!path) return
    void writeClipboard(path)
      .then(() => toast('Worktree path copied'))
      .catch(() => toast(`Path: ${path}`))
  }

  return (
    <OpenInMenu
      choices={choices}
      onPick={open}
      title="Resume in a terminal, or open the worktree locally"
      leading={
        canResumeHere ? (
          <DropdownMenuItem data-target="terminal-resume" onSelect={onResume}>
            <SquareTerminalIcon aria-hidden="true" />
            Terminal (resume session)
          </DropdownMenuItem>
        ) : null
      }
      trailing={
        run.worktreePath ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={copyPath}>
              <CopyIcon aria-hidden="true" />
              Copy worktree path
            </DropdownMenuItem>
          </>
        ) : null
      }
    />
  )
}

/**
 * The editable title (#389): a plain h1 with a pencil that only appears on hover (mockup
 * `.pencil-btn`), flipping into an inline input. Enter/blur commit through `usePatchRun`
 * (the server stores it as both `title` and `titleSummary`), Escape abandons the draft.
 * The rename machine itself is shared with the Tasks table (`components/editable-title.tsx`).
 */
function EditableTitle({ run }: { run: ApiRun }) {
  const patch = usePatchRun(run.id)
  const title = runTitle(run)
  const draft = useDraft(run.id, 'title')
  const editor = useTitleEditor(title, (next) =>
    patch.mutate({ title: next }, { onError: (error) => toast(error.message, { tone: 'danger' }) }),
  )
  const drafted: TitleEditor = {
    ...editor,
    setDraft: (value) => {
      editor.setDraft(value)
      draft.setText(value)
    },
    commit: () => {
      editor.commit()
      draft.clear()
    },
    cancel: () => {
      editor.cancel()
      draft.clear()
    },
  }

  const begin = useRef(editor.beginWith)
  begin.current = editor.beginWith
  const editing = editor.editing
  useEffect(() => {
    if (editing || !draft.ready || !draft.hasDraft) return
    begin.current(draft.text)
  }, [draft.hasDraft, draft.ready, draft.text, editing])

  if (editor.editing) {
    return <TitleEditInput editor={drafted} className="flex-1 text-lead font-semibold" />
  }

  return (
    <span className="group flex min-w-0 items-center gap-1">
      <h1 className="min-w-0 truncate text-lead font-semibold" title={run.task}>
        {title}
      </h1>
      <button
        type="button"
        aria-label="Rename task"
        onClick={editor.begin}
        className="shrink-0 rounded-sm p-1 text-soft-foreground opacity-0 transition-opacity group-hover:opacity-100 hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
      >
        <PencilIcon className="size-3.5" aria-hidden="true" />
      </button>
    </span>
  )
}

/** Copyable task branch with confirmation kept local so hovering it does not re-render MetaRow. */
function CopyBranchChip({ branch }: { branch: string }) {
  const [copied, setCopied] = useState(false)
  const [tooltipOpen, setTooltipOpen] = useState(false)
  const dismissTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(
    () => () => {
      if (dismissTimer.current !== null) clearTimeout(dismissTimer.current)
    },
    [],
  )

  const copy = () => {
    void writeClipboard(branch)
      .then(() => {
        setCopied(true)
        setTooltipOpen(true)
        if (dismissTimer.current !== null) clearTimeout(dismissTimer.current)
        dismissTimer.current = setTimeout(() => {
          dismissTimer.current = null
          setTooltipOpen(false)
        }, 1_500)
      })
      .catch(() => toast(`Branch: ${branch}`))
  }

  return (
    <TooltipProvider>
      <Tooltip
          open={tooltipOpen}
          onOpenChange={(open) => {
            if (open && dismissTimer.current === null) setCopied(false)
            setTooltipOpen(open)
          }}
        >
          <TooltipTrigger asChild>
            <button
              type="button"
              data-slot="branch-chip"
              className="cursor-copy rounded-sm border border-border bg-card px-1.5 py-px font-mono text-meta font-medium hover:bg-muted focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
              aria-label={`Copy branch name ${branch}`}
              onClick={copy}
            >
              {branch}
              <span className="sr-only" role="status">
                {copied ? 'Branch name copied' : ''}
              </span>
            </button>
          </TooltipTrigger>
          <TooltipContent>{copied ? 'Copied' : 'Copy branch name'}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}

/** workflow · branch chip · ± on the left; tokens · cost · agent icon on the right (mockup
 *  `.meta-row`, #416). Each part renders only when the record carries it — absence is absence,
 *  not a placeholder. Runner and model no longer sit in the loose dot-list (#416): they read as
 *  a status for the *active* session, so they move into the agent badge next to the token
 *  count, revealed on hover/focus rather than always-on text. */
function MetaRow({
  run,
  references,
  actions,
  showTokens,
  showCost,
  automationsAvailable,
  continuationEngine,
}: {
  run: ApiRun
  /** The header's resolved references (`useRunReferences`) — its PR chips are painted here. */
  references: ReturnType<typeof taskReferences>
  /** The run's actions, closing the row on desktop. */
  actions?: ReactNode
  showTokens: boolean
  showCost: boolean
  continuationEngine?: ReactNode
  /** `capabilities.automations` (#801). A run launched while automations were on keeps its
   *  `run.automation` provenance forever, so the chip must survive the flag going off — as
   *  plain text, because the route it used to link to is disabled. */
  automationsAvailable: boolean
}) {
  const repoBase = useProjectRepoBase()
  const parts: ReactNode[] = [<span key="workflow">{workflowLabel(run)}</span>]
  const branch = run.branch
  if (branch) {
    parts.push(<CopyBranchChip key="branch" branch={branch} />)
  }
  if (run.diffStat) parts.push(<DiffStatLabel key="diff" stat={run.diffStat} />)
  parts.push(...prChipNodes(run, references))
  const issueUrl = taskIssueUrl(run, repoBase)
  if (issueUrl && isHttpUrl(issueUrl)) {
    const number = prNumber(issueUrl)
    parts.push(
      <ReferenceChip
        key="issue"
        reference={{ kind: 'Issue', ...(number ? { number: Number(number) } : {}), url: issueUrl }}
        taskTitle={runTitle(run)}
        className="h-5"
      />,
    )
  }
  if (run.automation) {
    parts.push(
      automationsAvailable ? (
        <Link
          key="automation"
          to={`/automations/${encodeURIComponent(run.automation.automationId)}/log`}
          className="rounded-sm border border-border bg-card px-1.5 py-px text-meta font-medium hover:text-foreground"
        >
          Automation
        </Link>
      ) : (
        <span
          key="automation"
          data-slot="automation-origin"
          title="Automations are off on this server (CEZ_AUTOMATIONS)"
          className="rounded-sm border border-border bg-card px-1.5 py-px text-meta font-medium"
        >
          Automation
        </span>
      ),
    )
  }

  return (
    <div
      data-slot="run-meta"
      className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground md:mt-1.5 md:gap-y-1"
    >
      {parts.map((part, index) => (
        <Fragment key={index}>
          {index > 0 ? (
            <span className="text-soft-foreground" aria-hidden="true">
              ·
            </span>
          ) : null}
          {part}
        </Fragment>
      ))}
      {}
      <RunUsage
        run={run}
        showTokens={showTokens}
        showCost={showCost}
        continuationEngine={continuationEngine}
        className="ml-auto"
      />
      {actions}
    </div>
  )
}

/** The task's references, resolved once for the whole header so every chip — the PR chips by the
 *  git button, the issue chip in the details row — is answered by the same status batch. */
export function useRunReferences(run: ApiRun) {
  const repoBase = useProjectRepoBase()
  const projectId = useReferenceProjectId()
  const references = useMemo(() => taskReferences(run, repoBase), [run, repoBase])
  const requests = useMemo(
    () =>
      projectId === undefined
        ? []
        : references.map((reference) => ({
            projectId,
            kind: reference.kind,
            number: reference.number,
          })),
    [references, projectId],
  )
  return { projectId, references, requests }
}

/** The task's pull-request chips, one per PR, for the details row. */
function prChipNodes(run: ApiRun, references: ReturnType<typeof taskReferences>): ReactNode[] {
  const chips: ReactNode[] = []
  const prReferences: { kind: 'PR' | 'Issue'; number?: number; url?: string }[] = references.filter(
    (reference) => reference.kind === 'PR',
  )
  const prUrl = taskPrUrl(run)
  if (prUrl && isHttpUrl(prUrl) && !prReferences.some((reference) => reference.url === prUrl)) {
    prReferences.push({ kind: 'PR', url: prUrl })
  }
  const [first] = prReferences
  if (!first) return chips
  chips.push(
    <span key="pr" data-slot="run-pr-refs" className="flex flex-nowrap items-center gap-1">
      <ReferenceChip
        reference={first}
        taskTitle={runTitle(run)}
        className="h-5 shrink-0"
        conflictAction={<ResolveConflictsButton run={run} prNumber={first.number} />}
      />
      {prReferences.length > 1 ? (
        <ReferenceOverflow
          references={prReferences}
          taskTitle={runTitle(run)}
          hidden={prReferences.length - 1}
          conflictActionFor={(reference) => <ResolveConflictsButton run={run} prNumber={reference.number} />}
        />
      ) : null}
    </span>,
  )
  return chips
}

/** Tokens · cost · the agent badge — what the run has spent, and on what. */
function RunUsage({
  run,
  showTokens,
  showCost,
  continuationEngine,
  className,
}: {
  run: ApiRun
  showTokens: boolean
  showCost: boolean
  continuationEngine?: ReactNode
  className?: string
}) {
  const showLiveUsage = useLiveUsageEnabled() && liveUsageParts(run.liveUsage).length > 0
  const account = accountPart(useRunClaudeAccount(run, showLiveUsage))
  const usage: ReactNode[] = []
  if (showLiveUsage) usage.push(<LiveUsage key="live" usage={run.liveUsage} account={account} />)
  if (showTokens && (run.inputTokens !== undefined || run.outputTokens !== undefined)) {
    usage.push(
      <DirectionalUsage
        key="tokens"
        inputTokens={run.inputTokens}
        outputTokens={run.outputTokens}
      />,
    )
  }
  if (showCost && run.costUsd) {
    usage.push(
      <span key="cost" className="tabular-nums">
        {formatCost(run.costUsd)}
      </span>,
    )
  }

  return (
    <span data-slot="run-usage" className={cn('flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground', className)}>
      {usage.map((part, index) => (
        <Fragment key={index}>
          {index > 0 ? (
            <span className="text-soft-foreground" aria-hidden="true">
              ·
            </span>
          ) : null}
          {part}
        </Fragment>
      ))}
      <AgentBadge run={run} continuationEngine={continuationEngine} />
    </span>
  )
}

/**
 * "Dispatched by <parent>" — one row linking a dispatched task back to the task that ordered it
 * (spec `.ai/specs/2026-09-10-dispatch.md`).
 *
 * Provenance, so it renders whether or not `capabilities.dispatch` is still on: a run created by
 * a dispatch keeps its `dispatch.parentRunId` forever, and hiding the line on a server that later
 * turned the flag off would leave a thread that cannot explain who ordered it. The parent's TITLE
 * comes from the run list this page already holds; a parent outside that list (another project,
 * or pruned) still gets its link, labelled by its id.
 */
function DispatchParentLine({ run }: { run: ApiRun }) {
  const runs = useRuns()
  const parentRunId = run.dispatch?.parentRunId
  if (parentRunId === undefined) return null
  const parent = (runs.data ?? []).find((candidate) => candidate.id === parentRunId)
  const attention = parent ? deriveAttention(parent) : null
  return (
    <div
      data-slot="dispatch-parent-line"
      className="mt-1 flex min-w-0 items-center gap-2 overflow-hidden text-xs text-muted-foreground"
    >
      <span className="shrink-0">Dispatched by</span>
      <Link
        to={`/tasks/${parentRunId}`}
        data-slot="dispatch-parent"
        data-run-id={parentRunId}
        className="inline-flex min-w-0 items-center gap-1.5 truncate hover:text-foreground"
      >
        {attention ? <StatusDot tone={attention.tone} pulse={attention.pulse} /> : null}
        <span className="truncate">{parent ? runTitle(parent) : parentRunId}</span>
      </Link>
    </div>
  )
}

/** Above this many dispatched children the Subtasks list starts COLLAPSED. Four chips is roughly
 *  the one row the line was drawn as; a gauntlet parent with a hundred of them wrapped into a wall
 *  that owned the viewport and pushed the transcript off screen — the very thing the original
 *  "deliberately one row" note meant to prevent — so past that row the reader opts in instead. */
const SUBTASKS_OPEN_BY_DEFAULT_MAX = 4

/** Which runs the reader has opened (or closed) the Subtasks list for. Module-level and run-keyed
 *  for exactly the reasons `detailsOpenByRun` above is: a Session → Changes hop remounts this
 *  header and plain `useState` would forget the choice, while run A → run B does NOT remount and
 *  `useState` would carry A's choice into B. Session-lifetime only; nothing persisted. */
const subtasksOpenByRun = new Map<string, boolean>()

/**
 * "Subtasks — <child> · <child> …" — the tasks this one dispatched, behind a disclosure.
 *
 * Derived from the run list this page already holds rather than fetched: a child's link is its
 * id and its dot is its status, both of which `useRuns()` carries and keeps live over the run
 * stream. Nothing renders for a run that dispatched nothing — which is every run on a server
 * that never turned dispatch on.
 *
 * Bounded three ways, because a dispatching parent's child count is unbounded:
 *  - past `SUBTASKS_OPEN_BY_DEFAULT_MAX` the list starts closed, and the summary row carries the
 *    count plus a per-status tally, so a collapsed list still answers "how is the fan-out going";
 *  - open, it scrolls at `max-h-28` (~5 wrapped rows) instead of growing without limit;
 *  - closed, the links leave the DOM rather than hiding visually — same reasoning as the phone
 *    meta disclosure above, no invisible-but-focusable links in the tab order.
 */
function DispatchChildrenLine({ run }: { run: ApiRun }) {
  const runs = useRuns()
  const [, bumpSubtasks] = useReducer((n: number) => n + 1, 0)
  const listId = useId()
  const children = (runs.data ?? []).filter(
    (candidate) => candidate.dispatch?.parentRunId === run.id,
  )
  if (children.length === 0) return null
  const open = subtasksOpenByRun.get(run.id) ?? children.length <= SUBTASKS_OPEN_BY_DEFAULT_MAX
  const toggle = () => {
    subtasksOpenByRun.set(run.id, !open)
    bumpSubtasks()
  }
  return (
    <div data-slot="dispatch-children" className="mt-1 min-w-0 text-xs text-muted-foreground">
      <button
        type="button"
        data-slot="dispatch-children-toggle"
        aria-controls={listId}
        aria-expanded={open}
        onClick={toggle}
        className="flex min-w-0 max-w-full items-center gap-1.5 overflow-hidden hover:text-foreground"
      >
        <ChevronDownIcon
          aria-hidden="true"
          className={cn('size-3 shrink-0 transition-transform', !open && '-rotate-90')}
        />
        <span className="shrink-0">Subtasks</span>
        <span data-slot="dispatch-children-count" className="shrink-0 tabular-nums">
          {children.length}
        </span>
        <SubtaskTally subtasks={children} />
      </button>
      {open ? (
        <div
          id={listId}
          data-slot="dispatch-children-list"
          className="mt-0.5 flex max-h-28 min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 overflow-y-auto overscroll-contain pl-[1.125rem]"
        >
          {children.map((child) => {
            const attention = deriveAttention(child)
            return (
              <Link
                key={child.id}
                to={`/tasks/${child.id}`}
                data-slot="dispatch-child"
                data-run-id={child.id}
                title={`${runTitle(child)} — ${attention.label}`}
                className="inline-flex max-w-52 items-center gap-1.5 truncate hover:text-foreground"
              >
                <StatusDot tone={attention.tone} pulse={attention.pulse} />
                <span className="truncate">{runTitle(child)}</span>
              </Link>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}

/**
 * "3 running · 1 needs you · 20 done" — the children's statuses, counted, in attention order.
 *
 * What makes the collapsed state honest: the point of the row is the fan-out's health, and a bare
 * "Subtasks 100" hides precisely the child that stopped to ask something. Ordered by the canonical
 * `ATTENTION_RANK` (and grouped by `deriveAttention`'s own label) so the rung that wants a human
 * is read first, never buried behind the done pile.
 */
function SubtaskTally({ subtasks }: { subtasks: ApiRun[] }) {
  const byLabel = new Map<string, { tone: AttentionTone; pulse: boolean; rank: number; count: number }>()
  for (const child of subtasks) {
    const attention = deriveAttention(child)
    const seen = byLabel.get(attention.label)
    if (seen) {
      seen.count += 1
      continue
    }
    byLabel.set(attention.label, {
      tone: attention.tone,
      pulse: attention.pulse,
      rank: ATTENTION_RANK[attention.bucket],
      count: 1,
    })
  }
  const tally = [...byLabel.entries()].sort(([, a], [, b]) => a.rank - b.rank || b.count - a.count)
  return (
    <span data-slot="dispatch-children-tally" className="flex min-w-0 items-center gap-2 overflow-hidden">
      {tally.map(([label, group]) => (
        <span key={label} className="inline-flex shrink-0 items-center gap-1">
          <StatusDot tone={group.tone} pulse={group.pulse} />
          <span className="tabular-nums">{group.count}</span>
          <span>{label}</span>
        </span>
      ))}
    </span>
  )
}

function MonitoringSchedule({ run }: { run: ApiRun }) {
  if (run.status !== 'running' || run.activity !== 'monitoring') return null
  if (run.monitoringWakeCapReached) {
    return (
      <p data-slot="monitoring-schedule" role="status" className="mt-1 text-xs text-muted-foreground">
        Automatic checks paused — 40/40 reached
      </p>
    )
  }
  const wakeAt = run.monitoringWakeAt ? new Date(run.monitoringWakeAt) : null
  const validWakeAt = wakeAt && Number.isFinite(wakeAt.getTime()) ? wakeAt : null
  if (!validWakeAt) {
    return (
      <p data-slot="monitoring-schedule" role="status" className="mt-1 text-xs text-muted-foreground">
        Parked — no automatic check scheduled
      </p>
    )
  }
  const label = new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'long',
  }).format(validWakeAt)
  return (
    <p data-slot="monitoring-schedule" role="status" className="mt-1 text-xs text-muted-foreground">
      Next automatic check{' '}
      <time dateTime={run.monitoringWakeAt} className="font-medium text-foreground">
        {label}
      </time>
    </p>
  )
}

/** The agent icon by the token counter (#416): hover/focus reveals the runner, account, model and
 *  canonical model identity — the answer to "what am I actually running here?" — without turning
 *  them into permanent text next to the live status pill (the chat box's engine pills say it). Always rendered (a run always has an
 *  effective runner, `model` reads "auto" when the runner picks it), and reuses the same
 *  click/keyboard-accessible `DropdownMenu` as the rest of this header instead of inventing a
 *  hover-only affordance.
 *
 *  This is the production reader for `RunRecord.modelIdentity` (#546): the field was persisted by
 *  #405 for cost attribution and replay and had none, which is how a persisted field rots into
 *  something nobody can tell is load-bearing. The menu is the right home for it — it answers a
 *  question only a user debugging "which provider actually served this?" asks, so it belongs
 *  behind the same disclosure as the account rather than in the truncating summary line. */
function AgentBadge({ run, continuationEngine }: { run: ApiRun; continuationEngine?: ReactNode }) {
  const { runner, account, model, identity, summary } = useRunEngine(run)
  return (
    <DropdownMenu>
      {}
      <IconTooltip label={summary}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            data-slot="agent-badge"
            aria-label={`Agent: ${runner}, ${account ? `account ${account}, ` : ''}model ${model}`}
            className="flex shrink-0 items-center rounded-sm p-1 text-soft-foreground hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
          >
            <BotIcon className="size-3.5 shrink-0" aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
      </IconTooltip>
      <DropdownMenuContent align="end" className="min-w-[9rem]">
        <DropdownMenuLabel className="font-mono text-meta font-normal text-muted-foreground">
          runner: {runner}
        </DropdownMenuLabel>
        {}
        {account ? (
          <DropdownMenuLabel
            data-slot="agent-badge-account"
            className="font-mono text-meta font-normal text-muted-foreground"
          >
            account: {account}
          </DropdownMenuLabel>
        ) : null}
        <DropdownMenuLabel className="font-mono text-meta font-normal text-muted-foreground">
          model: {model}
        </DropdownMenuLabel>
        {identity ? (
          <DropdownMenuLabel
            data-slot="agent-badge-identity"
            className="font-mono text-meta font-normal text-muted-foreground"
          >
            identity: {identity}
          </DropdownMenuLabel>
        ) : null}
        {continuationEngine ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="pb-1 text-meta font-normal text-muted-foreground">
              Next continuation
            </DropdownMenuLabel>
            <div
              data-slot="agent-badge-engine-picker"
              className="px-2 pb-1"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => event.stopPropagation()}
            >
              {continuationEngine}
            </div>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** The title row's git step (desktop) and the phone action menu, from one `useRunGitStep`. A
 *  component of its own because the step reads the PR's forge status, which only a component
 *  rendered INSIDE the header's `ReferenceStatusProvider` can see. */
function GitStepAndKebab({
  run,
  actions,
  showRunControls,
}: {
  run: ApiRun
  actions: RunActions
  showRunControls: boolean
}) {
  const git = useRunGitStep(run)
  return (
    <>
      {}
      <span className="hidden md:contents">
        <GitActions action={git.action} pending={git.pending} onAction={git.onAction} />
      </span>
      <ActionsKebab run={run} actions={actions} git={git} showRunControls={showRunControls} />
      {git.dialogs}
    </>
  )
}

/** The <md action surface: everything the desktop rows offer, folded into one menu next to the
 *  status (the mockup's mobile pattern). Rendered from the ⌘P palette's command list
 *  (`buildTaskCommands`), so the two cannot disagree about what a run offers: the git step first,
 *  then the state toggles in their one ON pattern, Stop only where the composer is not there to
 *  carry it. Unlike the palette, a menu this small hides what is unavailable — except the git
 *  step, whose disabled reason is the point. */
function ActionsKebab({
  run,
  actions,
  git,
  showRunControls,
}: {
  run: ApiRun
  actions: RunActions
  git: RunGitStep
  showRunControls: boolean
}) {
  const canTerminal = useCanOpenTerminal(run)
  const commands = buildTaskCommands(
    { run, canResume: canTerminal, git: git.action, gitPending: git.pending, workspace: null, terminalAvailable: false, openChoices: [], taskUrl: '' },
    {
      markRead: () => actions.markRead.mutate(),
      markUnread: () => actions.markUnread.mutate(),
      pin: () => actions.pin.mutate(),
      archive: () => actions.archive.mutate(undefined),
      rename: () => {},
      finish: () => actions.finish.mutate(),
      confirmStop: () => actions.setConfirming('cancel'),
      confirmDelete: () => actions.setConfirming('delete'),
      resumeInTerminal: () => actions.terminal.mutate(),
      gitAction: git.onAction,
      openIn: () => {},
      navigate: () => {},
      openUrl: () => {},
      copy: () => {},
    },
  )
  const byId = new Map(commands.map((command) => [command.id, command]))
  const pick = (id: string) => {
    const command = byId.get(id)
    return command && command.unavailable === undefined ? command : undefined
  }
  const steps = commands.filter((command) => command.group === 'git' && command.id.startsWith('git:'))
  const middle = [
    showRunControls ? pick('end-session') : undefined,
    pick('open:terminal-resume'),
    pick('toggle-read'),
    pick('pin'),
    pick('archive'),
  ].filter((command): command is TaskCommand => command !== undefined)
  const stop = showRunControls ? pick('stop') : undefined
  const remove = pick('delete')
  const pending: Record<string, boolean> = {
    'toggle-read': actions.markRead.isPending || actions.markUnread.isPending,
    pin: actions.pin.isPending,
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label="Run actions" className="md:hidden">
          <EllipsisVerticalIcon aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" data-slot="run-actions-menu">
        {steps.length > 0 ? (
          <>
            {steps.map((step) => (
              <DropdownMenuItem
                key={step.id}
                data-action={step.id.slice('git:'.length)}
                disabled={step.unavailable !== undefined}
                title={step.unavailable}
                onSelect={() => step.perform()}
              >
                {step.icon}
                {step.label}
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
          </>
        ) : null}
        {middle.map((command) => (
          <DropdownMenuItem
            key={command.id}
            data-slot={KEBAB_SLOTS[command.id]}
            aria-pressed={command.id in KEBAB_SLOTS || command.id === 'archive' ? Boolean(command.pressed) : undefined}
            disabled={pending[command.id]}
            onSelect={() => command.perform()}
          >
            {command.pressed ? onIcon(command.icon) : command.icon}
            {KEBAB_LABELS[command.id] ?? command.label}
          </DropdownMenuItem>
        ))}
        {canRemoveTaskWorktree(run) ? (
          <DropdownMenuItem disabled={actions.removeWorktree.isPending} onSelect={() => actions.setWorktreeRemovalOpen(true)}>
            <FolderMinusIcon aria-hidden="true" /> Remove worktree…
          </DropdownMenuItem>
        ) : null}
        {stop || remove ? <DropdownMenuSeparator /> : null}
        {[stop, remove].map((command) =>
          command ? (
            <DropdownMenuItem key={command.id} variant="destructive" onSelect={() => command.perform()}>
              {command.icon} {KEBAB_LABELS[command.id] ?? command.label}
            </DropdownMenuItem>
          ) : null,
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const KEBAB_SLOTS: Record<string, string> = { 'toggle-read': 'unread-toggle', pin: 'pin-run' }
const KEBAB_LABELS: Record<string, string> = { 'open:terminal-resume': 'Terminal', stop: 'Stop', delete: 'Delete' }

/** The ON pattern on a toggle's icon — violet and filled, like its desktop twin. */
function onIcon(icon: ReactNode): ReactNode {
  if (!isValidElement<{ className?: string }>(icon)) return icon
  return cloneElement(icon, { className: cn(icon.props.className, TOGGLE_ON_ICON_CLASS) })
}

/** "take over interactively: cd … && claude --resume …" — the legacy `#d-resume` line, now
 *  copyable. Local-machine phrasing; hosted mode (R5, `capabilities.localHandoff`) will swap the
 *  cd-prefix for a bare resume command. */
function ResumeHintLine({ hint }: { hint: string }) {
  return (
    <button
      type="button"
      data-slot="resume-hint"
      title="Copy the command"
      onClick={() => void copyToClipboard(hint, 'Command copied to clipboard.')}
      className="mb-2 flex w-full min-w-0 items-center gap-1.5 rounded-sm px-1 py-0.5 text-left font-mono text-meta text-soft-foreground hover:bg-muted hover:text-foreground"
    >
      <CopyIcon className="size-3 shrink-0" aria-hidden="true" />
      <span className="truncate">take over interactively: {hint}</span>
    </button>
  )
}

const HEADER_COLLAPSED_KEY = 'cez:run-header-collapsed'

/** Whether the desktop header is folded — one answer for every task, kept in this browser. */
function useHeaderCollapsed(): [boolean, (next: boolean) => void] {
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return window.localStorage.getItem(HEADER_COLLAPSED_KEY) === '1'
    } catch {
      return false
    }
  })
  const update = (next: boolean) => {
    setCollapsed(next)
    try {
      if (next) window.localStorage.setItem(HEADER_COLLAPSED_KEY, '1')
      else window.localStorage.removeItem(HEADER_COLLAPSED_KEY)
    } catch {
    }
  }
  return [collapsed, update]
}
