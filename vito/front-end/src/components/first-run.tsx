import { useProviderStatus, useWorkspaceUiState } from '@/api/queries'
import { hasSignedInAgent } from '@/lib/onboarding'
import { Welcome } from '@/components/first-run-welcome'
import { AgentStep } from '@/components/first-run-agent'
export { AgentStep }
import { PickProject } from '@/components/first-run-project'

export { ConnectGithubDialog } from '@/components/first-run-github-signin'
export { PublishGithubDialog } from '@/components/first-run-publish'
export { SetupPill, useOnboardingSetup } from '@/components/first-run-pill'
export { WelcomeBack, useFeatureNews, WhatsNewNavItem } from '@/components/first-run-news'
export { repoName } from '@/components/first-run-shared'

/**
 * First-run onboarding (spec 2026-10-26-first-run-onboarding, mockups in
 * `.ai/specs/assets/2026-10-26-first-run-onboarding/`). Replaces the "No tasks yet" empty state with one
 * page per situation: no agent → sign in; no git → pick a project; otherwise → describe a task.
 * Layout follows a "new project" page: a large light title, one wide input, then sections split
 * by hairlines. Hierarchy comes from size, never from weight.
 */
/** `gitRepo` is `undefined` while the project's git state is unknown. */
export function FirstRun({ gitRepo }: { gitRepo: boolean | undefined }) {
  const providers = useProviderStatus()
  const uiState = useWorkspaceUiState()
  const skipped = uiState.data?.onboarding?.agentCheckSkipped === true
  if (providers.data === undefined && !skipped) return null
  if (hasSignedInAgent(providers.data) === false && !skipped) return <AgentStep />
  if (gitRepo === undefined) return null
  if (!gitRepo) return <PickProject />
  return <Welcome />
}
