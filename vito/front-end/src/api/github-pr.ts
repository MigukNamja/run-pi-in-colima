import type { GithubChecksData, GithubSearchData, GithubRefStatusData, GithubCommentsData, GithubMergeMethod, GithubMergeResponse, GithubPrMergeStateResponse, GithubPrChangesData } from '@open-mercato/cezar-api-client'
import { queryScope } from '@open-mercato/cezar-api-client'
import { type ReadOptions } from './errors'
import { init } from './helpers'
import { cez, unwrap } from './transport'

/** Lazy PR checks glyphs for on-screen rows (#664). The list call no longer ships
 *  `statusCheckRollup`; this fills the glyph in per visible PR. Degrades to
 *  `{ available: false, reason }` server-side — a missing glyph, never an ApiError. */
export async function getGithubChecks(
  prNumbers: number[],
  opts?: ReadOptions,
): Promise<GithubChecksData> {
  return unwrap(
    await cez.api.v1.p[':projectId'].github.checks.$get(
      { param: { projectId: queryScope() }, query: { prs: prNumbers.join(',') } },
      init(opts),
    ),
    '/github/checks',
  )
}

/** Search issues/PRs in ANY state (#730). `getGithub` lists the open set only, so the tab's
 *  in-memory filter cannot reach a closed or merged item — this is the fallback it calls when the
 *  local filter comes up empty. Degrades to `{ available: false, reason }` server-side. */
export async function getGithubSearch(
  kind: 'issue' | 'pr',
  query: string,
  params: { limit?: number } = {},
  opts?: ReadOptions,
): Promise<GithubSearchData> {
  return unwrap(
    await cez.api.v1.p[':projectId'].github.search.$get(
      {
        param: { projectId: queryScope() },
        query: { kind, q: query, limit: params.limit },
      },
      init(opts),
    ),
    '/github/search',
  )
}

/**
 * Batched status for the PR/issue chips on screen. Takes its project EXPLICITLY, like
 * `getProjectRuns` and `archiveProjectRun` and for the same reason: the global Tasks page stands
 * outside every `/p/:projectId`, and its rows belong to different projects — `queryScope()` would
 * ask the boot project about another project's PR number and get a confident wrong answer.
 * Callers standing in one project pass their own id.
 *
 * Degrades to `{ available: false, reason }` server-side; an absent number is "nothing known",
 * which the chip renders exactly as it did before statuses existed.
 */
export async function getGithubRefStatus(
  projectId: string,
  refs: { prs?: readonly number[]; issues?: readonly number[] },
  opts?: ReadOptions,
): Promise<GithubRefStatusData> {
  return unwrap(
    await cez.api.v1.p[':projectId'].github['ref-status'].$get(
      {
        param: { projectId },
        query: {
          ...(refs.prs?.length ? { prs: refs.prs.join(',') } : {}),
          ...(refs.issues?.length ? { issues: refs.issues.join(',') } : {}),
        },
      },
      init(opts),
    ),
    '/github/ref-status',
  )
}

/** The full comment thread for one issue/PR (#499). Degrades to `{ available: false, reason }`
 *  server-side — an unreachable thread is a one-line hint in the detail view, not an ApiError. */
export async function getGithubComments(
  kind: 'issue' | 'pr',
  number: number,
  params: { refresh?: boolean } = {},
  opts?: ReadOptions,
): Promise<GithubCommentsData> {
  return unwrap(
    await cez.api.v1.p[':projectId'].github.comments[':kind'][':number'].$get(
      {
        param: { projectId: queryScope(), kind, number: String(number) },
        query: { refresh: params.refresh ? '1' : undefined },
      },
      init(opts),
    ),
    `/github/comments/${kind}/${number}`,
  )
}

export async function getGithubPrMergeState(
  number: number,
  params: { refresh?: boolean } = {},
  opts?: ReadOptions,
): Promise<GithubPrMergeStateResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].github.prs[':number']['merge-state'].$get(
      {
        param: { projectId: queryScope(), number: String(number) },
        query: { refresh: params.refresh ? '1' : undefined },
      },
      init(opts),
    ),
    `/github/prs/${number}/merge-state`,
  )
}

export async function mergeGithubPr(
  number: number,
  input: { method: GithubMergeMethod; expectedHeadSha: string; overrideRules?: boolean },
): Promise<GithubMergeResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].github.prs[':number'].merge.$post({
      param: { projectId: queryScope(), number: String(number) },
      json: input,
    }),
    '/github/prs/:number/merge',
  )
}

export async function getGithubPrChanges(
  number: number,
  params: { refresh?: boolean } = {},
  opts?: ReadOptions,
): Promise<GithubPrChangesData> {
  return unwrap(
    await cez.api.v1.p[':projectId'].github.prs[':number'].changes.$get(
      {
        param: { projectId: queryScope(), number: String(number) },
        query: { refresh: params.refresh ? '1' : undefined },
      },
      init(opts),
    ),
    `/github/prs/${number}/changes`,
  )
}
