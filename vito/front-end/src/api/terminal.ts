import type { z } from 'zod'
import type { lifecycleListResponseSchema, lifecycleDetailResponseSchema, lifecycleOperationResponseSchema, lifecyclePreviewInputSchema, lifecycleListQuerySchema, LifecycleOutputResponse, LifecyclePreviewResponse, LifecycleActionInput, StartLifecycleRemovalInput } from '@open-mercato/cezar-api-client'
import type { DetectedUrlsResponse, DiscoveredCommandsResponse, TerminalCreateInput, TerminalOutput, TerminalSession, TerminalState } from '@open-mercato/cezar-api-client'
import { queryScope } from '@open-mercato/cezar-api-client'
import { type ReadOptions } from './errors'
import { init, runPath } from './helpers'
import { cez, unwrap } from './transport'

/** Worktree lifecycle reads/actions share the existing scope and authenticated transport. */
export async function getWorktreeLifecycle(query: z.output<typeof lifecycleListQuerySchema> = { limit: 50 }, opts?: ReadOptions): Promise<z.infer<typeof lifecycleListResponseSchema>> {
  return unwrap(await cez.api.v1.p[':projectId']['worktree-lifecycle'].$get({
    param: { projectId: queryScope() },
    query: { cursor: query.cursor, limit: query.limit, attentionOnly: query.attentionOnly === undefined ? undefined : query.attentionOnly ? 'true' : 'false' },
  }, init(opts)), '/worktree-lifecycle')
}

export async function getWorktreeLifecycleDetail(worktreeId: string, opts?: ReadOptions): Promise<z.infer<typeof lifecycleDetailResponseSchema>> {
  return unwrap(await cez.api.v1.p[':projectId']['worktree-lifecycle'][':worktreeId'].$get({ param: { projectId: queryScope(), worktreeId } }, init(opts)), '/worktree-lifecycle')
}

export async function getLifecycleOperation(operationId: string, opts?: ReadOptions): Promise<z.infer<typeof lifecycleOperationResponseSchema>> {
  return unwrap(await cez.api.v1.p[':projectId']['worktree-lifecycle'].operations[':operationId'].$get({ param: { projectId: queryScope(), operationId } }, init(opts)), '/worktree-lifecycle/operations')
}

export async function getLifecycleOutput(operationId: string, afterSeq = 0, opts?: ReadOptions): Promise<LifecycleOutputResponse> {
  return unwrap(await cez.api.v1.p[':projectId']['worktree-lifecycle'].operations[':operationId'].output.$get({ param: { projectId: queryScope(), operationId }, query: { afterSeq, limit: 100 } }, init(opts)), '/worktree-lifecycle/operations/output')
}

export async function startLifecycleRemoval(input: StartLifecycleRemovalInput, projectScope = queryScope()): Promise<z.infer<typeof lifecycleOperationResponseSchema>> {
  return unwrap(await cez.api.v1.p[':projectId']['worktree-lifecycle'].operations.$post({ param: { projectId: projectScope }, json: input }), '/worktree-lifecycle/operations')
}

export async function actOnLifecycleOperation(operationId: string, input: LifecycleActionInput): Promise<z.infer<typeof lifecycleOperationResponseSchema>> {
  return unwrap(await cez.api.v1.p[':projectId']['worktree-lifecycle'].operations[':operationId'].actions.$post({ param: { projectId: queryScope(), operationId }, json: input }), '/worktree-lifecycle/operations/actions')
}

export async function previewLifecycleCommand(input: z.infer<typeof lifecyclePreviewInputSchema>): Promise<LifecyclePreviewResponse> {
  return unwrap(await cez.api.v1.p[':projectId']['worktree-lifecycle'].preview.$post({ param: { projectId: queryScope() }, json: input }), '/worktree-lifecycle/preview')
}

/** Hand the session off to a real terminal (spec 003), in the run's worktree when it still
 *  exists. On 409 the ApiError's `command` carries the manual `cd … && <resume>` to copy. */

export async function getRunTerminal(id: string): Promise<TerminalState> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].terminal.$get({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
    }),
    runPath(id, '/terminal'),
  )
}

export async function createRunTerminal(id: string, body: TerminalCreateInput): Promise<TerminalSession> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].terminal.$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
      json: body,
    }),
    runPath(id, '/terminal'),
  )
}

export async function readRunTerminal(id: string, sessionId: string, cursor: number): Promise<TerminalOutput> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].terminal[':sessionId'].output.$get({
      param: { projectId: queryScope(), id: encodeURIComponent(id), sessionId },
      query: { cursor: String(cursor) },
    }),
    runPath(id, `/terminal/${sessionId}/output`),
  )
}

export async function writeRunTerminal(id: string, sessionId: string, data: string): Promise<void> {
  await unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].terminal[':sessionId'].input.$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id), sessionId },
      json: { data },
    }),
    runPath(id, `/terminal/${sessionId}/input`),
  )
}

export async function resizeRunTerminal(id: string, sessionId: string, cols: number, rows: number): Promise<void> {
  await unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].terminal[':sessionId'].resize.$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id), sessionId },
      json: { cols, rows },
    }),
    runPath(id, `/terminal/${sessionId}/resize`),
  )
}

export async function stopRunTerminal(id: string, sessionId: string): Promise<void> {
  await unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].terminal[':sessionId'].$delete({
      param: { projectId: queryScope(), id: encodeURIComponent(id), sessionId },
    }),
    runPath(id, `/terminal/${sessionId}`),
  )
}

/** Addresses this task's terminals printed, each probed for whether anything is listening
 *  (spec §7). Nothing is opened by reading this — that is the user's click. */
export async function getRunTerminalUrls(id: string): Promise<DetectedUrlsResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].terminal.urls.$get({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
    }),
    runPath(id, '/terminal/urls'),
  )
}

/** Commands the task's own project defines, each with the file it came from (spec §6). */
export async function getRunTerminalCommands(id: string): Promise<DiscoveredCommandsResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].terminal.commands.$get({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
    }),
    runPath(id, '/terminal/commands'),
  )
}
