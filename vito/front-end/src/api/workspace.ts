import { resolveApiUrl, workspaceBrandingLogoResponseSchema } from '@open-mercato/cezar-api-client'
import type { HostUsage, SetWorkspaceUiStateInput, UiState, WorkspaceConfigResponse, WorkspaceUiState } from '@open-mercato/cezar-api-client'
import { queryScope } from '@open-mercato/cezar-api-client'
import { ApiError, type ReadOptions, errorFor, parseJson } from './errors'
import { init } from './helpers'
import { cez, readBody, send, unwrap } from './transport'

/** Merges server-side (the stored object spread under the patch) and answers the merged state. */
export async function putUiState(patch: UiState, projectId = queryScope()): Promise<UiState> {
  return unwrap(
    await cez.api.v1.p[':projectId']['ui-state'].$put({
      param: { projectId },
      json: patch,
    }),
    '/ui-state',
  )
}

/** The cross-project GUI state (`~/.cezar/ui-state.json`, step 2.7). Workspace-level:
 *  `apiPath` never prefixes `/api/workspace/*`. */
export async function getWorkspaceUiState(opts?: ReadOptions): Promise<WorkspaceUiState> {
  return unwrap(await cez.api.v1.workspace['ui-state'].$get({}, init(opts)), '/workspace/ui-state')
}

/** Shallow top-level merge server-side, same as its per-repo twin — send whole top-level
 *  objects (`{ sidebar: {...} }`), never a nested leaf alone. Answers the merged state. */
export async function putWorkspaceUiState(
  patch: SetWorkspaceUiStateInput,
  opts: { keepalive?: boolean } = {},
): Promise<WorkspaceUiState> {
  return unwrap(
    await cez.api.v1.workspace['ui-state'].$put(
      { json: patch },
      { init: { keepalive: opts.keepalive } },
    ),
    '/workspace/ui-state',
  )
}

/**
 * The global settings slice of `~/.cezar/config.json` (step 2.7) — Settings → Resources, (step 4.4)
 * the checkout-root field, and the agent defaults.
 *
 * `agentDefaults` is materialized HERE rather than guarded at each read site, for the same reason
 * the agent-accounts collections are: during development the cockpit and the server can be
 * different versions (Vite serves this bundle while `dist/` or another process serves the API), and
 * an older server answering without the key crashed the accounts page on `.runner`. One boundary,
 * one place a missing key becomes the empty answer it means.
 */
export async function getWorkspaceConfig(opts?: ReadOptions): Promise<WorkspaceConfigResponse> {
  const answer = await unwrap(
    await cez.api.v1.workspace.config.$get({}, init(opts)),
    '/workspace/config',
  )
  return {
    ...answer,
    branding: answer.branding
      ? { ...answer.branding, logoUrl: answer.branding.logoUrl ? resolveApiUrl(answer.branding.logoUrl) : null }
      : { name: 'cezar', logoUrl: null },
    agentDefaults: answer.agentDefaults ?? {},
    orgSkillsRepos: answer.orgSkillsRepos ?? [],
    resources: {
      ...answer.resources,
      idleTimeoutMinutes: answer.resources.idleTimeoutMinutes === undefined
        ? 15
        : answer.resources.idleTimeoutMinutes,
    },
  }
}

/** Upload the workspace logo through the shared API boundary (base URL, credentials, and errors). */
export async function uploadWorkspaceBrandingLogo(file: File): Promise<string | null> {
  const form = new FormData()
  form.set('file', file)
  const response = await send('/workspace/branding-logo', { method: 'POST', body: form })
  const body = await readBody(response)
  if (!response.ok) throw errorFor(response.status, response.statusText, body)
  const parsed = parseJson(body)
  const result = workspaceBrandingLogoResponseSchema.safeParse(parsed)
  if (!result.success) throw new ApiError(response.status, 'the cezar server answered /workspace/branding-logo with an unexpected body')
  return result.data.logoUrl ? resolveApiUrl(result.data.logoUrl) : null
}

/** Remove the workspace logo through the shared API boundary. */
export async function deleteWorkspaceBrandingLogo(): Promise<string | null> {
  const response = await send('/workspace/branding-logo', { method: 'DELETE' })
  const body = await readBody(response)
  if (!response.ok) throw errorFor(response.status, response.statusText, body)
  const result = workspaceBrandingLogoResponseSchema.safeParse(parseJson(body))
  if (!result.success) throw new ApiError(response.status, 'the cezar server answered /workspace/branding-logo with an unexpected body')
  return result.data.logoUrl ? resolveApiUrl(result.data.logoUrl) : null
}

/**
 * Live host totals (spec `.ai/specs/2026-09-20-host-resource-telemetry.md`) — the REMOTE
 * cockpit's snapshot of the machine's CPU/memory/swap/load. A local cockpit reads the same
 * sample pushed over the `host` WS topic and never calls this; a remote one cannot open that
 * socket (browser WebSocket carries no proxy credentials), so it reads here instead, on mount
 * and on the existing visibility/reconnect reconcile.
 */
export async function getWorkspaceHostUsage(opts?: ReadOptions): Promise<HostUsage> {
  return unwrap(
    await cez.api.v1.workspace['host-usage'].$get({}, init(opts)),
    '/workspace/host-usage',
  )
}
