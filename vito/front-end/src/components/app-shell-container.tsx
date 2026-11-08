import { memo, useEffect, useMemo, type ReactNode } from 'react'
import { useLocation } from 'react-router'

import { useHealth, useProjectRuns, useProjects, useRunsForProject, useSkillsUpdate, useStarCount, useTodos, useWorkspaceConfig } from '@/api/queries'
import type { HealthResponse, SkillsUpdateState } from '@open-mercato/cezar-api-client'
import { AppShell, type ProjectSwitcher, type RepoChip } from '@/components/app-shell'
import { CommandPalette } from '@/components/command-palette'
import { TaskPalette } from '@/components/task-palette/task-palette'
import { ListViewProvider } from '@/components/list-view'
import { HostUsageWidget } from '@/components/host-usage-widget'
import { ProviderBannerContainer } from '@/components/provider-banner-container'
import { TelemetryConsentBanner } from '@/components/telemetry-consent'
import { ProjectGroups } from '@/components/project-groups'
import { TaskQuickListContainer } from '@/components/task-quick-list'
import { ToolsMenu } from '@/components/tools-menu'
import { useDocumentTitle } from '@/lib/use-document-title'
import { stripProjectPrefix, useActiveProjectId } from '@/lib/project-router'
import { withServedBootProject } from '@/lib/served-boot-project'
import { useActiveForge } from '@/lib/active-forge'
import { useFeatureNews, WhatsNewNavItem } from '@/components/first-run'
import { TaskSwitchShortcut } from '@/lib/use-task-switch-shortcut'
import { unreadDoneCount } from '@/lib/read-state'
import { runTitle } from '@/lib/task-groups'
import { pageTitleContext } from '@/routes'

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
  const { pathname } = useLocation()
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
  const todos = useTodos(inboxAvailable)
  const skillsUpdate = useSkillsUpdate(projectId ?? '', projectId !== null)
  const skillsUpdateAvailable = skillsUpdateMarkerOf(skillsUpdate.data)
  const newNavItems = useFeatureNews(stripProjectPrefix(pathname))
  const projectsData = useProjects().data
  const registry = useMemo(
    () => withServedBootProject(projectsData, projectId, health.data),
    [projectsData, projectId, health.data],
  )
  const titleContext = pageTitleContext(pathname)
  const bootProjectId = registry?.bootProject ?? health.data?.bootProject ?? null
  const unreadDoneCountSelector = useMemo(() => unreadDoneCount, [])
  const runs = useRunsForProject(projectId, bootProjectId, unreadDoneCountSelector)
  const isBootProject = projectId !== null && projectId === bootProjectId
  const activeProject = registry?.projects.find((project) => project.id === projectId)
  const bootProject = registry?.projects.find((project) => project.id === bootProjectId)
  const tracker = projectId === null ? bootProject?.tracker : activeProject?.tracker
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
    : (activeProject?.name ??
      (isBootProject ? (repoChipOf(health.data)?.name ?? null) : null))
  const pageLabel = titleLabel ?? titleContext.pageLabel

  useDocumentTitle({ projectName, pageLabel, brandName: workspaceConfig.data?.branding.name, brandLogoUrl: workspaceConfig.data?.branding.logoUrl })

  const projects = registry && registry.projects.length > 1 ? registry : null
  const repo = useMemo(
    () => repoChipOf(health.data),
    [health.data?.repo?.root, health.data?.repo?.branch],
  )
  const projectSwitcher = useMemo<ProjectSwitcher | null>(
    () =>
      globalSettings
        ? null
        : {
            activeId: projectId ?? bootProjectId,
            activeName: projectName,
            projects: (registry?.projects ?? []).map(({ id, name }) => ({ id, name })),
          },
    [globalSettings, projectId, bootProjectId, projectName, registry?.projects],
  )
  const banner = useMemo(() => <ProviderBannerContainer />, [])
  const footerBanner = useMemo(() => <TelemetryConsentBanner />, [])
  const taskQuickList = useMemo(() => <TaskQuickListContainer />, [])
  const hostWidget = useMemo(() => <HostUsageWidget />, [])
  const whatsNew = useMemo(() => <WhatsNewNavItem />, [])
  const projectGroups = useMemo(
    () =>
      projects ? (
        <ProjectGroups
          projects={projects.projects}
          bootProjectId={projects.bootProject}
          inboxAvailable={inboxAvailable}
          automationsAvailable={automationsAvailable}
          inboxCount={todos.data?.length ?? null}
          skillsUpdateAvailable={skillsUpdateAvailable}
          newNavItems={newNavItems}
        />
      ) : undefined,
    [
      projects,
      inboxAvailable,
      automationsAvailable,
      todos.data?.length,
      skillsUpdateAvailable,
      newNavItems,
    ],
  )
  const activeForge = useActiveForge()
  const toolsMenu = useMemo(() => <ToolsMenu health={health.data} forge={activeForge} />, [health.data, activeForge])

  return (
    <ListViewProvider>
      <AppShell
        repo={repo}
        brandName={workspaceConfig.data?.branding.name ?? 'cezar'}
        brandLogoUrl={workspaceConfig.data?.branding.logoUrl ?? null}
        version={health.data?.version ?? null}
        latestVersion={health.data?.latestVersion ?? null}
        starCount={!customBranding && starCount.data?.available ? (starCount.data.count ?? null) : null}
        inboxCount={todos.data?.length ?? null}
        unreadCount={runs.data ?? null}
        skillsUpdateAvailable={skillsUpdateAvailable}
        newNavItems={newNavItems}
        forgeAvailable={activeForge != null}
        inboxAvailable={inboxAvailable}
        automationsAvailable={automationsAvailable}
        tracker={tracker}
        banner={banner}
        whatsNew={whatsNew}
        footerBanner={footerBanner}
        singleProject={health.data?.capabilities.singleProject === true}
        taskQuickList={taskQuickList}
        hostWidget={hostWidget}
        projectGroups={projectGroups}
        toolsMenu={toolsMenu}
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
