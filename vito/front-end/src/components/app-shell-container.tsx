import { memo, useEffect, useMemo, useState, type ReactNode } from 'react'
import { matchPath, useLocation } from 'react-router'

import { useManagers } from '@/api/managers'
import { useAttention } from '@/api/attention'
import { useHealth, useProjectRuns, useProjects, useRunsForProject, useSkillsUpdate, useStarCount, useTodos, useWorkspaceConfig, useWorkspaceUiState } from '@/api/queries'
import type { HealthResponse, ProjectsResponse, RunRecord, SkillsUpdateState } from '@open-mercato/cezar-api-client'
import { AppShell, type ProjectSwitcher as ProjectSwitcherData, type RepoChip } from '@/components/app-shell'
import { CommandPalette } from '@/components/command-palette'
import { TaskPalette } from '@/components/task-palette/task-palette'
import { ListViewProvider } from '@/components/list-view'
import { HostUsageWidget } from '@/components/host-usage-widget'
import { BuildSkewBanner } from '@/components/build-skew-banner'
import { ProviderBannerContainer } from '@/components/provider-banner-container'
import { ConnectionBanner } from '@/components/cache-status'
import { TelemetryConsentBanner } from '@/components/telemetry-consent'
import { ProjectSwitcher } from '@/components/project-switcher'
import { CurrentTasksContainer } from '@/components/current-tasks'
import { ToolsMenuItems, toolsTone, toolsTooltip } from '@/components/tools-menu'
import { ManagerHeads } from '@/components/manager-heads'
import { ConnectPhoneLink, PhonesLink } from '@/components/connect-phone-link'
import { RelayAccountNotice } from '@/components/relay-account-notice'
import { ManagerRail, ManagerSidebar, ProjectQuestionsLink } from '@/routes/manager/manager-sidebar'
import { useDocumentTitle } from '@/lib/use-document-title'
import { pathnameProjectId, stripProjectPrefix, useActiveProjectId } from '@/lib/project-router'
import { withServedBootProject } from '@/lib/served-boot-project'
import { useActiveForge } from '@/lib/active-forge'
import { useFeatureNews, WhatsNewNavItem } from '@/components/first-run'
import { TaskSwitchShortcut } from '@/lib/use-task-switch-shortcut'
import { unreadDoneCount } from '@/lib/read-state'
import { listCounts } from '@/lib/task-groups'
import { runTitle } from '@/lib/task-groups'
import { lastProjectId, managerHref, rememberLastProject, rememberManagerLocation } from '@/lib/manager-location'
import { whatsNewHasUnseen } from '@/lib/onboarding'
import { isManagerPathname, managersAttention } from '@/lib/managers'
import { useManagerModeTelemetry } from '@/lib/manager-telemetry'
import { pageTitleContext, preloadManagerRoutes } from '@/routes'

/**
 * Derive the sidebar's repo chip from `/api/health`.
 *
 * Null — the chip renders nothing — whenever there is nothing true to say: health hasn't
 * answered yet, or cezar is running outside a git repository (`repo: null`), which is a
 * supported way to run it. An empty chip is honest; "loading…" or a guessed folder name is not.
 *
 * The name is the repo root's basename: `/home/me/Projects/cezar` → `cezar`. Both separators,
 * because the server sends whatever path git gave it, and a trailing one is stripped first so
 * `/repo/` doesn't chip as an empty string.
 */
export function repoChipOf(health: HealthResponse | undefined): RepoChip | null {
  const repo = health?.repo
  if (!repo) return null
  const name = repo.root.replace(/[\\/]+$/, '').split(/[\\/]/).pop()
  if (!name) return null
  return { name, branch: repo.branch }
}

/** Only a checked, still-actionable result earns chrome. An update failure may retain a proven
 * available scope, so keep that signal; all unknown/transient/degraded states stay quiet. */
export function skillsUpdateMarkerOf(state: SkillsUpdateState | undefined): boolean {
  return state?.available === true && (state.status === 'available' || state.status === 'error')
}

/**
 * The project the sidebar is about: the URL's, else — on an off-project page — the last one this
 * tab was in while the registry still lists it, else the boot project. Exported for the tests.
 */
export function sidebarProjectId(
  urlProjectId: string | null,
  remembered: string | null,
  registry: ProjectsResponse | undefined,
  bootProjectId: string | null,
): string | null {
  if (urlProjectId !== null) return urlProjectId
  const usable = remembered !== null && registry?.projects.some((project) => project.id === remembered && project.status !== 'missing')
  return usable ? remembered : bootProjectId
}

export interface SidebarCounts {
  unread: number
  needsYou: number
  running: number
}

/** One pass over the active project's list for every count the sidebar paints. */
export function sidebarCounts(runs: readonly RunRecord[]): SidebarCounts {
  let running = 0
  for (const run of runs) {
    if (!run.archived && run.status === 'running') running += 1
  }
  return { unread: unreadDoneCount(runs), needsYou: listCounts(runs).waiting, running }
}

/**
 * The app shell, wired to live data.
 *
 * AppShell itself stays presentational — it takes repo/version/inboxCount and renders them, or
 * renders nothing. This is the seam where those become real: `useHealth()` for the repo and
 * version chips, `useTodos()` for the inbox badge.
 *
 * Nothing here caches boot-time values (#369: the legacy UI read the branch once at startup and
 * then showed a stale branch forever). The chips read whatever is currently in the health query,
 * so keeping them live is `useHealth`'s job — its poll plus Step 3.2's reconnect/visibility
 * reconcile — not a change here.
 */
export const AppShellContainer = memo(function AppShellContainer({ children }: { children: ReactNode }) {
  const { pathname, search } = useLocation()
  const projectId = useActiveProjectId()
  const health = useHealth()
  const workspaceConfig = useWorkspaceConfig()
  const branding = workspaceConfig.data?.branding
  const customBranding = branding !== undefined && (
    branding.name !== 'cezar' || branding.logoUrl !== null
  )
  const starCount = useStarCount(!customBranding && workspaceConfig.data !== undefined)
  const inboxAvailable = health.data?.capabilities.followups === true
  const automationsAvailable = health.data?.capabilities.automations === true
  const terminalAvailable = health.data?.capabilities.terminal === true
  const todos = useTodos(inboxAvailable)
  const managersAvailable = health.data?.capabilities.managers === true
  const managers = useManagers(managersAvailable)
  const inManager = managersAvailable && isManagerPathname(pathname)
  useManagerModeTelemetry(inManager)
  useEffect(() => {
    if (inManager) rememberManagerLocation(`${pathname}${search}`)
  }, [inManager, pathname, search])
  useEffect(() => {
    if (!managersAvailable) return
    const idle = window.requestIdleCallback ?? ((run: () => void) => window.setTimeout(run, 1))
    const cancel = window.cancelIdleCallback ?? window.clearTimeout
    const handle = idle(() => preloadManagerRoutes())
    return () => cancel(handle)
  }, [managersAvailable])
  const managerIds = useMemo(() => managers.data?.managers.map((manager) => manager.id), [managers.data])
  const managerTo = inManager ? '/manager' : managerHref(managerIds)
  const chatId = inManager ? matchPath('/manager/:id', pathname)?.params.id : undefined
  const chatName = chatId === undefined ? undefined : managers.data?.managers.find((manager) => manager.id === chatId)?.name
  const skillsUpdate = useSkillsUpdate(projectId ?? '', projectId !== null)
  const skillsUpdateAvailable = skillsUpdateMarkerOf(skillsUpdate.data)
  const newNavItems = useFeatureNews(stripProjectPrefix(pathname))
  const projectsQuery = useProjects()
  const projectsData = projectsQuery.data
  const urlProjectId = pathnameProjectId(pathname)
  useEffect(() => {
    if (urlProjectId !== null) rememberLastProject(urlProjectId)
  }, [urlProjectId])
  const bootProjectId = projectsData?.bootProject ?? health.data?.bootProject ?? null
  const navProjectId = sidebarProjectId(projectId, projectId === null ? lastProjectId() : null, projectsData, bootProjectId)
  const registry = useMemo(
    () => withServedBootProject(projectsData, navProjectId, health.data),
    [projectsData, navProjectId, health.data],
  )
  const titleContext = pageTitleContext(pathname)
  const countsSelector = useMemo(() => sidebarCounts, [])
  const runs = useRunsForProject(navProjectId, bootProjectId, countsSelector)
  const isBootProject = projectId !== null && projectId === bootProjectId
  const activeProject = registry?.projects.find((project) => project.id === projectId)
  const navProject = registry?.projects.find((project) => project.id === navProjectId)
  const tracker = navProject?.tracker
  const titleRunId = titleContext.taskId
  const titleLabel = useProjectRuns(
    projectId ?? '',
    activeProject !== undefined && titleRunId !== null,
    registry?.bootProject === projectId,
    useMemo(
      () => (list) => {
        const run = titleRunId ? list.find((item) => item.id === titleRunId) : undefined
        return run ? runTitle(run) : undefined
      },
      [titleRunId],
    ),
  ).data

  const globalSettings = pathname === '/settings/global' || pathname.startsWith('/settings/global/')
  const projectName = globalSettings
    ? null
    : (chatName ?? activeProject?.name ??
      (isBootProject ? (repoChipOf(health.data)?.name ?? null) : null))
  const pageLabel = titleLabel ?? titleContext.pageLabel

  useDocumentTitle({ projectName, pageLabel, brandName: workspaceConfig.data?.branding.name, brandLogoUrl: workspaceConfig.data?.branding.logoUrl })

  const repo = useMemo(
    () => repoChipOf(health.data),
    [health.data?.repo?.root, health.data?.repo?.branch],
  )
  const projectSwitcher = useMemo<ProjectSwitcherData | null>(
    () =>
      globalSettings
        ? null
        : {
            activeId: navProjectId,
            activeName: projectId === null ? (navProject?.name ?? projectName) : projectName,
            projects: (registry?.projects ?? []).map(({ id, name }) => ({ id, name })),
          },
    [globalSettings, navProjectId, projectId, navProject?.name, projectName, registry?.projects],
  )
  const banner = useMemo(() => <><ConnectionBanner /><BuildSkewBanner /><ProviderBannerContainer /><RelayAccountNotice /></>, [])
  const footerBanner = useMemo(() => <TelemetryConsentBanner />, [])
  const currentTasks = useMemo(() => <CurrentTasksContainer />, [])
  const workspaceQuestions = useMemo(() => (health.data && !managersAvailable ? <ProjectQuestionsLink /> : null), [health.data, managersAvailable])
  const hostWidget = useMemo(() => <HostUsageWidget />, [])
  const whatsNew = useMemo(() => <WhatsNewNavItem menuItem />, [])
  const singleProject = health.data?.capabilities.singleProject === true
  const switcher = useMemo(
    () =>
      registry && !globalSettings ? (
        <ProjectSwitcher
          projects={registry.projects}
          activeId={navProjectId}
          singleProject={singleProject}
        />
      ) : undefined,
    [registry, globalSettings, navProjectId, singleProject],
  )
  const activeForge = useActiveForge()
  const toolsMenu = useMemo(
    () => (health.data ? <ToolsMenuItems health={health.data} forge={activeForge} /> : undefined),
    [health.data, activeForge],
  )
  const healthStatus = health.data ? (toolsTone(health.data) === 'success' ? 'healthy' : 'attention') : null
  const healthReason = health.data && healthStatus === 'attention' ? toolsTooltip(health.data) : null
  const uiState = useWorkspaceUiState()
  const [now] = useState(() => Date.now())
  const whatsNewUnseen = whatsNewHasUnseen(
    uiState.data?.onboarding,
    { designMode: health.data?.capabilities.designMode, automations: health.data?.capabilities.automations },
    now,
  )
  const nowTo = navProjectId === null ? '/' : `/p/${encodeURIComponent(navProjectId)}/`
  const attention = useAttention()
  const nowCount = attention.data?.counts.total ?? runs.data?.needsYou ?? null
  const managerSidebar = useMemo(() => <ManagerSidebar nowTo={nowTo} nowCount={nowCount} />, [nowTo, nowCount])
  const managerRail = useMemo(() => <ManagerRail />, [])
  const managerHeads = useMemo(() => <ManagerHeads />, [])
  const connectPhone = useMemo(() => <ConnectPhoneLink />, [])
  const phonesLink = useMemo(() => <PhonesLink />, [])
  const phonesRail = useMemo(() => <PhonesLink rail />, [])

  return (
    <ListViewProvider>
      <AppShell
        repo={repo}
        brandName={workspaceConfig.data?.branding.name ?? 'cezar'}
        brandLogoUrl={workspaceConfig.data?.branding.logoUrl ?? null}
        computerName={workspaceConfig.data?.computerName}
        version={health.data?.version ?? null}
        latestVersion={health.data?.latestVersion ?? null}
        starCount={!customBranding && starCount.data?.available ? (starCount.data.count ?? null) : null}
        inboxCount={todos.data?.length ?? null}
        unreadCount={runs.data?.unread ?? null}
        nowCount={nowCount}
        runningCount={runs.data?.running ?? null}
        healthStatus={healthStatus}
        skillsUpdateAvailable={skillsUpdateAvailable}
        newNavItems={newNavItems}
        forgeAvailable={activeForge != null}
        inboxAvailable={inboxAvailable}
        automationsAvailable={automationsAvailable}
        terminalAvailable={terminalAvailable}
        tracker={tracker}
        banner={banner}
        whatsNew={whatsNew}
        whatsNewUnseen={whatsNewUnseen}
        healthReason={healthReason}
        linkProjectId={globalSettings ? null : navProjectId}
        offerAddProject={registry === undefined && projectsQuery.isError}
        footerBanner={footerBanner}
        singleProject={singleProject}
        currentTasks={currentTasks}
        workspaceQuestions={workspaceQuestions}
        switcher={switcher}
        hostWidget={hostWidget}
        toolsMenu={toolsMenu}
        connectPhone={connectPhone}
        phonesLink={phonesLink}
        phonesRail={phonesRail}
        managersAvailable={managersAvailable}
        managerAttention={managersAttention(managers.data?.managers)}
        managerTo={managerTo}
        managerSidebar={managerSidebar}
        managerRail={managerRail}
        managerHeads={managerHeads}
        projectSwitcher={projectSwitcher}
      >
        {children}
      </AppShell>
      {}
      <CommandPalette />
      {}
      <TaskPalette />
      {}
      <TaskSwitchShortcut />
    </ListViewProvider>
  )
})
