import { ProjectWebhookNotifications } from './hooks/use-webhook-toasts'
import { lazy, memo, Suspense, useState, type ComponentType, type ReactNode } from 'react'
import {
  matchPath,
  Navigate,
  Outlet,
  Route,
  Routes,
  useLocation,
  useParams,
} from 'react-router'

import { useHealth, useProjects, useProviderStatus, useWorkspaceUiState } from './api/queries'
import { ProjectScopeProvider } from './api/project-scope-context'
import { lazyRoute } from './lib/telemetry'
import { bareRootLanding, locationToRestore, readStoredLastLocation } from './lib/last-location'
import { isCezarShell, isFirstLocation, isPhone, phoneLanding, rememberFirstLocation } from './lib/phone-app'
import { noteManagerEntry } from './lib/manager-telemetry'
import { Navigate as ScopedNavigate, pathnameProjectId, stripProjectPrefix } from './lib/project-router'
import { AgentStep } from './components/first-run'
import { hasSignedInAgent } from './lib/onboarding'
import { ScreenLoading } from './components/loading-state'
import { AutomationsLoading } from './routes/automations/automations-loading'
import { CompareLoading } from './routes/compare-loading'
import { GithubLoading } from './routes/github/github-loading'
import { AssetsRoute } from './routes/assets/assets-route'
import { InboxRoute } from './routes/inbox'
import { ManagerChatLoading, ManagerIndexLoading } from './routes/manager/manager-loading'
import { NewTaskRoute } from './routes/new-task'
import { NotFoundRoute } from './routes/not-found'
import { RepoGitLoading } from './routes/repo-git/repo-git-loading'
import { SkillsLoading } from './routes/skills-loading'
import { UnknownProjectRoute } from './routes/unknown-project'
import { WorkflowsLoading } from './routes/workflows/workflows-loading'
import { GitTabLoading } from './routes/task-git/git-tab-loading'
import { ThreadLoading } from './routes/task-thread/thread-loading'
import { visibleSettingsSections, type SettingsSectionId } from './routes/settings/registry'
import {
  SettingsIndexRoute,
  SettingsSectionRoute,
  settingsSectionPath,
} from './routes/settings/settings-shell'
import { TasksOverviewRoute } from './routes/tasks-overview'
import { NowRoute } from './routes/now/now'
import { GlobalTasksRoute } from './routes/global-tasks'

const DashboardRoute = lazyRoute('dashboard', () =>
  import('./routes/dashboard').then((m) => ({ default: m.DashboardRoute })),
)

/** Lazy for the same reason: the compare view renders Progress excerpts through Streamdown and
 *  full diffs through the Shiki singleton — thread-chunk weight the home screen must not pay. */
const CompareVariantsRoute = lazyRoute('compare', () =>
  import('./routes/compare-variants').then((m) => ({ default: m.CompareVariantsRoute })),
)

const TaskCommitsRoute = lazyRoute('task-commits', () =>
  import('./routes/task-git/task-commits').then((m) => ({ default: m.TaskCommitsRoute })),
)
const TaskNotesRoute = lazy(() =>
  import('./routes/task-thread/task-notes').then((m) => ({ default: m.TaskNotesRoute })),
)
/** The task workspace (spec `.ai/specs/2026-10-07-task-workspace.md`): `/tasks/:id` and its
 *  view deep links all render it, with `view` naming the card a link opens. */
const TaskWorkspaceRoute = lazyRoute('task-workspace', () =>
  import('./routes/task-workspace/task-workspace').then((m) => ({ default: m.TaskWorkspaceRoute })),
)

/** Lazy because the repo view renders through the `<Diff>` facade and the Shiki singleton —
 *  the same heavy chunk the task git tabs ride; the home screen must not pay for it. */
const RepoGitRoute = lazyRoute('repo-git', () =>
  import('./routes/repo-git/repo-git').then((m) => ({ default: m.RepoGitRoute })),
)

/** Lazy because the GitHub detail pane renders issue/PR bodies through the same markdown
 *  stack the thread carries — thread-chunk weight the home screen must not pay. */
const GithubRoute = lazyRoute('github', () =>
  import('./routes/github/github').then((m) => ({ default: m.GithubRoute })),
)
const TrackerRoute = lazyRoute('tracker', () =>
  import('./routes/tracker/tracker').then((m) => ({ default: m.TrackerRoute })),
)


/** The workflow node editor (spec 2026-09-30-workflow-node-editor) — the Workflows surface. Lazy
 *  so React Flow stays out of the main bundle. */
const WorkflowGraphRoute = lazyRoute('workflow-graph', () =>
  import('./routes/workflow-graph/workflow-graph').then((m) => ({ default: m.WorkflowGraphRoute })),
)

/** Lazy: xterm is the heaviest chunk a page can pull in (#1526). */
const ProjectTerminalRoute = lazyRoute('terminal', () =>
  import('./routes/project-terminal/project-terminal').then((m) => ({ default: m.ProjectTerminalRoute })),
)
/** Lazy because the skill detail renders the skill body through the same markdown stack the
 *  thread carries — thread-chunk weight the home screen must not pay (it used to ride the main
 *  bundle as a static Settings section). */
const SkillsRoute = lazyRoute('skills', () => import('./routes/skills').then((m) => ({ default: m.SkillsRoute })))

/**
 * A lazy route that renders straight from its module once `preload` has fetched it. `lazy` alone
 * suspends on first render even with the chunk in memory, and React then holds the fallback for
 * its 300ms reveal throttle: the whole cost of the first switch to Manager.
 */
function preloadableRoute(name: string, load: () => Promise<ComponentType>) {
  let loaded: ComponentType | undefined
  const remember = () => load().then((component) => (loaded = component))
  const Lazy = lazyRoute(name, () => remember().then((component) => ({ default: component })))
  function PreloadableRoute() {
    const [Component] = useState<ComponentType>(() => loaded ?? Lazy)
    return <Component />
  }
  return { Route: PreloadableRoute, preload: remember }
}

/** Lazy for the transcript's markdown stack; the sidebar list rides the main bundle on its own. */
const managerIndex = preloadableRoute('manager', () =>
  import('./routes/manager/manager-index').then((m) => m.ManagerIndexRoute),
)
const managerNew = preloadableRoute('manager', () =>
  import('./routes/manager/manager-new').then((m) => m.ManagerNewRoute),
)
const managerChat = preloadableRoute('manager', () =>
  import('./routes/manager/manager-chat').then((m) => m.ManagerChatRoute),
)
const ManagerApprovalsRoute = lazyRoute('manager', () =>
  import('./routes/manager/manager-approvals').then((m) => ({ default: m.ManagerApprovalsRoute })),
)
/** Workspace-level, with or without managers (spec 2026-11-17-questions-inbox). */
const QuestionsRoute = lazyRoute('questions', () =>
  import('./routes/questions/questions-route').then((m) => ({ default: m.QuestionsRoute })),
)
const ManagerIndexRoute = managerIndex.Route
const ManagerNewRoute = managerNew.Route
const ManagerChatRoute = managerChat.Route

/** Warms the Manager chunks so the first switch from Tasks renders without a fallback. */
export function preloadManagerRoutes(): void {
  for (const route of [managerIndex, managerNew, managerChat]) void route.preload().catch(() => {})
}

/** Lazy because the surface carries the editor (templates, schedule/GitHub fields, a next-five-
 *  runs preview), the week/day calendars, and the log — ~3k lines nothing outside this route
 *  imports, and now that automations are on by default, every visitor would otherwise pay for
 *  it before ever opening `/automations`. */
const AutomationsRoute = lazyRoute('automations', () =>
  import('./routes/automations/automations-route').then((m) => ({ default: m.AutomationsRoute })),
)

/** `/settings/skills` moved to the top-level `/skills` (out of the Settings shell). Redirect —
 *  preserving the `?skill=` selection and any hash — so pasted links and saved bookmarklets
 *  still land. The scoped Navigate keeps the redirect inside the active project. */
function SettingsSkillsRedirect() {
  const location = useLocation()
  const legacySkill = new URLSearchParams(location.search).get('skill')
  if (legacySkill === '__bm') {
    return <ScopedNavigate to={{ pathname: '/settings/bookmarklets', hash: location.hash }} replace />
  }
  return (
    <ScopedNavigate
      to={{ pathname: '/skills', search: location.search, hash: location.hash }}
      replace
    />
  )
}

/** A settings section that MOVED from the project area to the global one. Its own hop, not an
 *  inline `<Navigate>`, because `settingsSectionPath` returns a bare pathname: only a component
 *  can read `useLocation` and carry the query and hash across. Legacy flat URLs reach here on a
 *  SECOND hop (`LegacyPathRedirect` first), and dropping either half there would silently undo
 *  what that hop just preserved. Plain Navigate — the target is outside every project. */
function MovedSettingsSectionRedirect({ sectionId }: { sectionId: SettingsSectionId }) {
  const location = useLocation()
  return (
    <Navigate
      to={{
        pathname: settingsSectionPath('global', sectionId),
        search: location.search,
        hash: location.hash,
      }}
      replace
    />
  )
}

/** What renders while a redirect target is still being resolved (the boot id from `/api/health`,
 *  the registry from `/api/projects`). Deliberately quiet: the answer arrives in one local round
 *  trip, and any real screen here would flash the WRONG screen (spec, "URL scheme"). */
function ScopeResolving() {
  return (
    <div data-route="scope-resolving" className="flex min-h-full flex-col">
      <ScreenLoading label="Opening project…" />
    </div>
  )
}

/**
 * The `/p/:projectId` layout gate (multi-project spec, step 3.2) — the ONE place the URL's
 * project id becomes the app's project scope:
 *
 *  - `/p/default/…` is the reserved alias for the boot project (never an allocated slug):
 *    normalized to the real slug with a `replace` navigation, so the address bar always names
 *    the project. Params, query and hash survive byte-for-byte.
 *  - an id the registry doesn't know renders the "not registered here" screen — the cockpit
 *    twin of the API's 404;
 *  - a known id mounts `ProjectScopeProvider`, which scopes the API client and the query
 *    cache for the whole routed subtree (`<Outlet />`).
 *
 * When `/api/projects` itself errors (server unreachable), the gate mounts the scope anyway:
 * known-ness cannot be verified, and the routed views' own error states are the honest surface
 * for an unreachable server — a permanent "Loading…" here would not be.
 */
function ProjectScopeRoute() {
  const { projectId = '' } = useParams()
  const location = useLocation()
  const projects = useProjects()
  const health = useHealth()

  if (projectId === 'default') {
    const boot =
      projects.data?.bootProject ?? (projects.isError ? health.data?.bootProject : undefined)
    if (boot !== undefined) {
      const rest = location.pathname.replace(/^\/p\/default(?=\/|$)/, '')
      return (
        <Navigate
          to={`/p/${encodeURIComponent(boot)}${rest || '/'}${location.search}${location.hash}`}
          replace
        />
      )
    }
    if (!projects.isError) return <ScopeResolving />
  }

  if (projects.data) {
    const known =
      projects.data.bootProject === projectId ||
      projects.data.projects.some((project) => project.id === projectId)
    if (!known) return <UnknownProjectRoute projectId={projectId} registry={projects.data} />
  } else if (!projects.isError) {
    return <ScopeResolving />
  }

  const scopeId = projects.data?.bootProject === projectId ? null : projectId

  return (
    <ProjectScopeProvider projectId={scopeId}>
      {}
      <ProjectWebhookNotifications key={`webhooks:${projectId}`} projectId={projectId} />
      <Outlet key={projectId} />
    </ProjectScopeProvider>
  )
}

/**
 * The composer, remounted per project (multi-project spec, step 3.4).
 *
 * A `/p/:projectId` param change alone re-renders the SAME `NewTaskRoute` instance — React
 * Router matches the same route element either way. That is fine for the queries (their keys
 * carry the scope) but wrong for the composer's mount-time state: the draft is read once from
 * the departing project's storage key, and the write-back effect would then persist it under
 * the arriving project's key — exactly the draft leak the per-project keys exist to prevent.
 * Keying on the project makes the swap a real unmount/mount, so the draft, the pickers and the
 * deep-link capture all start from the project the URL now names.
 */
function NewTaskProjectRoute() {
  const { projectId = '' } = useParams()
  return <NewTaskRoute key={projectId} />
}

/**
 * Legacy flat URLs — every pre-multi-project path, `/tasks/:id` bookmarks and the `/new?...`
 * bookmarklet grammar included — redirect to the boot project's scoped twin, preserving path,
 * query and hash byte-for-byte (BACKWARD_COMPATIBILITY.md protects the bookmarklet contract).
 * The exact bare root is the sole exception: once health and the registry settle, it may restore
 * the last valid project-scoped page THIS browser was on (localStorage, so a second client never
 * decides where this one lands). Any query/hash makes `/` explicit, so pasted links always win.
 * `replace` keeps Back from bouncing off either startup redirect.
 */
function LegacyPathRedirect() {
  const location = useLocation()
  const health = useHealth()
  const projects = useProjects()
  const resolvedBoot = health.data?.bootProject ?? projects.data?.bootProject
  const bootSourcesSettled =
    (health.data !== undefined || health.isError) &&
    (projects.data !== undefined || projects.isError)
  if (resolvedBoot === undefined && !bootSourcesSettled) return <ScopeResolving />
  const boot = resolvedBoot ?? 'default'

  const isBareRoot =
    location.pathname === '/' && location.search === '' && location.hash === ''
  if (isBareRoot) {
    if (projects.data === undefined && !projects.isError) return <ScopeResolving />

    const restored = locationToRestore(
      readStoredLastLocation(),
      projects.data,
      resolvedBoot,
    )
    if (restored !== null) return <Navigate to={restored} replace />

    const landing = bareRootLanding(projects.data, boot)
    if (landing !== boot) return <Navigate to={`/p/${encodeURIComponent(landing)}/`} replace />
  }

  const path = location.pathname === '/p' || location.pathname === '/p/' ? '/' : location.pathname
  return (
    <Navigate
      to={`/p/${encodeURIComponent(boot)}${path}${location.search}${location.hash}`}
      replace
    />
  )
}

/** A fresh load of the bare `/` on a phone (spec 2026-10-31-managers, Phones).
 *  Its own component so nobody else pays for its queries; anything but a yes is the restore. */
function PhoneFreshLoad() {
  const health = useHealth()
  const providers = useProviderStatus()
  const landing = phoneLanding({
    health: health.data,
    healthFailed: health.isError,
    providers: providers.data,
    providersFailed: providers.isError,
  })
  if (landing === 'wait') return <ScopeResolving />
  if (landing === 'manager') noteManagerEntry('phone_default')
  return landing === 'manager' ? <Navigate to="/manager" replace /> : <LegacyPathRedirect />
}

/** Both native shells launch /manager directly, including on existing installs. */
function MobileManagerEntry() {
  return isPhone() || isCezarShell() ? <ManagerAgentSetup /> : <ManagerIndexRoute />
}

function ManagerAgentSetup() {
  const providers = useProviderStatus()
  const uiState = useWorkspaceUiState()
  const signedIn = hasSignedInAgent(providers.data)
  if (uiState.data?.onboarding?.agentCheckSkipped === true) return <ManagerIndexRoute />
  if (signedIn === undefined && !providers.isError) return <ManagerIndexLoading />
  if (signedIn === false) {
    if (uiState.data === undefined && !uiState.isError) return <ManagerIndexLoading />
    if (!uiState.data?.onboarding?.agentCheckSkipped) return <AgentStep />
  }
  return <ManagerIndexRoute />
}

/** Everything `/` and flat. Only the first location may count: the Tasks link and every Back to
 *  tasks link point at `/`, and would bounce straight back to Manager otherwise. */
function FlatPathRoute() {
  const location = useLocation()
  const freshBareRoot =
    location.pathname === '/' && location.search === '' && location.hash === '' && isFirstLocation(location.key)
  return freshBareRoot && (isPhone() || isCezarShell()) ? <PhoneFreshLoad /> : <LegacyPathRedirect />
}

/** Outside `Routes` so it runs on a deep-link boot too, which never reaches `FlatPathRoute`. */
function FirstLocationFlag(): null {
  rememberFirstLocation(useLocation().key)
  return null
}

export interface PageTitleContext {
  pageLabel: string | null
  taskId: string | null
}

const PAGE_TITLE_ROUTES = [
  { pattern: '/', pageLabel: 'Now' },
  { pattern: '/tasks', pageLabel: 'Tasks' },
  { pattern: '/dashboard', pageLabel: 'Dashboard' },
  { pattern: '/manager/new', pageLabel: 'New manager' },
  { pattern: '/manager/approvals', pageLabel: 'Approvals' },
  { pattern: '/manager/questions', pageLabel: 'Questions' },
  { pattern: '/questions', pageLabel: 'Questions' },
  { pattern: '/manager/*', pageLabel: 'Manager' },
  { pattern: '/new', pageLabel: 'New task' },
  { pattern: '/compare/:groupId', pageLabel: 'Compare' },
  { pattern: '/git/*', pageLabel: 'Git' },
  { pattern: '/github/*', pageLabel: 'GitHub' },
  { pattern: '/tracker/*', pageLabel: 'Tracker' },
  { pattern: '/assets', pageLabel: 'Assets' },
  { pattern: '/terminal', pageLabel: 'Terminal' },
  { pattern: '/automations/*', pageLabel: 'Automations' },
  { pattern: '/skills', pageLabel: 'Skills' },
  { pattern: '/inbox', pageLabel: 'Inbox' },
  { pattern: '/workflows/*', pageLabel: 'Workflows' },
  { pattern: '/settings/*', pageLabel: 'Settings' },
] as const

/** Browser-title context from the project-relative route map; raw ids are lookup keys only. */
export function pageTitleContext(pathname: string): PageTitleContext {
  const projectPath = stripProjectPrefix(pathname)
  const task = matchPath({ path: '/tasks/:id/*', end: true }, projectPath)
  if (task) return { pageLabel: null, taskId: task.params.id ?? null }
  if (projectPath === '/tasks' && pathnameProjectId(pathname) === null) return { pageLabel: 'All tasks', taskId: null }

  const route = PAGE_TITLE_ROUTES.find(({ pattern }) =>
    matchPath({ path: pattern, end: true }, projectPath),
  )
  return { pageLabel: route?.pageLabel ?? null, taskId: null }
}

/** One Questions page, two URLs: `/manager/questions` with managers on, `/questions` without (§ F). */
function QuestionsGate({ managersRoute }: { managersRoute: boolean }) {
  const health = useHealth()
  if (health.data) {
    const managers = health.data.capabilities.managers === true
    if (managers !== managersRoute) return <Navigate to={managers ? '/manager/questions' : '/questions'} replace />
  }
  return <Suspense fallback={<ScreenLoading label="Loading questions…" />}><QuestionsRoute /></Suspense>
}

/** `CEZ_MANAGERS=0`: a pasted `/manager` link lands on the cockpit instead of a page of 409s. The
 *  fallback is the route's own skeleton, so a cold chat never flashes the list's first. */
function ManagersGate({ children, fallback }: { children: ReactNode; fallback: ReactNode }) {
  const health = useHealth()
  if (health.data && health.data.capabilities.managers !== true) return <Navigate to="/" replace />
  return <Suspense fallback={fallback}>{children}</Suspense>
}

/** The route map from the spec's "Routing — every surface is a URL" section.
 *
 *  Real URLs, not hash routes: the Hono server serves the built index.html for
 *  every non-/api GET (src/server/static-ui.ts `resolveGetRequest`), so each of
 *  these cold-loads and survives a refresh — `/p/…` paths included.
 *
 *  Every path lives under `/p/:projectId/` (multi-project spec, step 3.2) via the one
 *  `ProjectScopeRoute` layout above; the flat spellings below are relative to that prefix and
 *  stay stable — they are what teammates paste, and the legacy flat URLs redirect onto them.
 */
export const AppRoutes = memo(function AppRoutes() {
  const capabilities = useHealth().data?.capabilities
  return (
    <>
    <FirstLocationFlag />
    <Routes>
      <Route path="/p/:projectId" element={<ProjectScopeRoute />}>
        {}
        <Route index element={<NowRoute />} />
        <Route path="tasks" element={<TasksOverviewRoute />} />
        <Route path="new" element={<NewTaskProjectRoute />} />

        <Route
          path="tasks/:id"
          element={
            <Suspense fallback={<ThreadLoading />}>
              <TaskWorkspaceRoute />
            </Suspense>
          }
        />
        <Route
          path="tasks/:id/chat"
          element={
            <Suspense fallback={<ThreadLoading />}>
              <TaskWorkspaceRoute view="session" />
            </Suspense>
          }
        />
        <Route
          path="tasks/:id/changes"
          element={
            <Suspense fallback={<GitTabLoading tab="changes" />}>
              <TaskWorkspaceRoute view="changes" />
            </Suspense>
          }
        />
        <Route
          path="tasks/:id/files"
          element={
            <Suspense fallback={<GitTabLoading tab="files" />}>
              <TaskWorkspaceRoute view="files" />
            </Suspense>
          }
        />
        <Route
          path="tasks/:id/graph"
          element={
            <Suspense fallback={<GitTabLoading tab="changes" />}>
              <TaskWorkspaceRoute view="graph" />
            </Suspense>
          }
        />
        <Route
          path="tasks/:id/commits"
          element={
            <Suspense fallback={<GitTabLoading tab="changes" />}>
              <TaskWorkspaceRoute view="commits" />
            </Suspense>
          }
        />
        <Route
          path="tasks/:id/notes"
          element={
            <Suspense fallback={<GitTabLoading tab="notes" />}>
              <TaskNotesRoute />
            </Suspense>
          }
        />
        <Route
          path="tasks/:id/preview"
          element={
            <Suspense fallback={<GitTabLoading tab="preview" />}>
              <TaskWorkspaceRoute view="browser" />
            </Suspense>
          }
        />
        {}
        <Route
          path="tasks/:id/assets"
          element={
            <Suspense fallback={<GitTabLoading tab="preview" />}>
              <TaskWorkspaceRoute view="assets" />
            </Suspense>
          }
        />
        <Route
          path="tasks/:id/assets/:name"
          element={
            <Suspense fallback={<GitTabLoading tab="preview" />}>
              <TaskWorkspaceRoute view="assets" />
            </Suspense>
          }
        />
        <Route
          path="tasks/:id/terminal"
          element={
            <Suspense fallback={<GitTabLoading tab="terminal" />}>
              <TaskWorkspaceRoute view="terminal" />
            </Suspense>
          }
        />
        <Route
          path="tasks/:id/commits/:sha"
          element={
            <Suspense fallback={<GitTabLoading tab="changes" />}>
              <TaskCommitsRoute />
            </Suspense>
          }
        />
        <Route
          path="compare/:groupId"
          element={
            <Suspense fallback={<CompareLoading />}>
              <CompareVariantsRoute />
            </Suspense>
          }
        />

        {}
        <Route
          path="git"
          element={
            <Suspense fallback={<RepoGitLoading />}>
              <RepoGitRoute tab="changes" />
            </Suspense>
          }
        />
        <Route
          path="git/commits"
          element={
            <Suspense fallback={<RepoGitLoading />}>
              <RepoGitRoute tab="commits" />
            </Suspense>
          }
        />
        <Route
          path="git/commits/:sha"
          element={
            <Suspense fallback={<RepoGitLoading />}>
              <RepoGitRoute tab="commits" />
            </Suspense>
          }
        />
        <Route
          path="git/branches"
          element={
            <Suspense fallback={<RepoGitLoading />}>
              <RepoGitRoute tab="branches" />
            </Suspense>
          }
        />
        {}
        <Route
          path="git/files"
          element={
            <Suspense fallback={<RepoGitLoading />}>
              <RepoGitRoute tab="files" />
            </Suspense>
          }
        />
        <Route
          path="git/files/*"
          element={
            <Suspense fallback={<RepoGitLoading />}>
              <RepoGitRoute tab="files" />
            </Suspense>
          }
        />
        {}
        <Route
          path="github"
          element={
            <Suspense fallback={<GithubLoading />}>
              {}
              <GithubRoute view="issues" index />
            </Suspense>
          }
        />
        <Route
          path="tracker"
          element={<Suspense fallback={<ScopeResolving />}><TrackerRoute /></Suspense>}
        />
        <Route
          path="tracker/:id"
          element={<Suspense fallback={<ScopeResolving />}><TrackerRoute /></Suspense>}
        />
        <Route
          path="github/prs"
          element={
            <Suspense fallback={<GithubLoading />}>
              <GithubRoute view="prs" />
            </Suspense>
          }
        />
        <Route
          path="github/issues/:n"
          element={
            <Suspense fallback={<GithubLoading />}>
              <GithubRoute view="issues" />
            </Suspense>
          }
        />
        <Route
          path="github/prs/:n"
          element={
            <Suspense fallback={<GithubLoading />}>
              <GithubRoute view="prs" />
            </Suspense>
          }
        />
        <Route
          path="github/prs/:n/changes"
          element={
            <Suspense fallback={<GithubLoading />}>
              <GithubRoute view="prs" changes />
            </Suspense>
          }
        />
        <Route
          path="automations"
          element={
            <Suspense fallback={<AutomationsLoading />}>
              <AutomationsRoute />
            </Suspense>
          }
        />
        <Route
          path="automations/new"
          element={
            <Suspense fallback={<AutomationsLoading />}>
              <AutomationsRoute mode="new" />
            </Suspense>
          }
        />
        <Route
          path="automations/:automationId"
          element={
            <Suspense fallback={<AutomationsLoading />}>
              <AutomationsRoute mode="edit" />
            </Suspense>
          }
        />
        <Route
          path="automations/:automationId/log"
          element={
            <Suspense fallback={<AutomationsLoading />}>
              <AutomationsRoute mode="log" />
            </Suspense>
          }
        />

        {}
        <Route
          path="skills"
          element={
            <Suspense fallback={<SkillsLoading />}>
              <SkillsRoute />
            </Suspense>
          }
        />

        {}
        <Route path="inbox" element={<InboxRoute />} />

        {}
        <Route path="assets" element={<AssetsRoute />} />
        <Route path="terminal" element={<Suspense fallback={<ScopeResolving />}><ProjectTerminalRoute /></Suspense>} />

        {}
        <Route
          path="workflows"
          element={
            <Suspense fallback={<WorkflowsLoading />}>
              <WorkflowGraphRoute />
            </Suspense>
          }
        />
        <Route
          path="workflows/:name"
          element={
            <Suspense fallback={<WorkflowsLoading />}>
              <WorkflowGraphRoute />
            </Suspense>
          }
        />
        {}
        <Route path="workflows-new/*" element={<ScopedNavigate to="/workflows" replace />} />

        {}
        <Route path="settings" element={<SettingsIndexRoute scope="project" capabilities={capabilities} />} />
        <Route path="settings/skills" element={<SettingsSkillsRedirect />} />
        {}
        <Route
          path="settings/prompt-templates"
          element={<ScopedNavigate to={{ pathname: '/settings/instructions', hash: '#prompt-templates' }} replace />}
        />
        {visibleSettingsSections('project', capabilities).map((section) => (
          <Route
            key={section.id}
            path={`settings/${section.id}`}
            element={<SettingsSectionRoute section={section} scope="project" capabilities={capabilities} />}
          />
        ))}
        {}
        {visibleSettingsSections('global', capabilities).map((section) => (
          <Route
            key={section.id}
            path={`settings/${section.id}`}
            element={<MovedSettingsSectionRedirect sectionId={section.id} />}
          />
        ))}

        <Route path="*" element={<NotFoundRoute />} />
      </Route>

      {}
      <Route path="/tasks" element={<GlobalTasksRoute />} />
      <Route path="/dashboard" element={<Suspense fallback={<ScreenLoading label="Loading dashboard…" />}><DashboardRoute /></Suspense>} />

      {}
      <Route path="/manager" element={<ManagersGate fallback={<ManagerIndexLoading />}><MobileManagerEntry /></ManagersGate>} />
      <Route path="/manager/new" element={<ManagersGate fallback={<ScreenLoading label="Loading setup…" />}><ManagerNewRoute /></ManagersGate>} />
      <Route path="/manager/approvals" element={<ManagersGate fallback={<ScreenLoading label="Loading approvals…" />}><ManagerApprovalsRoute /></ManagersGate>} />
      <Route path="/manager/questions" element={<QuestionsGate managersRoute />} />
      <Route path="/questions" element={<QuestionsGate managersRoute={false} />} />
      <Route path="/manager/:id" element={<ManagersGate fallback={<ManagerChatLoading />}><ManagerChatRoute /></ManagersGate>} />

      {}
      <Route path="/settings/global" element={<SettingsIndexRoute scope="global" capabilities={capabilities} />} />
      {visibleSettingsSections('global', capabilities).map((section) => (
        <Route
          key={section.id}
          path={settingsSectionPath('global', section.id)}
          element={<SettingsSectionRoute section={section} scope="global" capabilities={capabilities} />}
        />
      ))}
      {}
      {capabilities !== undefined && capabilities.managers !== true ? (
        <Route path={settingsSectionPath('global', 'manager')} element={<Navigate to="/settings/global" replace />} />
      ) : null}

      {}
      <Route path="*" element={<FlatPathRoute />} />
    </Routes>
    </>
  )
})
