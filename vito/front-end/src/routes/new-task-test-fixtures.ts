import { it } from 'vitest'
import type {
  ConfigResponse,
  HealthResponse,
  ProviderStatusResponse,
  RepoResponse,
  RunnerModelCatalogResponse,
  Skill,
  WorkspaceConfigResponse,
  WorkflowsResponse,
} from '@open-mercato/cezar-api-client'

/** The refusal shape: pi disconnected with the reason a real start would print. */
export const MODELS_JSON_HINT = 'ERROR: /repo/.sandcastle/models.json missing — run bin/init-repo.sh to provision (it copies your host provider config into the repo)'

export const PROVIDERS_REFUSED: ProviderStatusResponse = {
  providers: [{ provider: 'pi', status: 'disconnected', enabled: true, hint: MODELS_JSON_HINT }],
}

/** The steward's live pi catalog — the host store's ids, verbatim, in the store's order (#518).
 *  An id may carry slashes and colons; the picker never re-splits them. */
export const MODELS: RunnerModelCatalogResponse = {
  runner: 'pi',
  source: 'live',
  stale: false,
  models: [
    { id: 'greenpt/glm-5.3-flash', label: 'GLMv5.3f', description: '128k ctx · $0.11 in, $0.44 out per M · reasoning' },
    { id: 'greenpt/deepseek-v4.1-flash', label: 'DSv4.1f', description: '128k ctx · $0.22 in, $1.10 out per M · reasoning' },
    { id: 'greenpt/deepseek-v4.1-flash-1017', label: 'DSv4.1f-1017', description: '128k ctx · $0.36 in, $1.45 out per M · reasoning' },
    { id: 'greenpt/minimax-m2.5', label: 'minimax-m2.5', description: '128k ctx · $0.33 in, $1.32 out per M · reasoning' },
    { id: 'greenpt/glm-5.3', label: 'glm-5.3', description: '128k ctx · $1.10 in, $4.40 out per M · reasoning' },
    { id: 'greenpt/kimi-k3', label: 'kimi-k3', description: '128k ctx · $3.30 in, $16.50 out per M · reasoning' },
    { id: 'kapitsa/qwen3.8-27b', label: 'local Qwen3.8-27B-Q4', description: '128k ctx · $0.11 in, $0.44 out per M · reasoning' },
    { id: 'splash/unsloth/Qwen3.8-27B-GGUF:UD-Q4_K_M', label: 'local Qwen3.8-27B-Q4', description: '128k ctx · $0.11 in, $0.44 out per M · reasoning' },
    { id: 'tensorx/deepseek/deepseek-v4.1-flash-1017', label: 'tensorx/deepseek/deepseek-v4.1-flash-1017', description: '1M ctx · $0.50 in, $1.50 out per M · reasoning' },
    { id: 'tensorx/z-ai/glm-5.3-flash', label: 'z-ai/glm-5.3-flash', description: '1M ctx · $0.20 in, $0.50 out per M · reasoning' },
    { id: 'tensorx/z-ai/glm-5.3', label: 'z-ai/glm-5.3', description: '1M ctx · $1.75 in, $4.50 out per M · reasoning' },
    { id: 'tensorx/moonshotai/kimi-k3.1-pro', label: 'moonshotai/kimi-k3.1-pro', description: '1M ctx · $3.00 in, $15.00 out per M · reasoning' },
    { id: 'tensorx/qwen/qwen3.8-2.4t-a95b', label: 'qwen/qwen3.8-2.4t-a95b', description: '256k ctx · $2.50 in, $6.00 out per M · reasoning' },
  ],
}

export const HEALTH: HealthResponse = {
  version: '0.1.3',
  runtimeId: '00000000-0000-4000-8000-000000000001',
  projects: [],
  bootProject: 'default',
  repoRoot: '/repo',
  repo: { root: '/repo', branch: 'main' },
  defaultRunner: 'claude',
  checks: [
    { name: 'claude', available: true, version: '2.0.44' },
    { name: 'git', available: true, version: '2.43.0' },
  ],
  forge: null,
  capabilities: { localHandoff: true, terminal: false, designMode: false, tokenMetrics: true, tokenUsageMetrics: true, costMetrics: true, followups: true, phonePairing: false, singleProject: false, automations: false, webhooks: false, dispatch: false },
}

export const HEALTH_MULTI: HealthResponse = {
  ...HEALTH,
  checks: [
    { name: 'claude', available: true },
    { name: 'codex', available: true },
    { name: 'git', available: true },
  ],
}

export const HEALTH_ALL: HealthResponse = {
  ...HEALTH,
  checks: [
    { name: 'claude', available: true },
    { name: 'codex', available: true },
    { name: 'opencode', available: true },
    { name: 'git', available: true },
  ],
}

export const HEALTH_NO_GIT: HealthResponse = {
  ...HEALTH,
  repo: null,
  checks: [{ name: 'claude', available: true }],
}

export const PROVIDERS_CONNECTED: ProviderStatusResponse = {
  providers: [
    { provider: 'claude', status: 'connected', enabled: true },
    { provider: 'codex', status: 'disconnected', enabled: true },
    { provider: 'opencode', status: 'not-installed', enabled: true },
    { provider: 'cursor', status: 'not-installed', enabled: true },
  ],
}

/** Two usable runners (claude + codex). Cursor stays not-installed so multi-backend
 *  scenarios stay a 2-choice pill unless a test opts Cursor in explicitly. */
export const PROVIDERS_MULTI: ProviderStatusResponse = {
  providers: [
    { provider: 'claude', status: 'connected', enabled: true },
    { provider: 'codex', status: 'connected', enabled: true },
    { provider: 'opencode', status: 'disconnected', enabled: true },
    { provider: 'cursor', status: 'not-installed', enabled: true },
  ],
}

export const PROVIDERS_NONE: ProviderStatusResponse = {
  providers: [
    { provider: 'claude', status: 'disconnected', enabled: true },
    { provider: 'codex', status: 'not-installed', enabled: true },
    { provider: 'opencode', status: 'disconnected', enabled: true },
    { provider: 'cursor', status: 'disconnected', enabled: true },
  ],
}

export const SKILLS: Skill[] = [
  { name: 'om-fix', description: 'Fix an issue end to end', body: '', path: '/p/om-fix.md', source: 'ai' },
  { name: 'deploy', description: 'Deploy from anywhere', body: '', path: '/g/deploy.md', source: 'global' },
]

export const WORKFLOWS: WorkflowsResponse = {
  workflows: [
    { name: 'quick-task', description: 'Single step, no gates', source: 'built-in', capabilities: { push: true, openPr: true, postToGithub: true }, steps: [] },
    { name: 'fix-and-verify', source: 'built-in', capabilities: { push: true, openPr: true, postToGithub: true }, steps: [] },
  ],
  issues: [],
}

export const REPO: RepoResponse = {
  info: { root: '/repo', branch: 'main' },
  status: [],
  log: [],
  branches: ['main', 'develop'],
  checkedOutElsewhere: {},
  baseBranch: null,
}

export const REPO_NO_GIT: RepoResponse = { info: null, status: [], log: [], branches: [], checkedOutElsewhere: {}, baseBranch: null }

export const CONFIG: ConfigResponse = {
  baseBranch: null,
  defaultRunner: 'claude',
  systemPrompt: null,
  branchNaming: null,
  defaultModels: {},
  modelsLocked: false,
  maxParallel: 2,
  memoryLimitMb: null,
  worktreeRetention: 10, worktreeIdleDays: 7, worktreeIdleDaysOwn: false, archivedTaskDeleteDays: 90, archivedTaskDeleteDaysOwn: false,
  liveTitleUpdates: null,
  reviewGate: null,
  profile: null, taskWorkspace: null, landing: null, landingBlocked: null, requiredChecks: [], defaultSkill: null, askSkill: null, teamSkills: true, bypassPermissions: false, bypassPermissionsBlocked: null,
}

export const WORKSPACE_CONFIG: WorkspaceConfigResponse = {
  branding: { name: 'cezar', logoUrl: null },
  computerName: 'Test Mac',
  agentDefaults: {},
  browseRoot: '~/',
  projectsDir: '~/cezar/projects',
  skillsAutoUpdate: null,
  effectiveSkillsAutoUpdate: true,
  orgSkillsRepos: [],
  systemPrompt: null,
  composerDefaults: {
    autonomous: null,
    worktree: null,
    inheritedAutonomous: 'source-dependent',
    inheritedWorktree: true,
  },
  resources: {
    maxParallel: 2,
    maxMonitoringSessions: 2,
    idleTimeoutMinutes: 15,
    monitoringWakeIntervalMinutes: null,
    autoResumeOnUsageLimit: true,
    memoryLimitMb: null,
    worktreeRetentionDefault: 10, worktreeIdleDaysDefault: 7, archivedTaskDeleteDaysDefault: 90, diskGuard: { minFreePercent: 10, minFreeGb: 5, maxWorktreesGb: 20 },
  },
}
