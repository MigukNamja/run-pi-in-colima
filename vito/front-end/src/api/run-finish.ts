import type { ContinueResponse, CreatePrResponse, AdoptPrResponse, DeleteRunResponse, FinishResponse, LandResponse, AttachmentEntry, PatchRunInput, Runner, RunRecord } from '@open-mercato/cezar-api-client'
import { queryScope } from '@open-mercato/cezar-api-client'
import { ApiError } from './errors'
import { runPath } from './helpers'
import { cez, unwrap } from './transport'

/** Close a waiting session gracefully — the run completes as done. 409 when nothing is open. */
export async function landRun(id: string): Promise<LandResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].land.$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
    }),
    runPath(id, '/land'),
  )
}

export async function finishRun(id: string): Promise<FinishResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].finish.$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
    }),
    runPath(id, '/finish'),
  )
}

/** The follow-up composer's optional overrides for a Continue (#401): pick which backend, model
 *  and agent account handle the reopened session. Omitted fields keep the run's current
 *  backend/model/account. `text`/`images` are the prompt the reopened session starts on — omitted,
 *  the engine opens with its plain "Continue.". */
export interface ContinueOptions {
  text?: string
  images?: AttachmentEntry[]
  runner?: Runner
  model?: string
  /** Codex effort for the reopened session; `''` returns to the native default, omission keeps the run's choice. */
  reasoningEffort?: string
  /** Which login of that agent reopens it (spec 2026-07-29-agent-profiles). Switching account
   *  starts a fresh session server-side — a session id lives inside ONE account's config dir. */
  agentProfile?: string
  /** One per Continue, reused by its retries: a key that already landed is not continued again. */
  idempotencyKey?: string
  /** Sent from an ask card: the reopened session answers that card (Questions inbox spec). */
  askRequestId?: string
}

/** Reopen a finished run's session. 409 (with the reason) when it cannot be resumed. An optional
 *  runner/model/effort override lets the follow-up choose the engine; omission preserves continuity. */
export async function continueRun(id: string, opts: ContinueOptions = {}): Promise<ContinueResponse> {
  const body = {
    ...(opts.text !== undefined ? { text: opts.text } : {}),
    ...(opts.images !== undefined ? { images: opts.images } : {}),
    ...(opts.runner !== undefined ? { runner: opts.runner } : {}),
    ...(opts.model !== undefined ? { model: opts.model } : {}),
    ...(opts.reasoningEffort !== undefined ? { reasoningEffort: opts.reasoningEffort } : {}),
    ...(opts.agentProfile !== undefined ? { agentProfile: opts.agentProfile } : {}),
    ...(opts.idempotencyKey !== undefined ? { idempotencyKey: opts.idempotencyKey } : {}),
    ...(opts.askRequestId !== undefined ? { askRequestId: opts.askRequestId } : {}),
  }
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].continue.$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
      json: body,
    }),
    runPath(id, '/continue'),
  )
}

/** The same reopen by EXPLICIT project — see `archiveProjectRun`. */
export async function continueProjectRun(
  projectId: string,
  id: string,
  opts: ContinueOptions = {},
): Promise<ContinueResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].continue.$post({
      param: { projectId, id: encodeURIComponent(id) },
      json: {
        ...(opts.text !== undefined ? { text: opts.text } : {}),
        ...(opts.images !== undefined ? { images: opts.images } : {}),
        ...(opts.runner !== undefined ? { runner: opts.runner } : {}),
        ...(opts.model !== undefined ? { model: opts.model } : {}),
        ...(opts.agentProfile !== undefined ? { agentProfile: opts.agentProfile } : {}),
        ...(opts.idempotencyKey !== undefined ? { idempotencyKey: opts.idempotencyKey } : {}),
        ...(opts.askRequestId !== undefined ? { askRequestId: opts.askRequestId } : {}),
      },
    }),
    runPath(id, '/continue'),
  )
}

const PR_RETRY_DELAY_MS = 1_000

/** Open the run's PR (spec 009): push the branch, `gh pr create`; the run completes as done with
 *  the PR badge. Draft unless `draft: false` — the review gate's Draft PR omits it, the run
 *  header's Create PR asks for a ready one. On 409 the ApiError's `manual` carries the
 *  `git merge <branch>` fallback to show copyable.
 *
 *  A publish runs push + `gh pr create` for up to minutes, so a lost response (status 0) says
 *  nothing about the PR: ask once more — the server joins a publish still running and adopts a
 *  PR the first one opened (telemetry 9119d21a). */
export async function createRunPr(id: string, opts: { draft?: boolean } = {}): Promise<CreatePrResponse> {
  const projectId = queryScope()
  const post = async () =>
    unwrap(
      await cez.api.v1.p[':projectId'].runs[':id'].pr.$post({
        param: { projectId, id: encodeURIComponent(id) },
        json: opts,
      }),
      runPath(id, '/pr'),
    )
  try {
    return await post()
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 0) throw error
    await new Promise((resolve) => setTimeout(resolve, PR_RETRY_DELAY_MS))
    try {
      return await post()
    } catch (retry) {
      throw retry instanceof ApiError && retry.status === 0 ? error : retry
    }
  }
}

/** Record the PR the run's agent opened, found on the forge by the run's branch. */
export async function adoptRunPr(id: string): Promise<AdoptPrResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].pr.adopt.$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
    }),
    runPath(id, '/pr/adopt'),
  )
}

/** Rename a run (#389): the edit becomes the display title and wins over any auto-summary. */
export async function patchRun(id: string, patch: PatchRunInput): Promise<RunRecord> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].$patch({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
      json: patch,
    }),
    runPath(id),
  )
}

/** Deletes the run, its transcript, its worktree and its branch. 409 while it is still active. */
export async function deleteRun(id: string): Promise<DeleteRunResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].$delete({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
    }),
    runPath(id),
  )
}
