import type { ApiRun, RunHistoryContext, RunHistoryPage, RunsIndexResponse } from '@open-mercato/cezar-api-client'
import { queryScope, runHistoryContextSchema, runHistoryPageSchema } from '@open-mercato/cezar-api-client'
import { type ReadOptions } from './errors'
import { init, runPath } from './helpers'
import { cez, unwrap, unwrapValidated } from './transport'
import type { RunUserMessages } from '@open-mercato/cezar-api-client'
import { runUserMessagesSchema } from '@open-mercato/cezar-api-client'

/** The authoritative run list — sorted newest-first by the server. */
export async function getRuns(opts?: ReadOptions): Promise<ApiRun[]> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs.$get({ param: { projectId: queryScope() }, query: {} }, init(opts)),
    '/runs',
  )
}

/** One project's run list by EXPLICIT id (`GET /api/p/:projectId/runs`, step 3.3): the sidebar
 *  reads non-active projects' tasks, which the active-scope `send()` prefix cannot reach. An
 *  already-`/api/p/`-prefixed path passes through `apiPath` untouched, so this stays
 *  correct whatever scope is mounted. */
export async function getProjectRuns(projectId: string, opts?: ReadOptions): Promise<ApiRun[]> {
  return unwrap(await cez.api.v1.p[':projectId'].runs.$get({ param: { projectId }, query: {} }, init(opts)), '/runs')
}

/** The cross-project task index (`GET /api/v1/workspace/runs-index`) — what lets ⌘K find a task
 *  without knowing which project it lives in. Workspace-level like the registry, so it has no
 *  project-scoped spelling and never takes `queryScope()`. */
export async function getRunsIndex(opts?: ReadOptions): Promise<RunsIndexResponse> {
  return unwrap(await cez.api.v1.workspace['runs-index'].$get({}, init(opts)), '/workspace/runs-index')
}

export async function getRun(id: string, opts?: ReadOptions): Promise<ApiRun> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].$get(
      { param: { projectId: queryScope(), id: encodeURIComponent(id) } },
      init(opts),
    ),
    runPath(id),
  )
}

/**
 * The same read by EXPLICIT project — the twin of `getRun`, for the reason `archiveProjectRun`
 * spells out: the global Tasks page stands outside every `/p/:projectId`, so `queryScope()` would
 * name the BOOT project for a row that belongs to another one. It is also the only way that page
 * can learn a run's steps: its own index ships a deliberately slim entry (no `steps`, no
 * `runner`), and whether a finished task can be reopened is a question only the full record
 * answers.
 */
export async function getProjectRun(projectId: string, id: string, opts?: ReadOptions): Promise<ApiRun> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].$get(
      { param: { projectId, id: encodeURIComponent(id) } },
      init(opts),
    ),
    runPath(id),
  )
}

/** One reverse-paged history page. Validated (not merely cast) because `useRunHistory` iterates
 *  `events`: see `unwrapValidated`. */
export async function getRunHistory(
  id: string,
  cursor?: string,
  opts?: ReadOptions,
): Promise<RunHistoryPage> {
  return unwrapValidated(
    await cez.api.v1.p[':projectId'].runs[':id'].history.$get(
      {
        param: { projectId: queryScope(), id: encodeURIComponent(id) },
        query: { ...(cursor !== undefined ? { cursor } : {}) },
      },
      init(opts),
    ),
    `${runPath(id)}/history`,
    runHistoryPageSchema,
  )
}

/** The user's own messages in a run, for the "your messages" list (spec 2026-11-17-my-message-navigation). */
export async function getRunUserMessages(id: string, opts?: ReadOptions): Promise<RunUserMessages> {
  return unwrapValidated(
    await cez.api.v1.p[':projectId'].runs[':id']['user-messages'].$get(
      { param: { projectId: queryScope(), id: encodeURIComponent(id) } },
      init(opts),
    ),
    `${runPath(id)}/user-messages`,
    runUserMessagesSchema,
  )
}

/** The compact current-state context for a run. Validated for the same reason as the page above. */
export async function getRunHistoryContext(id: string, opts?: ReadOptions): Promise<RunHistoryContext> {
  return unwrapValidated(
    await cez.api.v1.p[':projectId'].runs[':id']['history-context'].$get(
      { param: { projectId: queryScope(), id: encodeURIComponent(id) } },
      init(opts),
    ),
    `${runPath(id)}/history-context`,
    runHistoryContextSchema,
  )
}
