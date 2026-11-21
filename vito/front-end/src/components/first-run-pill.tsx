import { ArrowRightIcon, PackageIcon, XIcon } from 'lucide-react'
import * as React from 'react'
import { useConfig, useHealth, useRepo, useWorkspaceUiState } from '@/api/queries'
import { GithubIcon } from '@/components/icons'
import { useOnboardingWrite } from '@/components/onboarding-kit'
import { pendingSetupSteps, type SetupStep } from '@/lib/onboarding'
import { Link } from '@/lib/project-router'
import { type IconComponent, folderName } from '@/components/first-run-shared'
import { PublishGithubDialog } from '@/components/first-run-publish'

export function useOnboardingSetup() {
  const config = useConfig()
  const health = useHealth()
  const repo = useRepo()
  const uiState = useWorkspaceUiState()
  const write = useOnboardingWrite()
  const lifecycle = config.data?.worktreeLifecycle
  const steps = pendingSetupSteps({
    worktreeSetupConfigured: config.data ? (lifecycle?.afterCreate.length ?? 0) > 0 : undefined,
    forge: health.data?.forge,
  })
  const info = repo.data?.info
  const unpublished = info !== undefined && info !== null && !info.remote && health.data?.capabilities.singleProject !== true
  const dismissed = uiState.data?.onboarding?.setupDismissed === true
  const dismiss = React.useCallback(() => write({ setupDismissed: true }), [write])
  return { steps, unpublished, folder: info ? folderName(info.root) : '', dismissed: dismissed || !uiState.data, dismiss }
}

const STEP_ICON: Record<SetupStep['id'], IconComponent> = {
  worktrees: PackageIcon,
  github: GithubIcon,
}

/** After the first task, what is left of setup is one small pill above the table. */
export function SetupPill() {
  const { steps, unpublished, folder, dismissed, dismiss } = useOnboardingSetup()
  const [publishing, setPublishing] = React.useState(false)
  const next = steps[0]
  if (dismissed || (next === undefined && !unpublished)) return null
  const Icon = next ? STEP_ICON[next.id] : GithubIcon
  const inner = (
    <>
      <Icon className="size-3.5 text-muted-foreground" aria-hidden={true} />
      {next ? next.label : 'Publish to GitHub'}
      <ArrowRightIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
    </>
  )
  const action = 'inline-flex h-7 items-center gap-1.5 rounded-full bg-muted px-3 text-foreground'
  return (
    <div
      data-onboarding=""
      data-slot="setup-pill"
      className="mb-3 inline-flex items-center gap-2 self-start rounded-full border border-border bg-card py-1 pr-1 pl-3 text-ui"
    >
      <span className="text-soft-foreground">Setup</span>
      {next ? (
        <Link to={next.to} className={action}>
          {inner}
        </Link>
      ) : (
        <button type="button" className={action} onClick={() => setPublishing(true)} data-setup-step="publish">
          {inner}
        </button>
      )}
      <button type="button" onClick={dismiss} aria-label="Hide setup" className="grid size-7 place-items-center rounded-full text-soft-foreground hover:text-foreground">
        <XIcon className="size-3.5" aria-hidden="true" />
      </button>
      {publishing ? <PublishGithubDialog folder={folder} onOpenChange={setPublishing} /> : null}
    </div>
  )
}
