import type { AgentAccountDetailsResponse, AgentAccountStatusResponse, AgentProfileResponse, AgentProfileSelectionsResponse, AgentProfilesResponse, CreateAgentProfileInput, OpenAgentAccountFileInput, OpenAgentAccountFileResponse, RemoveAgentProfileResponse, SelectAgentProfileInput, UpdateAgentProfileInput, AgentFallbackPolicy, GetAgentFallbackPolicyQuery, PutAgentFallbackPolicy } from '@open-mercato/cezar-api-client'
import { type ReadOptions } from './errors'
import { init } from './helpers'
import { cez, unwrap } from './transport'

/**
 * Every agent account on this machine (spec 2026-07-29-agent-profiles) — the discovered defaults
 * plus any extra config dirs. Workspace-level, so never scope-prefixed. Hosted mode answers
 * `{editable: false, profiles: [], …}` rather than leaking host paths.
 *
 * The collections are filled in HERE rather than guarded at each of the ~5 read sites. During
 * development the cockpit and the server can be different versions (Vite serves this bundle while
 * `dist/` or another process serves the API), and an older server answering without `files` or
 * `selections` crashed the accounts pane on `.map` of undefined. Normalizing at the boundary — the
 * job this module already does for provider status — means every consumer can trust the shape, and
 * the next additive field is one line here instead of a hunt for missing `??`s.
 */
export async function getAgentProfiles(opts?: ReadOptions): Promise<AgentProfilesResponse> {
  const answer = await unwrap(
    await cez.api.v1.workspace['agent-profiles'].$get({}, init(opts)),
    '/workspace/agent-profiles',
  )
  return {
    ...answer,
    profileCapableProviders: answer.profileCapableProviders ?? [],
    selections: answer.selections ?? {},
    defaults: answer.defaults ?? {},
    profiles: ((answer.profiles ?? []) as AgentProfilesResponse['profiles']).map((profile) => ({ ...profile, files: profile.files ?? [] })),
  }
}

export async function getAgentFallbackPolicy(input: GetAgentFallbackPolicyQuery, opts?: ReadOptions): Promise<AgentFallbackPolicy> {
  return unwrap(
    await cez.api.v1.workspace['agent-profiles']['fallback-policy'].$get({ query: input }, init(opts)),
    '/workspace/agent-profiles/fallback-policy',
  )
}

export async function putAgentFallbackPolicy(input: PutAgentFallbackPolicy, opts?: ReadOptions): Promise<AgentFallbackPolicy> {
  return unwrap(
    await cez.api.v1.workspace['agent-profiles']['fallback-policy'].$put({ json: input }, init(opts)),
    '/workspace/agent-profiles/fallback-policy',
  )
}

/** Register an extra config dir as an account. The id is allocated server-side from the label. */
export async function createAgentProfile(
  input: CreateAgentProfileInput,
): Promise<AgentProfileResponse> {
  return unwrap(
    await cez.api.v1.workspace['agent-profiles'].$post({ json: input }),
    '/workspace/agent-profiles',
  )
}

/** One account's auth state, probed for real (spec 2026-07-29-agent-profiles). Off the listing on
 *  purpose: a probe shells out to an agent CLI, so the pane paints first and fills rows in as these
 *  land. `refresh` drops the server's cached answer for this account and re-probes. */
export async function getAgentAccountStatus(
  routeId: string,
  opts?: ReadOptions & { refresh?: boolean; recheck?: boolean },
): Promise<AgentAccountStatusResponse> {
  return unwrap(
    await cez.api.v1.workspace['agent-profiles'][':id'].status.$get(
      {
        param: { id: encodeURIComponent(routeId) },
        query: {
          ...(opts?.refresh || opts?.recheck ? { refresh: '1' } : {}),
          ...(opts?.recheck ? { recheck: '1' } : {}),
        },
      },
      init(opts),
    ),
    `/workspace/agent-profiles/${encodeURIComponent(routeId)}/status`,
  )
}

/** Who an account is signed in as (spec 2026-07-29-agent-profiles). Fetched only when the user
 *  asks for it — it is deliberately NOT part of the listing, so "hidden by default" means the data
 *  is absent rather than merely unrendered. Address discovered accounts via `agentAccountRouteId`. */
export async function getAgentAccountDetails(
  routeId: string,
  opts?: ReadOptions,
): Promise<AgentAccountDetailsResponse> {
  return unwrap(
    await cez.api.v1.workspace['agent-profiles'][':id'].details.$get(
      { param: { id: encodeURIComponent(routeId) } },
      init(opts),
    ),
    `/workspace/agent-profiles/${encodeURIComponent(routeId)}/details`,
  )
}

/** Open one of an account's own config files — or its folder — in a local app. `file` is a catalog
 *  id (or `folder`); this never sends a path, so the route has no traversal surface. */
export async function openAgentAccountFile(
  routeId: string,
  input: OpenAgentAccountFileInput,
): Promise<OpenAgentAccountFileResponse> {
  return unwrap(
    await cez.api.v1.workspace['agent-profiles'][':id'].open.$post({
      param: { id: encodeURIComponent(routeId) },
      json: input,
    }),
    `/workspace/agent-profiles/${encodeURIComponent(routeId)}/open`,
  )
}

/** Point one project's provider at an account. `profileId: null` clears it back to the
 *  discovered account. Lives on the accounts family, not `PATCH /projects`, because the selection
 *  is stored beside the accounts it names. */
export async function selectAgentProfile(
  input: SelectAgentProfileInput,
): Promise<AgentProfileSelectionsResponse> {
  return unwrap(
    await cez.api.v1.workspace['agent-profiles'].selection.$put({ json: input }),
    '/workspace/agent-profiles/selection',
  )
}

/** Rename an account or repoint its folder. Partial — send only what changed. */
export async function updateAgentProfile(
  id: string,
  input: UpdateAgentProfileInput,
): Promise<AgentProfileResponse> {
  return unwrap(
    await cez.api.v1.workspace['agent-profiles'][':id'].$patch({
      param: { id: encodeURIComponent(id) },
      json: input,
    }),
    `/workspace/agent-profiles/${encodeURIComponent(id)}`,
  )
}

/** Deregister an account. The folder is never touched, and projects using it fall back to the
 *  discovered default (the server scrubs their references in the same write). */
export async function removeAgentProfile(id: string): Promise<RemoveAgentProfileResponse> {
  return unwrap(
    await cez.api.v1.workspace['agent-profiles'][':id'].$delete({
      param: { id: encodeURIComponent(id) },
    }),
    `/workspace/agent-profiles/${encodeURIComponent(id)}`,
  )
}
