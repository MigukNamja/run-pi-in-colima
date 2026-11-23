import type { GithubAssetResponse } from '@open-mercato/cezar-api-client'
import type { StartAppSet, StartAppState, WorkspaceLayouts, WorkspaceLayoutsResponse } from '@open-mercato/cezar-api-client'
import { queryScope } from '@open-mercato/cezar-api-client'
import { type ReadOptions } from './errors'
import { KEEPALIVE_BODY_MAX, init, runPath } from './helpers'
import { cez, unwrap } from './transport'
import type { DiscoveredCommandsResponse, TerminalCreateInput, TerminalOutput, TerminalSession, TerminalState } from '@open-mercato/cezar-api-client'


export async function getProjectTerminal(): Promise<TerminalState> {
  return unwrap(await cez.api.v1.p[':projectId'].terminal.$get({ param: { projectId: queryScope() } }), '/terminal')
}

export async function createProjectTerminal(body: TerminalCreateInput): Promise<TerminalSession> {
  return unwrap(
    await cez.api.v1.p[':projectId'].terminal.$post({ param: { projectId: queryScope() }, json: body }),
    '/terminal',
  )
}

export async function readProjectTerminal(sessionId: string, cursor: number): Promise<TerminalOutput> {
  return unwrap(
    await cez.api.v1.p[':projectId'].terminal[':sessionId'].output.$get({
      param: { projectId: queryScope(), sessionId },
      query: { cursor: String(cursor) },
    }),
    `/terminal/${sessionId}/output`,
  )
}

export async function writeProjectTerminal(sessionId: string, data: string): Promise<void> {
  await unwrap(
    await cez.api.v1.p[':projectId'].terminal[':sessionId'].input.$post({
      param: { projectId: queryScope(), sessionId },
      json: { data },
    }),
    `/terminal/${sessionId}/input`,
  )
}

export async function resizeProjectTerminal(sessionId: string, cols: number, rows: number): Promise<void> {
  await unwrap(
    await cez.api.v1.p[':projectId'].terminal[':sessionId'].resize.$post({
      param: { projectId: queryScope(), sessionId },
      json: { cols, rows },
    }),
    `/terminal/${sessionId}/resize`,
  )
}

export async function stopProjectTerminal(sessionId: string): Promise<void> {
  await unwrap(
    await cez.api.v1.p[':projectId'].terminal[':sessionId'].$delete({ param: { projectId: queryScope(), sessionId } }),
    `/terminal/${sessionId}`,
  )
}

/** Commands the project root defines, each with the file it came from. */
export async function getProjectTerminalCommands(): Promise<DiscoveredCommandsResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].terminal.commands.$get({ param: { projectId: queryScope() } }),
    '/terminal/commands',
  )
}

/** The project's start recipes, the team's and this user's (spec `2026-10-09-design-mode` §7c). */
export async function getStartApp(): Promise<StartAppState> {
  return unwrap(
    await cez.api.v1.p[':projectId']['start-app'].$get({ param: { projectId: queryScope() } }),
    '/start-app',
  )
}

/** Save or (with `recipe: null`) remove one scope's start recipe. */
export async function setStartApp(body: StartAppSet): Promise<StartAppState> {
  return unwrap(
    await cez.api.v1.p[':projectId']['start-app'].$put({ param: { projectId: queryScope() }, json: body }),
    '/start-app',
  )
}

/**
 * A task's saved workspace layouts, from the cezar that owns the task (spec
 * `.ai/specs/2026-10-07-task-workspace.md` §5.3). `layouts: null` means the task has never been
 * opened — distinct from an empty list, which is a workspace the user emptied on purpose.
 */
export async function getRunLayouts(id: string): Promise<WorkspaceLayoutsResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].layouts.$get({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
    }),
    runPath(id, '/layouts'),
  )
}

export async function putRunLayouts(
  id: string,
  body: WorkspaceLayouts,
  opts?: { keepalive?: boolean },
): Promise<WorkspaceLayoutsResponse> {
  const keepalive =
    opts?.keepalive === true && new TextEncoder().encode(JSON.stringify(body)).length <= KEEPALIVE_BODY_MAX
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].layouts.$put(
      {
        param: { projectId: queryScope(), id: encodeURIComponent(id) },
        json: body,
      },
      { init: { keepalive } },
    ),
    runPath(id, '/layouts'),
  )
}

export async function previewDeferredStart(body: import('@open-mercato/cezar-api-client').DeferredPreviewInput) {
  return unwrap(await cez.api.v1.p[':projectId']['deferred-start'].preview.$post({ param: { projectId: queryScope() }, json: body }), '/deferred-start/preview')
}

export async function createDeferredStart(body: import('@open-mercato/cezar-api-client').DeferredCreateInput) {
  return unwrap(await cez.api.v1.p[':projectId']['deferred-start'].$post({ param: { projectId: queryScope() }, json: body }), '/deferred-start')
}

export async function getDeferredStartOptions(body: import('@open-mercato/cezar-api-client').DeferredOptionsInput) {
  return unwrap(await cez.api.v1.p[':projectId']['deferred-start'].options.$post({ param: { projectId: queryScope() }, json: body }), '/deferred-start/options')
}

/** Image data goes through the same credentials, API base and project scope as the thread. */
export async function getGithubAsset(url: string, opts?: ReadOptions, projectScope = queryScope()): Promise<GithubAssetResponse> {
  return unwrap(await cez.api.v1.p[':projectId'].github.asset.$post({
    param: { projectId: projectScope }, json: { url },
  }, init(opts)), '/github/asset')
}
