import { WebhookCard } from './webhook-card'
import { useState } from 'react'
import { useNavigate } from 'react-router'

import { useHealth, useProjects, useWorkspaceConfig } from '@/api/queries'
import type { Capabilities, ProjectListEntry } from '@open-mercato/cezar-api-client'
import { Button } from '@/components/ui/button'
import { useActiveProjectId } from '@/lib/project-router'
import { withServedBootProject } from '@/lib/served-boot-project'
import { ProjectFolderField } from './project-location'
import { AddBootProjectButton, MaxParallelStepper, STATUS_LABEL } from './projects-section'
import { RemoveProjectDialog, useProjectRemoval } from './remove-project'
import { SettingsField } from './settings-field'

/**
 * Project settings → General: what THIS project is, and the few knobs that belong to the project
 * as a whole rather than to agents, worktrees or templates.
 *
 * It exists because every other section answers a narrow question and none of them answered the
 * broad one. Where is this checkout? Is its folder still there? How many of its tasks may run at
 * once? How do I get rid of it? Those last two lived only in the GLOBAL registry table — a row
 * in a list of every project, reached from the other settings area — which is a strange place to
 * go to act on the project you are already inside.
 *
 * Two things are deliberately NOT duplicated here: anything machine-wide (appearance, host
 * resources, accounts — the index's footer links to Global settings for those), and the section
 * list, which is the left nav on desktop and only renders as cards on small screens.
 *
 * Reuse over restatement: the folder row, the concurrency select, and the removal wording+dialog
 * are the same components the registry table uses. Two pages disagreeing about what "Remove"
 * does is exactly the failure this page could otherwise introduce.
 *
 * Split in two halves, because `CEZ_SINGLE_PROJECT=1` treats them differently. DESCRIBING the
 * project (folder, registry facts) stays true in every mode. MANAGING the registry — the
 * concurrency ceiling, Remove — is what single-project mode takes away: `PATCH`/`DELETE
 * /api/v1/projects/:id` both answer 409 there (server.ts), and `visibleSettingsSections` already
 * drops the whole global Projects section for the same reason. Rendering those two fields anyway
 * would offer a knob that can only fail, which is the opposite of what capabilities.ts asks for
 * ("the UI hides what the server says isn't there, and the matching endpoints refuse as defense
 * in depth").
 */

/** `2026-07-20T…` → a full local date. Unlike the registry table's compact `Jul 20`, this page has
 *  the room and is the place someone comes to check WHEN. An unparseable stamp degrades to an em
 *  dash rather than `Invalid Date`. */
function fullDate(iso: string): string {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return '—'
  return at.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
}

export function ProjectGeneral({ capabilities }: { capabilities?: Partial<Pick<Capabilities, 'singleProject' | 'webhooks' | 'webhooksUnavailableReason'>> }) {
  const projectId = useActiveProjectId()
  const projects = useProjects()
  const health = useHealth()
  const config = useWorkspaceConfig()

  if (projects.isPending) {
    return (
      <p data-slot="project-general-loading" className="text-ui text-soft-foreground">
        Loading project…
      </p>
    )
  }
  if (projects.isError) {
    return (
      <p data-slot="project-general-error" className="text-ui text-danger">
        Could not read the project registry — {projects.error.message}
      </p>
    )
  }
  const registry = withServedBootProject(projects.data, projectId, health.data)
  const project = registry?.projects.find((entry) => entry.id === projectId)
  if (!registry || !project) return null
  const managesRegistry = capabilities?.singleProject !== true && project.unregistered !== true

  return (
    <div data-slot="project-general" className="mx-auto flex w-full max-w-2xl flex-col gap-7">
      <ProjectFolderField />
      <ProjectFacts project={project} canRemove={managesRegistry} />
      <WebhookCard />
      {project.unregistered ? (
        <SettingsField
          title="Add to your projects"
          hint="cezar is serving this folder because you started it here — starting cezar somewhere new never adds it to your project list for you. Adding it keeps it in the sidebar between runs and gives it a registry entry to hold settings like the task cap. Nothing on disk changes either way."
        >
          <AddBootProjectButton root={project.root} name={project.name} notAddable={project.notAddable === true} />
        </SettingsField>
      ) : null}
      {managesRegistry ? (
        <>
          <SettingsField
            title="Max parallel tasks"
            hint={
              config.data
                ? `How many of this project's tasks may run at once — leave it empty to inherit the workspace limit. The workspace limit (${config.data.resources.maxParallel}) still applies as an overall ceiling, so a higher value here has no extra effect until that one is raised.`
                : "How many of this project's tasks may run at once — leave it empty to inherit the workspace limit. The workspace limit still applies as an overall ceiling."
            }
          >
            {config.data ? (
              <MaxParallelStepper project={project} workspaceMax={config.data.resources.maxParallel} />
            ) : (
              <p className="text-ui text-soft-foreground">Loading the workspace limit…</p>
            )}
          </SettingsField>
          <RemoveProject project={project} bootProject={registry.bootProject} />
        </>
      ) : null}
    </div>
  )
}

/** The registry entry, read out: what cezar probed about this folder the last time it looked.
 *  `canRemove` is whether the Remove field is rendered below — the missing-folder hint points at
 *  it, and must not point at a field single-project mode took away. */
function ProjectFacts({ project, canRemove }: { project: ProjectListEntry; canRemove: boolean }) {
  return (
    <SettingsField
      title="Project"
      hint="The registry entry for this checkout — re-probed every time the project list is read."
    >
      <dl
        data-slot="project-facts"
        className="grid grid-cols-[8rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 rounded-md border border-border bg-card p-3 text-ui"
      >
        <dt className="text-muted-foreground">Name</dt>
        <dd className="min-w-0 truncate text-foreground">{project.name}</dd>

        <dt className="text-muted-foreground">Status</dt>
        <dd data-slot="project-general-status" className={project.status === 'missing' ? 'text-danger' : 'text-foreground'}>
          {STATUS_LABEL[project.status]}
          {}
          {project.status === 'missing'
            ? canRemove
              ? ' — remove it below, or restore the folder'
              : ' — restore the folder at the path above'
            : null}
        </dd>

        {}
        {project.branch !== undefined ? (
          <>
            <dt className="text-muted-foreground">Branch</dt>
            <dd className="min-w-0 truncate font-mono text-xs text-foreground">{project.branch}</dd>
          </>
        ) : null}

        {}
        {project.unregistered ? (
          <>
            <dt className="text-muted-foreground">In your projects</dt>
            <dd data-slot="project-general-unregistered" className="text-foreground">
              No — served because cezar was started here
            </dd>
          </>
        ) : (
          <>
            <dt className="text-muted-foreground">Added</dt>
            <dd className="text-foreground">
              {fullDate(project.addedAt)}
              <span className="text-soft-foreground">
                {project.source === 'checkout' ? ' · cloned from GitHub' : ' · opened locally'}
              </span>
            </dd>

            <dt className="text-muted-foreground">Last opened</dt>
            <dd className="text-foreground">{fullDate(project.lastOpenedAt)}</dd>
          </>
        )}
      </dl>
    </SettingsField>
  )
}

/**
 * Deregister this project — the registry table's per-row Remove, offered where the user already
 * is. Same hook, same dialog, same words (remove-project.tsx).
 *
 * The boot project cannot be removed from the cockpit: this server is serving that folder, and
 * dropping its registry row would break the session's own sidebar, so the server 409s. Disabling
 * here means the explanation arrives before the click rather than as an error toast after it —
 * and the offline gesture (`cezar projects remove`, which has no such refusal) is what the
 * message points at.
 *
 * On success the URL this page lives at (`/p/<id>/settings`) has just stopped resolving, so the
 * navigation is part of the action, not a nicety. It targets the BOOT project explicitly rather
 * than `/`: the bare root restores the last saved location, and whether the removed project has
 * already left the registry cache when that check runs is a race — this is the one project that
 * is always registered.
 */
function RemoveProject({ project, bootProject }: { project: ProjectListEntry; bootProject: string }) {
  const [confirming, setConfirming] = useState<ProjectListEntry | null>(null)
  const remove = useProjectRemoval()
  const navigate = useNavigate()
  const isBoot = project.id === bootProject

  return (
    <SettingsField
      title="Remove from workspace"
      hint="Unregisters this project so it leaves the sidebar and the project list. Nothing on disk is deleted — the folder, its git history and its task history all stay, and adding it back later finds everything intact."
    >
      <div className="flex items-center gap-3">
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-action="project-general-remove"
          aria-label={`Remove ${project.name} from the workspace — unregisters it, no files are deleted`}
          title={isBoot ? 'cezar is serving this project — stop it and use `cezar projects remove`' : undefined}
          disabled={isBoot || remove.isPending}
          onClick={() => setConfirming(project)}
          className="text-danger"
        >
          Remove {project.name}
        </Button>
        {isBoot ? (
          <span data-slot="project-general-remove-boot" className="text-meta text-soft-foreground">
            cezar is serving this project — stop cezar and run `cezar projects remove` to drop it.
          </span>
        ) : null}
      </div>
      <RemoveProjectDialog
        project={confirming}
        onOpenChange={(open) => !open && setConfirming(null)}
        onConfirm={() => {
          setConfirming(null)
          remove.confirm(project, () => void navigate(`/p/${encodeURIComponent(bootProject)}`))
        }}
      />
    </SettingsField>
  )
}
