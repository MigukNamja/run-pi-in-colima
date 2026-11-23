import { queueWaitLabel } from '@/lib/queue-wait-label'
import { titleWithModel } from '@/lib/actual-model'
import { ScheduledTasks } from '@/components/scheduled-tasks'
import { IconTooltip } from '@/components/ui/icon-tooltip'
import { useScheduledTasksGate } from '@/lib/scheduled-tasks-gate'
import { ChevronDownIcon, ScaleIcon } from 'lucide-react'
import * as React from 'react'
import { useArchiveRun, useHealth, usePinRun, useProjectRepoBase, useReferenceProjectId, useRunsForProject } from '@/api/queries'
import { Link, scopeTo, useActiveProjectId, useProjectMatch } from '@/lib/project-router'
import type { RunRecord } from '@open-mercato/cezar-api-client'
import { DiffStatLabel } from '@/components/diff-stat'
import { useListView } from '@/components/list-view'
import { ArchiveToggle } from '@/components/archive-toggle'
import { PinToggle } from '@/components/pin-toggle'
import { TaskReferenceChip } from '@/components/reference-conflict-action'
import { ReferenceStatusProvider } from '@/components/reference-status'
import { StatusDot } from '@/components/status-dot'
import { toast } from '@/components/ui/toaster'
import { UnreadMarker } from '@/components/unread-marker'
import { deriveAttention } from '@/lib/attention'
import { shortAge } from '@/lib/format'
import { isReadDoneItem, isUnread } from '@/lib/read-state'
import { isRunActive } from '@/lib/run-status'
import { directionalUsageText } from '@/components/directional-usage'
import {
  groupRuns,
  lastActivityAt,
  listCounts,
  refPrefixMatches,
  runTitle,
  splitRefPrefix,
  type ListView,
  type QuickListBucket,
  type QuickListRow,
} from '@/lib/task-groups'
import { filterRunsByOrigin } from '@/lib/task-filters'
import { useTaskOrigin } from '@/lib/task-origin'
import { dispatchKindLabel, subtaskLabel, taskTreeRows } from '@/lib/task-tree'
import { formatCost, taskReference, taskReferences } from '@/lib/tasks-table'
import { usageMetricVisibility } from '@/lib/token-metrics'
import { useNow } from '@/lib/use-now'
import { cn } from '@/lib/utils'
import { ImpactChip } from '@/routes/task-assets/impact-chip'

/**
 * The sidebar's task quick-list (spec, "App shell & navigation"): Active/Archived tabs, then the
 * runs grouped Needs you / Working / Recent, with variant groups collapsed into one tile.
 *
 * Presentational — every decision it paints (which bucket, which order, which dot, whether a
 * group collapses) is made by `lib/task-groups.ts` and `lib/attention.ts`, which are pure and
 * table-tested. What is left here is markup, the router, and the expand/collapse toggle.
 */
/** The repo web root of the project a list of rows belongs to — what turns a reference known only
 *  by number into a link. Provided by whichever container knows the project; absent = no link. */
export const RepoBaseContext = React.createContext<string | undefined>(undefined)

export function TaskQuickList({
  runs,
  view,
  onViewChange,
  currentRunId = null,
  now = Date.now(),
  showTokens = true,
  showCost = true,
  onTogglePin,
  onToggleArchive,
}: {
  runs: RunRecord[]
  view: ListView
  onViewChange: (view: ListView) => void
  /** The run open at `/tasks/:id`, so its row can show as active. */
  currentRunId?: string | null
  /** Injected so the ages are not racing the clock in tests. */
  now?: number
  /** Presentation capability; defaults visible for older health responses and direct renders. */
  showTokens?: boolean
  showCost?: boolean
  /** Pin/unpin one row (#935). The container owns the mutation, because WHICH project a row
   *  belongs to is a container's question — this list is painted for other projects too. */
  onTogglePin?: (run: RunRecord, pinned: boolean) => void
  onToggleArchive?: (run: RunRecord, archived: boolean) => void
}) {
  const counts = listCounts(runs)
  const buckets = groupRuns(runs, view)
  const pinToggle = view === 'archived' ? undefined : onTogglePin

  return (
    <div data-slot="quick-list">
      {}
      <div className="sticky top-0 z-10 bg-sidebar pt-2 pb-1">
        <div className="inline-flex w-full gap-0.5 rounded-md bg-muted p-[3px]">
          <ViewTab view="active" current={view} onSelect={onViewChange} count={counts.active}>
            Active
            {}
            {counts.waiting > 0 && view !== 'active' ? (
              <StatusDot tone="pending" pulse data-slot="waiting-dot" aria-label="needs you" />
            ) : null}
          </ViewTab>
          <ViewTab view="archived" current={view} onSelect={onViewChange} count={counts.archived}>
            Archived
          </ViewTab>
        </div>
      </div>

      {buckets.length === 0 ? (
        <p className="px-3 py-3.5 text-label text-muted-foreground">
          {view === 'archived' ? 'Nothing archived yet.' : 'No tasks yet — describe one.'}
        </p>
      ) : (
        <QuickListBuckets
          buckets={buckets}
          currentRunId={currentRunId}
          now={now}
          showTokens={showTokens}
          showCost={showCost}
          onTogglePin={pinToggle}
          onToggleArchive={onToggleArchive}
        />
      )}
    </div>
  )
}

/**
 * The bucketed rows alone — the piece the multi-project sidebar reuses per project group
 * (step 3.3), without the Active/Archived tabs that belong to the boot list's framing.
 *
 * `scope` prefixes every row target with an EXPLICIT `/p/<id>` (a non-active project's rows
 * must land in that project); `null` keeps the wrapper-Link default — the active scope.
 */
export function QuickListBuckets({
  buckets,
  currentRunId = null,
  now = Date.now(),
  scope = null,
  showTokens = true,
  showCost = true,
  onTogglePin,
  onToggleArchive,
}: {
  buckets: QuickListBucket[]
  currentRunId?: string | null
  now?: number
  scope?: string | null
  showTokens?: boolean
  showCost?: boolean
  onTogglePin?: (run: RunRecord, pinned: boolean) => void
  onToggleArchive?: (run: RunRecord, archived: boolean) => void
}) {
  const [expanded, setExpanded] = React.useState<ReadonlySet<string>>(() => new Set())
  const toggleGroup = (groupId: string) =>
    setExpanded((current) => {
      const next = new Set(current)
      if (!next.delete(groupId)) next.add(groupId)
      return next
    })

  return (
    <>
      {buckets.map((bucket) => (
        <div key={bucket.label} data-slot="quick-list-bucket" data-bucket={bucket.label}>
          <h2 className="px-3 pt-2.5 pb-1 eyebrow text-soft-foreground">
            {bucket.label}
          </h2>
          {nestRows(bucket.rows).map((node) => (
            <Row
              key={node.run.id}
              row={node.run.row}
              depth={node.depth}
              childCount={node.childCount}
              currentRunId={currentRunId}
              now={now}
              scope={scope}
              showTokens={showTokens}
              showCost={showCost}
              expanded={node.run.row.kind === 'group' && expanded.has(node.run.row.groupId)}
              onToggle={toggleGroup}
              onTogglePin={onTogglePin}
              onToggleArchive={onToggleArchive}
            />
          ))}
        </div>
      ))}
    </>
  )
}

/**
 * One bucket's rows, with dispatched children nested under the task that ordered them (spec
 * `.ai/specs/2026-09-10-dispatch.md`).
 *
 * Per BUCKET rather than across the whole list, because the bucket is the unit the sidebar
 * actually renders: a child that sits in `Needs you` while its parent is still `Working` is
 * asking for you in its own right, and moving it under a parent in another bucket would file it
 * where nobody is looking. `buildTaskTree`'s "parent not in this list is a root" rule is what
 * makes that fall out — the same rule that covers a search or an Active/Archived filter.
 *
 * A collapsed variant TILE is always a root: it stands for two or three runs at once, so nothing
 * can hang beneath it. Its members keep riding the tile's own expansion.
 */
function nestRows(rows: readonly QuickListRow[]) {
  return taskTreeRows(
    rows.map((row) =>
      row.kind === 'group'
        ? { id: `group:${row.groupId}`, row }
        : { id: row.run.id, dispatch: row.run.dispatch, row },
    ),
  )
}

function ViewTab({
  view,
  current,
  onSelect,
  count,
  children,
}: {
  view: ListView
  current: ListView
  onSelect: (view: ListView) => void
  count: number
  children: React.ReactNode
}) {
  const isActive = view === current
  return (
    <button
      type="button"
      data-slot="view-tab"
      data-view={view}
      aria-pressed={isActive}
      onClick={() => onSelect(view)}
      className={cn(
        'flex h-7 flex-1 items-center justify-center gap-1.5 rounded-[7px] text-label font-medium text-muted-foreground',
        isActive && 'bg-card font-semibold text-foreground shadow-xs'
      )}
    >
      {children}
      {}
      {count > 0 ? <span className="font-mono text-meta tabular-nums">{count}</span> : null}
    </button>
  )
}

function Row({
  row,
  depth,
  childCount,
  currentRunId,
  now,
  scope,
  expanded,
  onToggle,
  showTokens,
  showCost,
  onTogglePin,
  onToggleArchive,
}: {
  row: QuickListRow
  /** Nesting level under the task that dispatched this one; 0 for a top-level row. */
  depth: number
  /** How many tasks THIS one dispatched — the row's "N subtasks" note. */
  childCount: number
  currentRunId: string | null
  now: number
  scope: string | null
  expanded: boolean
  onToggle: (groupId: string) => void
  showTokens: boolean
  showCost: boolean
  onTogglePin?: (run: RunRecord, pinned: boolean) => void
  onToggleArchive?: (run: RunRecord, archived: boolean) => void
}) {
  if (row.kind === 'run') {
    return (
      <RunRow
        run={row.run}
        depth={depth}
        childCount={childCount}
        queuePosition={row.queuePosition}
        currentRunId={currentRunId}
        now={now}
        scope={scope}
        showTokens={showTokens}
        showCost={showCost}
        onTogglePin={onTogglePin}
        onToggleArchive={onToggleArchive}
      />
    )
  }
  return (
    <>
      {}
      <div className="flex items-center rounded-sm hover:bg-muted">
        <button
          type="button"
          data-slot="group-tile"
          data-group-id={row.groupId}
          aria-expanded={expanded}
          onClick={() => onToggle(row.groupId)}
          className="flex min-w-0 flex-1 items-center gap-2 px-2.5 py-[7px] text-left"
        >
          <ChevronDownIcon
            className={cn('size-3 shrink-0 text-soft-foreground transition-transform', !expanded && '-rotate-90')}
            aria-hidden="true"
          />
          {}
          <span className="min-w-[7rem] flex-1 truncate text-ui font-medium">{row.title}</span>
          <span className="shrink-0 rounded-full bg-muted px-1.5 py-px font-mono text-micro font-semibold text-muted-foreground">
            ×{row.members.length}
          </span>
        </button>
        <IconTooltip label="Compare the variants">
          <Link
            to={scopeTo(scope, `/compare/${row.groupId}`)}
            data-slot="group-compare"
            aria-label={`Compare the variants of ${row.title}`}
            className="mr-1.5 inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-soft-foreground hover:bg-violet/10 hover:text-violet"
          >
            <ScaleIcon className="size-3.5" aria-hidden="true" />
          </Link>
        </IconTooltip>
      </div>
      {}
      {expanded
        ? row.members.map((member) => (
            <RunRow
              key={member.id}
              run={member}
              queuePosition={null}
              currentRunId={currentRunId}
              now={now}
              scope={scope}
              variant
              showTokens={showTokens}
              showCost={showCost}
              onTogglePin={onTogglePin}
              onToggleArchive={onToggleArchive}
            />
          ))
        : null}
    </>
  )
}

/**
 * One run.
 *
 * The row is a `<Link>` and the reference chip is its flex *sibling*, not its child: an anchor
 * inside an anchor is invalid, and both targets are real — the row opens the task, the chip opens
 * the PR or issue. The status dot is a sibling too, so the reading order can be dot → chip →
 * title rather than a chip wedged in front of the status it is not about.
 *
 * WIDTH-PRIORITY RULE (#788, option C) — read this before adding anything to this row.
 * The column is 264px by default and the title is the ONLY thing here a person scans for, so:
 *
 *  1. The title is the only element allowed to GROW (`flex-1`) and it has a floor
 *     (`min-w-[7rem]`, replacing the `min-w-0` that let it be squeezed to nothing) that no other
 *     element may push it below.
 *  2. Every other element is metadata and must be DROPPABLE beneath that floor. The mechanism is
 *     the `@container/sidebar` the app shell declares: metadata that does not fit a narrow column
 *     is hidden by a container query and comes back when the user drags the column wider.
 *  3. Anything a dropped element was the only carrier of has to survive somewhere reachable —
 *     the diff numbers keep their `title` tooltip, the reference keeps its own chip.
 *
 * Before this rule the title was the sole compressible item in a row of `shrink-0` metadata, so
 * it absorbed 100% of any deficit — which is how `775: i…` happened.
 */
/**
 * The row's actions — pin (#935) and archive — and the swap that makes room for them.
 *
 * Zero-width at rest rather than `opacity-0` alone, because of the width-priority rule above: a
 * permanently reserved slot is width the title never gets back, on every row, forever. A
 * zero-width group is still focusable and in the tab order, which `hidden` would not be.
 *
 * Three things reveal it, and each answers a different way of reaching the row:
 *  - `group-hover` — the pointer.
 *  - `group-focus-within` — the keyboard, on the row's own link.
 *  - `no-hover` — a device that CANNOT hover, where the first two never fire. The drawer keeps
 *    the sidebar's fixed 264px, so the buttons grow to `size-7` there instead of a 20px target
 *    under a thumb. See the variant's definition in `styles/index.css`.
 *
 * Revealed, the actions take the trailing metadata's place (`ROW_META_YIELD_CLASS`; on a device
 * without hover only the droppable part, `ROW_META_TOUCH_YIELD_CLASS`) and the
 * title gives up its floor (`ROW_TITLE_YIELD_CLASS`), so they never draw over the title on a row
 * whose chips already fill the column. A pinned row follows the same rule — the `Pinned` header
 * already says it is pinned.
 */
export const ROW_ACTIONS_CLASS =
  'flex w-0 shrink-0 items-center gap-0.5 overflow-hidden opacity-0' +
  ' group-hover/task-row:mr-1.5 group-hover/task-row:w-auto group-hover/task-row:opacity-100' +
  ' group-focus-within/task-row:mr-1.5 group-focus-within/task-row:w-auto group-focus-within/task-row:opacity-100' +
  ' no-hover:mr-1.5 no-hover:w-auto no-hover:opacity-100'
export const ROW_ACTION_BUTTON_CLASS = 'no-hover:size-7'
export const ROW_META_YIELD_CLASS = 'group-hover/task-row:hidden group-focus-within/task-row:hidden'
/** Without hover the actions never go away, so only the droppable metadata yields; the age and
 *  the queue position stay — a queue position is carried nowhere else. */
const ROW_META_TOUCH_YIELD_CLASS = 'no-hover:hidden'
const ROW_TITLE_YIELD_CLASS = 'group-hover/task-row:min-w-0 group-focus-within/task-row:min-w-0 no-hover:min-w-0'

const RunRow = React.memo(function RunRow({
  run,
  depth = 0,
  childCount = 0,
  queuePosition,
  currentRunId,
  now,
  scope,
  variant = false,
  showTokens,
  showCost,
  onTogglePin,
  onToggleArchive,
}: {
  run: RunRecord
  /** Nesting level under the task that dispatched this one; 0 for a top-level row. A member row
   *  under an expanded variant tile leaves it at 0 and wears `variant` instead. */
  depth?: number
  /** How many tasks THIS one dispatched. */
  childCount?: number
  queuePosition: number | null
  currentRunId: string | null
  now: number
  /** Explicit `/p/<id>` link scope for a non-active project's row; null = the active scope. */
  scope: string | null
  /** A member row under an expanded group tile: indented, letter-chipped, and labelled with what
   *  actually distinguishes the variants (runner and spend) rather than the shared title. */
  variant?: boolean
  showTokens: boolean
  showCost: boolean
  onTogglePin?: (run: RunRecord, pinned: boolean) => void
  onToggleArchive?: (run: RunRecord, archived: boolean) => void
}) {
  const canArchive = Boolean(onToggleArchive) && (Boolean(run.archived) || !isRunActive(run.status))
  const hasActions = Boolean(onTogglePin) || canArchive
  const attention = deriveAttention(run)
  const statusId = React.useId()
  const isActive = run.id === currentRunId
  const reference = taskReference(run, React.useContext(RepoBaseContext))
  const title = runTitle(run)
  const displayTitle = refPrefixMatches(title, reference?.number) ? splitRefPrefix(title).rest : title
  const unread = isUnread(run)
  const readDone = isReadDoneItem(run)
  const age = variant
    ? ''
    : queuePosition !== null
      ? `#${queuePosition}`
      : shortAge(lastActivityAt(run), now)

  const subtasks = subtaskLabel(childCount)
  const dispatchKind = dispatchKindLabel(run)

  return (
    <div
      data-slot="task-row"
      data-run-id={run.id}
      data-active={isActive ? 'true' : undefined}
      data-depth={depth}
      style={depth > 0 ? { paddingLeft: `${10 + depth * 14}px` } : undefined}
      className={cn(
        'group/task-row flex items-center gap-2 rounded-sm pl-2.5 hover:bg-muted',
        isActive && 'bg-muted',
        variant && 'pl-[26px]'
      )}
    >
      {}
      <Link
        to={scopeTo(scope, `/tasks/${run.id}`)}
        tabIndex={-1}
        aria-hidden="true"
        data-slot="task-row-dot-link"
        className="-ml-2.5 flex shrink-0 items-center self-stretch pl-2.5"
      >
        <StatusDot id={statusId} tone={attention.tone} pulse={attention.pulse} aria-label={attention.label} role="img" />
      </Link>
      {}
      {reference ? (
        <TaskReferenceChip
          run={run}
          reference={reference}
          compact
          className="h-auto shrink-0 gap-[2px] px-1.5 py-px text-micro"
        />
      ) : null}
      <Link
        to={scopeTo(scope, `/tasks/${run.id}`)}
        title={titleWithModel(title, run)}
        aria-current={isActive ? 'page' : undefined}
        aria-describedby={statusId}
        data-slot="task-row-link"
        className={cn('flex min-w-0 flex-1 items-center gap-2 py-[7px]', hasActions ? 'pr-0.5' : 'pr-2.5')}
      >
        {variant ? (
          <span className="inline-flex size-[15px] shrink-0 items-center justify-center rounded-full bg-violet/15 font-mono text-[9.5px] font-semibold text-violet">
            {run.variant ?? '?'}
          </span>
        ) : null}
        <span
          data-slot="task-row-title"
          className={cn(
            'min-w-[7rem] flex-1 truncate text-ui',
            hasActions && ROW_TITLE_YIELD_CLASS,
            unread ? 'font-semibold text-foreground' : readDone ? 'font-medium text-muted-foreground' : 'font-medium'
          )}
        >
          {variant ? variantLabel(run, showTokens, showCost) : displayTitle}
          {run.queueWaitReason && <span className="block truncate text-meta font-normal text-muted-foreground">{queueWaitLabel(run.queueWaitReason)}</span>}
        </span>
        {}
        <span data-slot="task-row-meta" className={cn('contents', hasActions && ROW_META_YIELD_CLASS)}>
          <span data-slot="task-row-meta-droppable" className={cn('contents', hasActions && ROW_META_TOUCH_YIELD_CLASS)}>
            {}
            {dispatchKind ? (
              <span
                data-slot="dispatch-kind"
                className="shrink-0 rounded-full bg-muted px-1.5 py-px text-micro font-medium text-muted-foreground"
              >
                {dispatchKind}
              </span>
            ) : null}
            {}
            {run.diffStat ? (
              <DiffStatLabel
                stat={run.diffStat}
                className="hidden shrink-0 text-micro @min-[23rem]/sidebar:inline"
              />
            ) : null}
            {}
            {subtasks ? (
              <span
                data-slot="subtask-count"
                title={subtasks}
                className="hidden shrink-0 rounded-full bg-muted px-1.5 py-px text-micro font-medium text-muted-foreground @min-[19rem]/sidebar:inline"
              >
                {childCount}
              </span>
            ) : null}
          </span>
          {}
          {}
          {age && (queuePosition !== null || !reference) ? (
            <span
              data-slot="task-row-age"
              className={cn(
                'shrink-0 text-meta text-soft-foreground tabular-nums',
                dispatchKind && depth > 0 && queuePosition === null && 'hidden @min-[19rem]/sidebar:inline',
              )}
            >
              {age}
            </span>
          ) : null}
        </span>
        {}
        {unread ? <UnreadMarker /> : null}
      </Link>
      {}
      {scope === null && run.subject ? <ImpactChip run={run} className={hasActions ? 'mr-0.5' : 'mr-2.5'} /> : null}
      {}
      {hasActions ? (
        <div data-slot="task-row-actions" className={ROW_ACTIONS_CLASS}>
          {onTogglePin ? (
            <PinToggle
              pinned={Boolean(run.pinned)}
              onToggle={(pinned) => onTogglePin(run, pinned)}
              className={ROW_ACTION_BUTTON_CLASS}
            />
          ) : null}
          {canArchive && onToggleArchive ? (
            <ArchiveToggle
              archived={Boolean(run.archived)}
              onToggle={(archived) => onToggleArchive(run, archived)}
              className={ROW_ACTION_BUTTON_CLASS}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  )
})

/** A variant row's subtitle: what differs between A and B — the backend and what it has spent.
 *  `runner` is absent on records predating the choice; those are Claude by definition. */
function variantLabel(run: RunRecord, showTokens: boolean, showCost: boolean): string {
  const parts: string[] = [run.runner ?? 'claude']
  if (showTokens && (run.inputTokens !== undefined || run.outputTokens !== undefined)) {
    parts.push(directionalUsageText(run.inputTokens, run.outputTokens))
  }
  const cost = formatCost(run.costUsd)
  if (showCost && cost) parts.push(cost)
  return parts.join(' · ')
}

/**
 * The quick-list wired to live data: an explicit project run list (kept fresh by the global SSE
 * stream, Step 3.2), the router for which row is open, and the shared Active/Archived context so
 * the sidebar and the Tasks table (Step 3.4) always show the same filter.
 */
export function TaskQuickListContainer() {
  const health = useHealth()
  const activeProjectId = useActiveProjectId()
  const runs = useRunsForProject(activeProjectId, health.data?.bootProject ?? null)
  const pinMutation = usePinRun('sidebar')
  const visibility = usageMetricVisibility(health.data)
  const [view, setView] = useListView()
  const scheduledGate = useScheduledTasksGate()
  const [origin] = useTaskOrigin()
  const shown = React.useMemo(
    () => (runs.data ? filterRunsByOrigin(runs.data, origin) : undefined),
    [runs.data, origin],
  )
  const match = useProjectMatch('/tasks/:id/*')
  const exact = useProjectMatch('/tasks/:id')
  const now = useNow(30_000)
  const onTogglePin = React.useCallback(
    (run: RunRecord, pinned: boolean) =>
      pinMutation.mutate(
        { id: run.id, pinned },
        { onError: (error: Error) => toast(error.message, { tone: 'danger' }) },
      ),
    [pinMutation.mutate],
  )
  const archiveMutation = useArchiveRun('sidebar')
  const onToggleArchive = React.useCallback(
    (run: RunRecord, archived: boolean) =>
      archiveMutation.mutate(
        { id: run.id, archived },
        { onError: (error: Error) => toast(error.message, { tone: 'danger' }) },
      ),
    [archiveMutation.mutate],
  )
  const projectId = useReferenceProjectId()
  const repoBase = useProjectRepoBase()
  const referenceRequests = React.useMemo(
    () =>
      projectId === undefined
        ? []
        : (shown ?? []).flatMap((run) =>
            taskReferences(run).map((reference) => ({
              projectId,
              kind: reference.kind,
              number: reference.number,
            })),
          ),
    [shown, projectId],
  )

  if (!shown) return null

  return (
    <ReferenceStatusProvider projectId={projectId} requests={referenceRequests}>
      <RepoBaseContext.Provider value={repoBase}>
      {view === 'active' && scheduledGate && <ScheduledTasks compact />}
      <TaskQuickList
        runs={shown}
        view={view}
        onViewChange={setView}
        currentRunId={match?.params.id ?? exact?.params.id ?? null}
        now={now}
        showTokens={visibility.tokens}
        showCost={visibility.cost}
        onTogglePin={onTogglePin}
        onToggleArchive={onToggleArchive}
      />
      </RepoBaseContext.Provider>
    </ReferenceStatusProvider>
  )
}
