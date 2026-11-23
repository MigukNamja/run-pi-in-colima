import type { GithubComment, GithubCommentsData, GithubData, GithubItem, ProviderStatusResponse, Skill, WorkflowsResponse } from '@open-mercato/cezar-api-client'

export const ISSUE_142: GithubItem = {
  kind: 'issue',
  number: 142,
  title: 'Login form drops session on refresh',
  author: 'ada',
  createdAt: '2026-07-09T08:00:00.000Z',
  labels: ['bug', 'auth'],
  body: 'Repro: log in, hit reload — you land back on /login.',
  url: 'https://github.com/acme/demo/issues/142',
  comments: 3,
}

export const ISSUE_139: GithubItem = {
  kind: 'issue',
  number: 139,
  title: 'Add --json flag to the CLI',
  author: 'lin',
  createdAt: '2026-07-08T08:00:00.000Z',
  labels: [],
  body: '',
  url: 'https://github.com/acme/demo/issues/139',
  comments: 0,
}

export const PR_137: GithubItem = {
  kind: 'pr',
  number: 137,
  title: 'Stream tokens over SSE',
  author: 'grace',
  createdAt: '2026-07-11T08:00:00.000Z',
  labels: ['perf'],
  body: 'Replaces polling with a single SSE stream.',
  url: 'https://github.com/acme/demo/pull/137',
  comments: 1,
  additions: 120,
  deletions: 30,
  checks: 'failing',
}

export const GITHUB: GithubData = {
  available: true,
  repo: 'acme/demo',
  syncedAt: '2026-07-15T08:00:00.000Z',
  issues: [ISSUE_142, ISSUE_139],
  prs: [PR_137],
}

export const COMMENT_TEXT: GithubComment = {
  id: 1,
  author: 'maya',
  avatarUrl: 'https://avatars.githubusercontent.com/u/1?v=4',
  createdAt: '2026-07-12T08:00:00.000Z',
  body: 'Confirmed on my end too — nice catch.',
  kind: 'comment',
  url: 'https://github.com/acme/demo/issues/142#issuecomment-1',
}

export const COMMENT_IMAGE: GithubComment = {
  id: 2,
  author: 'noAvatar',
  createdAt: '2026-07-12T09:00:00.000Z',
  body: 'Screenshot:\n\n![shot](https://example.com/shot.png)',
  kind: 'comment',
  url: 'https://github.com/acme/demo/issues/142#issuecomment-2',
}

export const REVIEW_CHANGES: GithubComment = {
  id: 3,
  author: 'rev',
  avatarUrl: 'https://avatars.githubusercontent.com/u/3?v=4',
  createdAt: '2026-07-12T10:00:00.000Z',
  body: 'Please add a test.',
  kind: 'review',
  reviewState: 'changes_requested',
  url: 'https://github.com/acme/demo/pull/137#pullrequestreview-3',
}

export const THREAD: GithubCommentsData = { available: true, comments: [COMMENT_TEXT, COMMENT_IMAGE] }

export const WORKFLOWS: WorkflowsResponse = {
  workflows: [
    { name: 'quick-task', description: 'one step', steps: [], source: 'built-in', capabilities: { push: true, openPr: true, postToGithub: true } },
    { name: 'ship-it', description: 'plan, build, review', steps: [], source: 'file', capabilities: { push: true, openPr: true, postToGithub: true } },
  ],
  issues: [],
}

export const SKILLS: Skill[] = [
  { name: 'g-review', description: 'global review', body: '', path: '/g/g-review.md', source: 'global' },
  { name: 'om-fix', description: 'project fixer', body: '', path: '/p/om-fix.md', source: 'ai' },
  { name: 'team-x', description: 'team skill', body: '', path: '/t/team-x.md', source: 'team' },
]

export const PROVIDERS_CONNECTED: ProviderStatusResponse = {
  providers: [
    { provider: 'claude', status: 'connected', enabled: true },
    { provider: 'codex', status: 'not-installed', enabled: true },
    { provider: 'opencode', status: 'not-installed', enabled: true },
    { provider: 'cursor', status: 'not-installed', enabled: true },
        ],
}

export const PROVIDERS_MULTI: ProviderStatusResponse = {
  providers: [
    { provider: 'claude', status: 'connected', enabled: true },
    { provider: 'codex', status: 'connected', enabled: true },
    { provider: 'opencode', status: 'disconnected', enabled: true },
    { provider: 'cursor', status: 'connected', enabled: true },
        ],
}

export const PROVIDERS_NONE: ProviderStatusResponse = {
  providers: [
    { provider: 'claude', status: 'disconnected', enabled: true },
    { provider: 'codex', status: 'unknown', enabled: true },
    { provider: 'opencode', status: 'not-installed', enabled: true },
    { provider: 'cursor', status: 'disconnected', enabled: true },
        ],
}

export interface SentRequest {
  path: string
  method: string
  body: unknown
}
