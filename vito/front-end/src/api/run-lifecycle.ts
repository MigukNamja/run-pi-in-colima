import type { TaskActionSurface } from '@open-mercato/cezar-api-client'
import type { ArchiveFinishedResponse, MarkAllReadResponse, CancelAutoResumeResponse, CancelResponse, CreateRunInput, CreateRunResponse, StartNowResponse, RunRecord } from '@open-mercato/cezar-api-client'
import { queryScope } from '@open-mercato/cezar-api-client'
import { runPath } from './helpers'
import { cez, unwrap } from './transport'

/** ×1 answers the run record; ×2/×3 answers `{ runs }` — narrow on `'runs' in result`. */
export async function createRun(input: CreateRunInput): Promise<CreateRunResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs.$post({ param: { projectId: queryScope() }, json: input }),
    '/runs',
  )
}

export async function cancelRun(id: string): Promise<CancelResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].cancel.$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
      json: {},
    }),
    runPath(id, '/cancel'),
  )
}

/**
 * "Run First": move a queued task to the front of its queue so it takes the first free slot
 * (never past a cap). Answers the updated record; a run that is no longer queued is a 409.
 */
export async function promoteRun(id: string): Promise<RunRecord> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].promote.$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
    }),
    runPath(id, '/promote'),
  )
}

/** "Start now": run a queued task over the `maxParallel` cap. 409 when it is no longer queued. */
export async function startRunNow(id: string): Promise<StartNowResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id']['start-now'].$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
    }),
    runPath(id, '/start-now'),
  )
}

/** Archives by default; pass `false` to bring a run back into the live list. */
export async function archiveRun(id: string, archived = true, surface?: TaskActionSurface): Promise<RunRecord> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].archive.$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
      json: { archived, ...(surface ? { surface } : {}) },
    }),
    runPath(id, '/archive'),
  )
}

/** Pins by default; pass `false` to drop the task back into its ordinary bucket (#935). */
export async function pinRun(id: string, pinned = true, surface?: TaskActionSurface): Promise<RunRecord> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].pin.$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
      json: { pinned, ...(surface ? { surface } : {}) },
    }),
    runPath(id, '/pin'),
  )
}

/**
 * The same pin by EXPLICIT project — the twin of `archiveProjectRun` below, and needed for the
 * same reason one step closer to home: the multi-project sidebar paints a quick-list per
 * REGISTERED project, so a pin toggle on another project's row would otherwise be sent with the
 * scope of whichever project the URL happens to name.
 */
export async function pinProjectRun(
  projectId: string,
  id: string,
  pinned = true,
  surface?: TaskActionSurface,
): Promise<RunRecord> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].pin.$post({
      param: { projectId, id: encodeURIComponent(id) },
      json: { pinned, ...(surface ? { surface } : {}) },
    }),
    runPath(id, '/pin'),
  )
}

/**
 * The same route by EXPLICIT project — the twin of `getProjectRuns`, and for the same reason:
 * the global Tasks page stands outside every `/p/:projectId`, so `queryScope()` would send the
 * BOOT project's id for a row that belongs to another project, and the archive would either 404
 * or (with a colliding id) land on the wrong task. Every caller that is already standing in the
 * run's own project keeps using `archiveRun`.
 */
export async function archiveProjectRun(
  projectId: string,
  id: string,
  archived = true,
  surface?: TaskActionSurface,
): Promise<RunRecord> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].archive.$post({
      param: { projectId, id: encodeURIComponent(id) },
      json: { archived, ...(surface ? { surface } : {}) },
    }),
    runPath(id, '/archive'),
  )
}

/**
 * The read receipt by EXPLICIT project — the twin of `archiveProjectRun`, and for the same
 * reason: the global Tasks page stands outside every `/p/:projectId`, so `queryScope()` would
 * stamp the receipt on the boot project. `read: false` is the inverse route (#775).
 */
export async function setProjectRunRead(
  projectId: string,
  id: string,
  read: boolean,
): Promise<RunRecord> {
  const route = read ? 'read' : 'unread'
  return unwrap(
    await (read
      ? cez.api.v1.p[':projectId'].runs[':id'].read.$post({
          param: { projectId, id: encodeURIComponent(id) },
        })
      : cez.api.v1.p[':projectId'].runs[':id'].unread.$post({
          param: { projectId, id: encodeURIComponent(id) },
        })),
    runPath(id, `/${route}`),
  )
}

/** Stop THIS task from resuming itself after a usage limit (spec
 *  2026-08-03-auto-resume-after-usage-limit) — the per-task twin of the workspace setting.
 *  Idempotent: a task with nothing scheduled answers the same way. */
export async function cancelAutoResume(id: string): Promise<CancelAutoResumeResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id']['auto-resume'].$delete({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
    }),
    runPath(id, '/auto-resume'),
  )
}

/** Sweep every finished (done/failed/cancelled) active run into the archive in one call —
 *  the Tasks header's "Archive finished" button. */
export async function archiveFinished(): Promise<ArchiveFinishedResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs['archive-finished'].$post({
      param: { projectId: queryScope() },
    }),
    '/runs/archive-finished',
  )
}

/** Read receipt (#unread-done-items): opening a task's thread marks it read. Bodyless —
 *  the server stamps `seenAt = now` and answers with the updated record. */
export async function markRunSeen(id: string): Promise<RunRecord> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].read.$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
    }),
    runPath(id, '/read'),
  )
}

/** Put a finished task back to unread (#775): the inverse of `markRunSeen`. Bodyless — the
 *  server CLEARS `seenAt` (an absent receipt is what every reader already treats as unread)
 *  and answers with the updated record. */
export async function markRunUnseen(id: string): Promise<RunRecord> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].unread.$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
    }),
    runPath(id, '/unread'),
  )
}

/** "Mark all read": stamp every currently-unread finished run in one call. */
export async function markAllRunsSeen(): Promise<MarkAllReadResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs['read-all'].$post({
      param: { projectId: queryScope() },
    }),
    '/runs/read-all',
  )
}
