import { queryScope, type TrackerAssociation, type TrackerKind } from '@open-mercato/cezar-api-client'

/**
 * Query keys, in one place and exported, because they are a contract rather than an
 * implementation detail: Step 3.2's stream handlers invalidate and reconcile *these* keys when
 * an event says the data behind them moved. A key spelled inline at a call site is a key
 * nothing can invalidate.
 *
 * Hierarchical on purpose — `queryKeys.runs.all` invalidates the list and every single-run
 * query under it in one call.
 *
 * Every key leads with the ACTIVE project scope (multi-project spec, step 3.1): the registered
 * project id, or the stable `'default'` sentinel when unscoped — read at access time via
 * `queryScope()`, which is why the constant keys are getters. One cache, never bleeding across
 * projects: project A's `['a','runs','list']` and project B's `['b','runs','list']` are simply
 * different entries, and a scoped invalidation (`queryKeys.runs.all` under scope A) can only
 * ever reach A's data. Call sites are unchanged — they keep writing `queryKeys.runs.list()`.
 */
export const queryKeys = {
  secrets: {
    allFor: (projectId: string) => ['secrets', projectId] as const,
    list: () => ['secrets', queryScope()] as const,
  },
  e2e: {
    allFor: (projectId: string) => ['e2e', projectId] as const,
    status: () => ['e2e', queryScope()] as const,
  },
  tracker: {
    allFor: (projectId: string) => ['tracker', projectId] as const,
    all: () => ['tracker', queryScope()] as const,
    associationFor: (projectId: string) => ['tracker', projectId, 'association'] as const,
    association: () => ['tracker', queryScope(), 'association'] as const,
    candidates: (kind: TrackerKind, query = '') => ['tracker', queryScope(), 'candidates', kind, query] as const,
    connection: () => ['tracker', queryScope(), 'connection'] as const,
    items: (
      association: TrackerAssociation,
      params: { state: 'active' | 'all'; labels: readonly string[]; query?: string },
    ) => [
      'tracker', queryScope(), 'items', association.kind, association.source.id,
      association.source.webUrl, association.externalId, association.connectionId ?? null, params.state, [...params.labels], params.query ?? '',
    ] as const,
    detail: (association: TrackerAssociation, id: string) => [
      'tracker', queryScope(), 'detail', association.kind, association.source.id,
      association.source.webUrl, association.externalId, association.connectionId ?? null, id,
    ] as const,
  },
  get health() {
    return [queryScope(), 'health'] as const
  },
  runs: {
    get all() {
      return [queryScope(), 'runs'] as const
    },
    list: () => [queryScope(), 'runs', 'list'] as const,
    detail: (id: string) => [queryScope(), 'runs', 'detail', id] as const,
    diff: (id: string) => [queryScope(), 'runs', 'diff', id] as const,
    changes: (id: string) => [queryScope(), 'runs', 'changes', id] as const,
    gitStatus: (id: string) => [queryScope(), 'runs', 'git-status', id] as const,
    file: (id: string, path: string) => [queryScope(), 'runs', 'files', id, path] as const,
    /** Under `runs`, so the reconnect reconcile (`runs.all`) refetches it too. */
    artifacts: (id: string) => [queryScope(), 'runs', 'artifacts', id] as const,
    /** The newest impact run per subject (`pr:<n>` / `spec:<path>`), under `runs` for the same
     *  reconnect reconcile; the `artifacts` SSE frame patches it in place. */
    impactSubject: (subjectKey: string) => [queryScope(), 'runs', 'impact-subject', subjectKey] as const,
    get impactSubjects() {
      return [queryScope(), 'runs', 'impact-subject'] as const
    },
    /** The project Assets page; the `artifacts` SSE frame invalidates it (global-events.tsx). */
    get projectAssets() {
      return [queryScope(), 'runs', 'project-assets'] as const
    },
    /** Keyed by `updatedAt`: a rewritten file is a new key, so the SSE listing alone refreshes it. */
    artifactText: (id: string, name: string, updatedAt: string) =>
      [queryScope(), 'runs', 'artifact-text', id, name, updatedAt] as const,
    handoff: (id: string) => [queryScope(), 'runs', 'handoff', id] as const,
    /** Unsent drafts for one task (#939). Read once per visit and never refetched in the
     *  background — see `useRunDrafts`. */
    drafts: (id: string) => [queryScope(), 'runs', 'drafts', id] as const,
    commits: (id: string) => [queryScope(), 'runs', 'commits', id] as const,
    tree: (id: string) => [queryScope(), 'runs', 'tree', id] as const,
    commit: (id: string, sha: string) => [queryScope(), 'runs', 'commit', id, sha] as const,
  },
  groups: {
    detail: (groupId: string) => [queryScope(), 'groups', groupId] as const,
  },
  get todos() {
    return [queryScope(), 'todos'] as const
  },
  get workflows() {
    return [queryScope(), 'workflows'] as const
  },
  get workflowNodes() {
    return [queryScope(), 'workflow-nodes'] as const
  },
  get skills() {
    return [queryScope(), 'skills'] as const
  },
  get skillsReady() {
    return [queryScope(), 'skills', 'ready'] as const
  },
  /** Children of `skills`: the "Import skills" panel's opt-in catalog. Sharing the `skills`
   *  prefix means a refresh that invalidates the catalog re-reads the importable list too. */
  get importableSkills() {
    return [queryScope(), 'skills', 'importable'] as const
  },
  get importableSkillsReady() {
    return [queryScope(), 'skills', 'importable', 'ready'] as const
  },
  get launchKey() {
    return [queryScope(), 'launch-key'] as const
  },
  get repo() {
    return [queryScope(), 'repo'] as const
  },
  /** Children of `repo` on purpose: invalidating `queryKeys.repo` (a branch switch, a new
   *  commit) prefix-matches the working-tree diff and every cached commit diff too. */
  get repoChanges() {
    return [queryScope(), 'repo', 'changes'] as const
  },
  repoCommit: (sha: string) => [queryScope(), 'repo', 'commit', sha] as const,
  /** Under `repo`, so a branch switch or a pull refreshes ahead/behind with everything else. */
  get repoSync() {
    return [queryScope(), 'repo', 'sync'] as const
  },
  /** The Files sub-tab's path index (#1279) — also under `repo`, so a branch switch invalidates
   *  the tree along with the diff. */
  get repoTree() {
    return [queryScope(), 'repo', 'tree'] as const
  },
  repoFile: (path: string) => [queryScope(), 'repo', 'file', path] as const,
  get uiState() {
    return [queryScope(), 'ui-state'] as const
  },
  /** The Settings → Agents knobs (`GET /api/config`, R6 1.5). */
  get config() {
    return [queryScope(), 'config'] as const
  },
  get agentConfig() {
    return [queryScope(), 'agent-config'] as const
  },
  agentConfigFile: (id: string) => [queryScope(), 'agent-config', 'file', id] as const,
  /** The worktree management panel (`GET /api/worktrees`, #483). */
  get worktrees() {
    return [queryScope(), 'worktrees'] as const
  },
  github: (params: { limit?: number } = {}) => [queryScope(), 'github', params.limit ?? null] as const,
  githubPages: (limit = 50) => [queryScope(), 'github', 'pages', limit] as const,
  /** Lazy PR checks glyphs (`GET /api/github/checks`, #664), keyed by the sorted PR numbers so the
   *  same visible window de-dupes to one cache entry. */
  githubChecks: (prNumbers: readonly number[]) =>
    [queryScope(), 'github', 'checks', [...prNumbers].sort((a, b) => a - b).join(',')] as const,
  /** Cross-state search (`GET /api/github/search`, #730), keyed by kind + the exact query so each
   *  distinct search caches on its own and re-typing a previous query is instant. */
  githubSearch: (kind: 'issue' | 'pr', query: string) =>
    [queryScope(), 'github', 'search', kind, query] as const,
  /** Batched PR/issue chip status. Led by the EXPLICIT project rather than `queryScope()` —
   *  the global Tasks page asks about several projects at once, and two of them may each have a
   *  PR #42. Keyed by the sorted numbers, so the same window de-dupes to one cache entry. */
  githubRefStatus: (projectId: string, prNumbers: readonly number[], issueNumbers: readonly number[]) =>
    [
      projectId,
      'github',
      'ref-status',
      [...prNumbers].sort((a, b) => a - b).join(','),
      [...issueNumbers].sort((a, b) => a - b).join(','),
    ] as const,
  githubComments: (kind: 'issue' | 'pr', number: number) =>
    [queryScope(), 'github', 'comments', kind, number] as const,
  githubMergeState: (number: number) => [queryScope(), 'github', 'merge-state', number] as const,
  get openTargets() {
    return [queryScope(), 'open-targets'] as const
  },
}
