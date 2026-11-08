import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
} from '@dnd-kit/core'
import {
  rectSortingStrategy,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { ChevronDownIcon, FolderPlusIcon, GripVerticalIcon } from 'lucide-react'
import * as React from 'react'
import { useLocation } from 'react-router'

import { useArchiveRun, useHealth, usePinRun, useProjectRepoBase, useProjectRuns } from '@/api/queries'
import type { ProjectListEntry, RunRecord } from '@open-mercato/cezar-api-client'
import { useSidebarNavigate } from '@/components/app-shell'
import { useListView } from '@/components/list-view'
import { activeNavPath, visibleNavItems } from '@/components/nav-items'
import { ReferenceStatusProvider } from '@/components/reference-status'
import { QuickListBuckets, RepoBaseContext } from '@/components/task-quick-list'
import { toast } from '@/components/ui/toaster'
import { ProjectFolderDialog } from '@/components/project-folder-dialog'
import { Link, pathnameProjectId, scopeTo, stripProjectPrefix, useProjectMatch } from '@/lib/project-router'
import { moveProjectId, orderProjects } from '@/lib/project-order'
import {
  moveProjectBetweenFolders,
  readProjectFolders,
  saveProjectFolder,
  writeProjectFolders,
  type ProjectFolder,
} from '@/lib/project-folders'
import {
  isFolderCollapsed,
  isProjectCollapsed,
  readStoredCollapsed,
  writeStoredCollapsed,
} from '@/lib/sidebar-collapse'
import { filterRunsByOrigin } from '@/lib/task-filters'
import { capBuckets, groupRuns, listCounts, type ListView } from '@/lib/task-groups'
import { useTaskOrigin } from '@/lib/task-origin'
import { useProjectOrder } from '@/lib/use-project-order'
import { taskReference, taskReferences } from '@/lib/tasks-table'
import { usageMetricVisibility } from '@/lib/token-metrics'
import { useNow } from '@/lib/use-now'
import { cn } from '@/lib/utils'

/**
 * The multi-project sidebar (multi-project spec, "Sidebar"): one collapsible group per
 * registered project, each carrying its own nav and its own task quick-list.
 *
 * Mounted by `AppShellContainer` only when the registry holds MORE THAN ONE project — the
 * degenerate single-project workspace keeps the flat sidebar it has always had (`AppShell`
 * falls back to it whenever the `projectGroups` slot is absent). That is not a special case
 * bolted on: with one project the group header would only repeat the repo chip, and every nav
 * row would gain a level of indentation to distinguish it from nothing.
 */

/** The spec's "10 most recent tasks", counted ACROSS buckets — a collapsed variant tile is one
 *  row, because it occupies one row of sidebar. */
const RECENT_LIMIT = 10

/**
 * Read + write of the per-project collapse map (`lib/sidebar-collapse.ts`), which lives in
 * localStorage rather than `~/.cezar/ui-state.json`.
 *
 * Seeded once from storage at mount, so the first paint already carries the user's answer — no
 * request to wait for, and no flash of the active-project default. React state is the live copy
 * and every toggle mirrors the new map straight to storage, which is synchronous, so a reload
 * immediately after a click still finds it. There is no debounce, no optimistic-then-reconcile
 * dance and no failure toast left, because there is no server round trip left to fail.
 */
function useSidebarCollapse(activeProjectId: string | null) {
  const [collapsed, setCollapsed] = React.useState(readStoredCollapsed)
  const latest = React.useRef(collapsed)

  const write = React.useCallback((next: ReturnType<typeof readStoredCollapsed>) => {
    latest.current = next
    writeStoredCollapsed(next)
    setCollapsed(next)
  }, [])

  const toggle = React.useCallback(
    (projectId: string) => {
      write({
        ...latest.current,
        [projectId]: !isProjectCollapsed(latest.current, projectId, activeProjectId),
      })
    },
    [activeProjectId, write],
  )

  /**
   * Selecting a project opens its group — a project cannot be the one you are standing in and
   * shut at the same time.
   *
   * DELETES the stored answer rather than writing an explicit `false`, and the difference is
   * load-bearing. Pinning each selected group open would accumulate: click through ten projects
   * and ten groups stay expanded forever, each one fetching its own runs list — exactly the
   * "40-project workspace becomes an unusable scroll, one request per project" cost the
   * no-entry default in `isProjectCollapsed` exists to avoid. Dropping the entry hands the
   * group back to that default ("the project you are looking at is open, the rest are shut"),
   * which opens it now because it is about to be the active one, and lets it fall shut again
   * when the user moves on. A no-op when there was no stored answer to drop.
   */
  const expand = React.useCallback(
    (projectId: string) => {
      if (!(projectId in latest.current)) return
      const next = { ...latest.current }
      delete next[projectId]
      write(next)
    },
    [write],
  )

  return { collapsed, toggle, expand }
}

const NO_NEW_NAV_ITEMS: ReadonlySet<string> = new Set()

export function ProjectGroups({
  projects,
  bootProjectId,
  inboxAvailable = false,
  automationsAvailable = false,
  inboxCount = null,
  skillsUpdateAvailable = false,
  newNavItems = NO_NEW_NAV_ITEMS,
}: {
  projects: ProjectListEntry[]
  /** The project a flat, unprefixed URL resolves to — so the boot project is the one that
   *  auto-expands before the user has navigated into any `/p/<id>` scope. */
  bootProjectId: string
  inboxAvailable?: boolean
  /** `capabilities.automations` (#801) — workspace-wide, unlike the per-project forge gate:
   *  the opt-in is one env var on the one server that serves every group. */
  automationsAvailable?: boolean
  inboxCount?: number | null
  skillsUpdateAvailable?: boolean
  /** Nav items (`to`) whose feature shipped since the user started — the active group's dot. */
  newNavItems?: ReadonlySet<string>
}) {
  const { pathname } = useLocation()
  const scopedProjectId = pathnameProjectId(pathname)
  const collapseAnchorId = scopedProjectId ?? bootProjectId
  const { collapsed, toggle, expand } = useSidebarCollapse(collapseAnchorId)
  const [folders, setFolders] = React.useState(readProjectFolders)
  const selectProject = React.useCallback(
    (projectId: string) => {
      expand(projectId)
      for (const folder of folders) {
        if (folder.projectIds.includes(projectId)) expand(`folder:${folder.id}`)
      }
    },
    [expand, folders],
  )
  const [editingFolder, setEditingFolder] = React.useState<ProjectFolder | null | undefined>(undefined)
  const saveFolder = React.useCallback(
    (folder: ProjectFolder | null, previousId?: string) => {
      const next = saveProjectFolder(folders, folder, previousId)
      setFolders(next)
      writeProjectFolders(next)
      setEditingFolder(undefined)
    },
    [folders],
  )

  const [view] = useListView()
  const activeTo = activeNavPath(stripProjectPrefix(pathname))
  const runMatch = useProjectMatch('/tasks/:id/*')
  const runExact = useProjectMatch('/tasks/:id')
  const currentRunId = runMatch?.params.id ?? runExact?.params.id ?? null
  const now = useNow(30_000)
  const health = useHealth()
  const metricVisibility = usageMetricVisibility(health.data)

  const { order, canReorder, setOrder } = useProjectOrder()
  const ordered = React.useMemo(() => {
    const placed = orderProjects(projects, order)
    const lead = placed.filter((project) => project.unregistered)
    if (lead.length === 0) return placed
    return [...lead, ...placed.filter((project) => !project.unregistered)]
  }, [projects, order])
  const orderedIds = React.useMemo(() => ordered.map((project) => project.id), [ordered])

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )
  const sortable = canReorder && ordered.length > 1

  const handleDragEnd = React.useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event
      if (over === null || over.id === active.id) return
      const activeId = String(active.id)
      const overId = String(over.id)
      const from = orderedIds.indexOf(activeId)
      const to = orderedIds.indexOf(overId)
      if (from === -1 || to === -1) return

      const activeFolder = folders.find((f) => f.projectIds.includes(activeId))
      const overFolder = folders.find((f) => f.projectIds.includes(overId))
      if (activeFolder?.id !== overFolder?.id) {
        const nextFolders = moveProjectBetweenFolders(folders, activeId, overFolder?.id ?? null)
        setFolders(nextFolders)
        writeProjectFolders(nextFolders)
      }

      setOrder(moveProjectId(orderedIds, from, to))
    },
    [folders, orderedIds, setOrder],
  )

  const announcements = React.useMemo<Announcements>(() => {
    const describe = (id: string | number) => {
      const index = orderedIds.indexOf(String(id))
      const project = ordered[index]
      return {
        name: project?.name ?? String(id),
        position: `position ${index + 1} of ${orderedIds.length}`,
      }
    }
    return {
      onDragStart: ({ active }) => {
        const { name, position } = describe(active.id)
        return `Picked up ${name}, ${position}.`
      },
      onDragOver: ({ active, over }) =>
        over
          ? `${describe(active.id).name} moved to ${describe(over.id).position}.`
          : `${describe(active.id).name} is not over a drop position.`,
      onDragEnd: ({ active, over }) =>
        over
          ? `${describe(active.id).name} dropped at ${describe(over.id).position}.`
          : `${describe(active.id).name} dropped. The order is unchanged.`,
      onDragCancel: ({ active }) =>
        `Reordering cancelled. ${describe(active.id).name} returned to ${describe(active.id).position}.`,
    }
  }, [ordered, orderedIds])

  const groups = ordered.map((project) => (
    <ProjectGroup
      key={project.id}
      project={project}
      boot={project.id === bootProjectId}
      active={project.id === scopedProjectId}
      collapsed={isProjectCollapsed(collapsed, project.id, collapseAnchorId)}
      onToggle={toggle}
      onSelect={selectProject}
      view={view}
      activeTo={activeTo}
      currentRunId={currentRunId}
      now={now}
      inboxAvailable={inboxAvailable}
      automationsAvailable={automationsAvailable}
      inboxCount={inboxCount}
      skillsUpdateAvailable={skillsUpdateAvailable}
      newNavItems={newNavItems}
      showTokens={metricVisibility.tokens}
      showCost={metricVisibility.cost}
      sortable={sortable}
      position={orderedIds.indexOf(project.id) + 1}
      total={orderedIds.length}
    />
  ))
  const groupsById = new Map(ordered.map((project, index) => [project.id, groups[index]]))

  const folderSections = React.useMemo(
    () =>
      [
        ...folders.map((folder) => ({
          folder,
          projects: ordered.filter((project) => folder.projectIds.includes(project.id)),
        })),
        {
          folder: null,
          projects: ordered.filter(
            (project) => !folders.some((folder) => folder.projectIds.includes(project.id)),
          ),
        },
      ].filter(({ folder, projects }) =>
        folder !== null ? true : projects.length > 0 || folders.length === 0,
      ),
    [folders, ordered],
  )

  const renderedIds = React.useMemo(() => {
    return folderSections.flatMap(({ folder, projects: sectionProjects }) => {
      const memberIds = sectionProjects.map((project) => project.id)
      if (!folder) return memberIds
      const folderShut = isFolderCollapsed(collapsed, folder.id, memberIds, scopedProjectId)
      return folderShut ? [] : memberIds
    })
  }, [folderSections, collapsed, scopedProjectId])

  return (
    <div data-slot="project-group-list">
      <div className="mb-1 flex justify-end">
        <button
          type="button"
          data-slot="project-folder-create"
          onClick={() => setEditingFolder(null)}
          className="flex h-7 items-center gap-1 rounded px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <FolderPlusIcon className="size-3.5" aria-hidden="true" /> New folder
        </button>
      </div>
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        accessibility={{ announcements }}
        onDragEnd={handleDragEnd}
      >
        {}
        <SortableContext items={renderedIds} strategy={rectSortingStrategy}>
          {folderSections.map(({ folder, projects: sectionProjects }) => {
            const memberIds = sectionProjects.map((project) => project.id)
            const folderShut =
              folder &&
              isFolderCollapsed(collapsed, folder.id, memberIds, scopedProjectId)
            return (
              <React.Fragment key={folder?.id ?? 'ungrouped'}>
                {folder ? (
                  <div data-slot="project-folder" data-folder={folder.id} className="mb-1">
                    <div className="flex items-center">
                      <button
                        type="button"
                        aria-expanded={!folderShut}
                        onClick={() => toggle(`folder:${folder.id}`)}
                        className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded px-2 text-xs font-semibold text-muted-foreground hover:bg-muted"
                      >
                        <ChevronDownIcon
                          className={cn('size-3 transition-transform', folderShut && '-rotate-90')}
                          aria-hidden="true"
                        />
                        <span className="truncate">{folder.name}</span>
                        <span
                          className="ml-auto"
                          aria-label={`${sectionProjects.length} project${sectionProjects.length === 1 ? '' : 's'}`}
                        >
                          {sectionProjects.length}
                        </span>
                      </button>
                      <button
                        type="button"
                        aria-label={`Edit ${folder.name}`}
                        onClick={() => setEditingFolder(folder)}
                        className="size-8 rounded text-xs text-muted-foreground hover:bg-muted"
                      >
                        …
                      </button>
                    </div>
                    {folderShut ? null : (
                      <div className="ml-2 border-l border-border pl-1">
                        {sectionProjects.length === 0 ? (
                          <div className="px-2 py-1 text-xs text-muted-foreground">
                            No projects
                          </div>
                        ) : (
                          sectionProjects.map((project) => groupsById.get(project.id))
                        )}
                      </div>
                    )}
                  </div>
                ) : (
                  sectionProjects.map((project) => groupsById.get(project.id))
                )}
              </React.Fragment>
            )
          })}
        </SortableContext>
      </DndContext>
      {editingFolder !== undefined && (
        <ProjectFolderDialog
          projects={projects}
          folder={editingFolder}
          onClose={() => setEditingFolder(undefined)}
          onSave={saveFolder}
        />
      )}
    </div>
  )
}

/**
 * The reorder handle (#952). `handleProps` carries dnd-kit's `attributes` (role, tabIndex, aria
 * description) and `listeners` onto a real `<button>`, which is what makes Space-lift /
 * arrows-move / Space-drop work without a pointer.
 *
 * It occupies its column at every breakpoint rather than appearing on hover: a handle that
 * reserves no space reflows the whole drawer under the pointer the moment it appears, and on
 * touch — where the drawer also lives — there is no hover to appear on.
 *
 * The ink is hover-led ONLY where hovering exists. On a hover-capable pointer the grip is
 * invisible until the row is hovered or something in it has focus, so six project groups do not
 * read as six grab handles. On a coarse pointer it is simply always visible: there is no hover,
 * a tap does not fire `:focus-visible`, and the one remaining reveal would have been focusing the
 * group header — whose job is toggling the disclosure. That left the mobile drawer with a drag
 * affordance nobody could see, which is no affordance at all.
 */
function ProjectGrip({
  name,
  position,
  total,
  disabled,
  handleProps,
}: {
  name: string
  position: number
  total: number
  disabled: boolean
  handleProps: Record<string, unknown>
}) {
  return (
    <button
      type="button"
      data-slot="project-group-grip"
      disabled={disabled}
      aria-label={`Reorder ${name}, position ${position} of ${total}`}
      className={cn(
        'flex h-11 w-6 shrink-0 cursor-grab items-center justify-center rounded text-muted-foreground opacity-0 outline-none transition-opacity md:h-[34px] md:w-4',
        'touch-none focus-visible:opacity-100 focus-visible:ring-[3px] focus-visible:ring-ring/50',
        'group-hover/row:opacity-100 group-focus-within/row:opacity-100',
        '[@media(hover:none)]:opacity-100',
        disabled &&
          'cursor-default group-hover/row:opacity-0 group-focus-within/row:opacity-0 [@media(hover:none)]:opacity-0',
      )}
      {...handleProps}
    >
      <GripVerticalIcon aria-hidden="true" className="size-3.5" />
    </button>
  )
}

function ProjectGroup({
  project,
  boot,
  active,
  collapsed,
  onToggle,
  onSelect,
  view,
  activeTo,
  currentRunId,
  now,
  inboxAvailable,
  automationsAvailable,
  inboxCount,
  skillsUpdateAvailable,
  newNavItems,
  showTokens,
  showCost,
  sortable,
  position,
  total,
}: {
  project: ProjectListEntry
  /** The boot project's runs cache lives under the `'default'` scope key (it mounts
   *  unscoped) — see `useProjectRuns`' `boot` parameter. */
  boot: boolean
  active: boolean
  collapsed: boolean
  onToggle: (projectId: string) => void
  /** Selecting this project (its name is a link into its own scope) — pins the group open, so
   *  the project you just moved into is never selected-but-shut. */
  onSelect: (projectId: string) => void
  view: ListView
  /** The `to` of the nav item that owns the current URL — applied to the ACTIVE group only. */
  activeTo: string | null
  currentRunId: string | null
  now: number
  inboxAvailable: boolean
  automationsAvailable: boolean
  inboxCount: number | null
  skillsUpdateAvailable: boolean
  newNavItems: ReadonlySet<string>
  showTokens: boolean
  showCost: boolean
  /** The registry holds more than one project AND the ui-state cache is populated, so a drag has
   *  somewhere to go and something safe to write. */
  sortable: boolean
  /** 1-based, for the grip's label — a screen-reader user needs to know where the row starts. */
  position: number
  total: number
}) {
  const missing = project.status === 'missing'
  const canDrag = sortable && !missing && !project.unregistered
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: project.id, disabled: !canDrag })
  const dragStyle = { transform: CSS.Translate.toString(transform), transition }
  const grip = (
    <ProjectGrip
      name={project.name}
      position={position}
      total={total}
      disabled={!canDrag}
      handleProps={{ ...attributes, ...listeners }}
    />
  )
  const runs = useProjectRuns(project.id, !collapsed && !missing, boot)
  const ownRepoBase = useProjectRepoBase()
  const repoBase = project.repoUrl ?? (active ? ownRepoBase : undefined)
  const onNavigate = useSidebarNavigate()
  const pinMutation = usePinRun('sidebar', project.id, boot ? 'default' : project.id)
  const onTogglePin = React.useCallback(
    (run: RunRecord, pinned: boolean) =>
      pinMutation.mutate(
        { id: run.id, pinned },
        { onError: (error: Error) => toast(error.message, { tone: 'danger' }) },
      ),
    [pinMutation.mutate],
  )
  const archiveMutation = useArchiveRun('sidebar', project.id, boot ? 'default' : project.id)
  const onToggleArchive = React.useCallback(
    (run: RunRecord, archived: boolean) =>
      archiveMutation.mutate(
        { id: run.id, archived },
        { onError: (error: Error) => toast(error.message, { tone: 'danger' }) },
      ),
    [archiveMutation.mutate],
  )

  const [origin] = useTaskOrigin()
  const waiting = runs.data ? listCounts(runs.data).waiting : 0
  const buckets = runs.data
    ? capBuckets(groupRuns(filterRunsByOrigin(runs.data, origin), view), RECENT_LIMIT)
    : []
  const referenceRequests = buckets.flatMap((bucket) =>
    bucket.rows.flatMap((row) => {
      return taskReferences(row.kind === 'run' ? row.run : row.members[0]!).map((reference) => ({
        projectId: project.id,
        kind: reference.kind,
        number: reference.number,
      }))
    }),
  )

  if (missing) {
    return (
      <div
        ref={setNodeRef}
        style={dragStyle}
        data-slot="project-group"
        data-project={project.id}
        data-status="missing"
        className={cn('mb-1', isDragging && 'relative z-10 opacity-40')}
      >
        <div className="flex items-center">
          {}
          <span aria-hidden="true" className="w-6 shrink-0 md:w-4" />
          <div
            data-slot="project-group-header"
            title={`${project.root} is gone — remove it in Global settings → Projects`}
            className="flex h-11 min-w-0 flex-1 items-center gap-[7px] rounded-lg px-2 text-ui font-semibold opacity-55 md:h-[34px]"
          >
            <span className="w-3 shrink-0" aria-hidden="true" />
            <span className="truncate">{project.name}</span>
            <span
              data-slot="project-missing"
              className="ml-auto shrink-0 rounded-full bg-danger/15 px-[7px] py-px text-micro font-medium text-danger"
            >
              folder not found
            </span>
          </div>
        </div>
      </div>
    )
  }

  const bodyId = `project-group-${project.id}`

  return (
    <div
      ref={setNodeRef}
      style={dragStyle}
      data-slot="project-group"
      data-project={project.id}
      data-status={project.status}
      data-collapsed={collapsed ? '' : undefined}
      data-dragging={isDragging ? '' : undefined}
      data-active={active ? '' : undefined}
      className={cn('mb-1', isDragging && 'relative z-10 opacity-40')}
    >
      {}
      <div className="group/row flex items-center">
        {grip}
        {}
        <div
          data-slot="project-group-row"
          className={cn(
            'flex min-w-0 flex-1 items-center rounded-lg transition-colors hover:bg-muted',
            active && 'bg-muted',
          )}
        >
          <button
            type="button"
            onClick={() => onToggle(project.id)}
            aria-expanded={!collapsed}
            aria-controls={bodyId}
            aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${project.name}`}
            data-slot="project-group-disclosure"
            className={cn(
              'flex h-11 w-[27px] shrink-0 items-center justify-center rounded-lg md:h-[34px]',
            )}
          >
            <ChevronDownIcon
              className={cn(
                'size-3 shrink-0 text-muted-foreground transition-transform',
                collapsed && '-rotate-90',
              )}
              aria-hidden="true"
            />
          </button>
          <Link
            to={scopeTo(project.id, '/')}
            onClick={() => {
              onSelect(project.id)
              onNavigate?.()
            }}
            aria-current={active ? 'true' : undefined}
            data-slot="project-group-header"
            className={cn(
              'flex h-11 min-w-0 flex-1 items-center gap-[7px] rounded-lg pr-2 text-left text-ui font-semibold md:h-[34px]',
              active && 'text-foreground',
            )}
          >
            <span className="truncate">{project.name}</span>
            {project.unregistered ? (
              <span
                data-slot="project-unregistered"
                title="cezar is serving this folder — it is not in your saved projects. Add it from this project's Settings."
                className="shrink-0 rounded-full bg-muted px-[7px] py-px text-micro font-medium text-soft-foreground"
              >
                not saved
              </span>
            ) : null}
            {waiting ? (
              <span
                data-slot="project-attention"
                title={`${waiting} task${waiting === 1 ? '' : 's'} need${waiting === 1 ? 's' : ''} you`}
                className="shrink-0 rounded-full bg-violet px-1.5 py-px text-micro font-semibold text-violet-foreground"
              >
                {waiting}
              </span>
            ) : null}
            {project.branch ? (
              <span
                data-slot="project-branch"
                className="ml-auto max-w-[92px] truncate font-mono text-micro font-medium text-soft-foreground"
              >
                {project.branch}
              </span>
            ) : null}
          </Link>
        </div>
      </div>

      {collapsed ? null : (
        <div
          id={bodyId}
          data-slot="project-group-body"
          className="mt-1 ml-[14px] border-l border-border pl-2"
        >
          <nav aria-label={`${project.name} navigation`}>
            {}
            {visibleNavItems({
              forge: project.forge === 'github',
              inbox: inboxAvailable,
              automations: automationsAvailable,
              tracker: project.tracker,
            }).map((item) => {
              const isActive = active && item.to === activeTo
              const Icon = item.icon
              return (
                <Link
                  key={item.to}
                  to={scopeTo(project.id, item.to)}
                  onClick={onNavigate}
                  aria-current={isActive ? 'page' : undefined}
                  className={cn(
                    'flex h-11 w-full items-center gap-2.5 rounded-md px-2.5 text-ui font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground md:h-[30px]',
                    isActive && 'bg-muted font-semibold text-foreground',
                  )}
                >
                  <Icon className="size-3.5 shrink-0" aria-hidden="true" />
                  {item.label}
                  {}
                  {item.badge === 'inbox-count' && active && inboxCount ? (
                    <span
                      data-slot="nav-badge"
                      className="ml-auto rounded-full bg-violet px-1.5 py-px text-micro font-semibold text-violet-foreground"
                    >
                      {inboxCount}
                    </span>
                  ) : null}
                  {item.badge === 'skills-update' && active && skillsUpdateAvailable ? (
                    <span data-slot="nav-update-marker" className="ml-auto flex items-center">
                      <span className="size-1.5 rounded-full bg-violet" aria-hidden="true" />
                      <span className="sr-only">Skills update available</span>
                    </span>
                  ) : null}
                  {active && newNavItems.has(item.to) ? (
                    <span data-slot="nav-new-marker" className="ml-auto flex items-center">
                      <span className="size-1.5 rounded-full bg-violet" aria-hidden="true" />
                      <span className="sr-only">New</span>
                    </span>
                  ) : null}
                </Link>
              )
            })}
          </nav>

          {}
          <ReferenceStatusProvider projectId={project.id} requests={referenceRequests}>
            <RepoBaseContext.Provider value={repoBase}>
            <QuickListBuckets
              buckets={buckets}
              currentRunId={active ? currentRunId : null}
              now={now}
              scope={project.id}
              showTokens={showTokens}
              showCost={showCost}
              onTogglePin={
                view === 'archived'
                  ? undefined
                  : onTogglePin
              }
              onToggleArchive={onToggleArchive}
            />
            </RepoBaseContext.Provider>
          </ReferenceStatusProvider>

          {}
          <Link
            to={scopeTo(project.id, '/')}
            onClick={onNavigate}
            data-slot="project-group-more"
            className="flex h-9 items-center rounded-md px-3 text-label text-muted-foreground transition-colors hover:text-foreground md:h-7"
          >
            More…
          </Link>
        </div>
      )}
    </div>
  )
}
