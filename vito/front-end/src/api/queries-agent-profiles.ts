import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { connectProvider, createAgentProfile, getAgentAccountDetails, getAgentAccountStatus, openAgentAccountFile, removeAgentProfile, selectAgentProfile, updateAgentProfile } from './client'
import { type CreateAgentProfileInput, type ProviderId, type OpenAgentAccountFileInput, type SelectAgentProfileInput, type UpdateAgentProfileInput } from '@open-mercato/cezar-api-client'
import { workspaceQueryKeys } from './queries-workspace-keys'
import type { AgentProfilesResponse, LoginSession, LoginSessionStartInput, ProviderConnectInput, ProviderStatusResponse } from '@open-mercato/cezar-api-client'
import type { QueryClient } from '@tanstack/react-query'
import { cancelLoginSession, retryProviderAuth, startLoginSession } from './client'
import { mergeProviderStatusResponse } from '@/lib/provider-status'

/**
 * The three agent-account mutations (spec 2026-07-29-agent-profiles).
 *
 * All three invalidate the PROJECTS list as well as the account list: deleting an account scrubs
 * every project's reference to it server-side, so a projects cache left alone would keep showing
 * a selection that no longer exists.
 */
function useAgentProfileMutation<TVariables>(
  mutationFn: (variables: TVariables) => Promise<unknown>,
) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn,
    retry: false,
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.agentProfiles }),
        queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.projects }),
      ])
    },
  })
}

export function useCreateAgentProfile() {
  return useAgentProfileMutation((input: CreateAgentProfileInput) => createAgentProfile(input))
}

export function useUpdateAgentProfile() {
  return useAgentProfileMutation((variables: { id: string } & UpdateAgentProfileInput) => {
    const { id, ...patch } = variables
    return updateAgentProfile(id, patch)
  })
}

export function useRemoveAgentProfile() {
  return useAgentProfileMutation((id: string) => removeAgentProfile(id))
}

/** Point one project's provider at an account (spec 2026-07-29-agent-profiles). */
export function useSelectAgentProfile() {
  return useAgentProfileMutation((input: SelectAgentProfileInput) => selectAgentProfile(input))
}

/**
 * Who an account is signed in as — fetched ONLY once `enabled` (the row's "Show details").
 *
 * `enabled: false` is the whole point: identity is not in the accounts listing, so until the user
 * asks, no request carries it and nothing caches it. `staleTime: 0` so re-opening the row after a
 * re-login shows the new answer rather than a remembered one.
 */
export function useAgentAccountDetails(routeId: string, enabled: boolean) {
  return useQuery({
    queryKey: workspaceQueryKeys.agentAccountDetails(routeId),
    queryFn: ({ signal }) => getAgentAccountDetails(routeId, { signal }),
    enabled,
    staleTime: 0,
    retry: false,
  })
}

/**
 * One account's auth state — the GAP-FILLER, not the normal path.
 *
 * The listing carries a status whenever the server has one cached, which after the boot warm is
 * almost always. This covers the rest: an account added mid-session, or a cache that has aged out.
 * Each row asks for its own in parallel, so the pane still paints from the spawn-free listing and
 * fills dots in as answers arrive rather than blocking on a spawn per provider AND per account.
 */
export function useAgentAccountStatus(routeId: string, enabled: boolean) {
  return useQuery({
    queryKey: workspaceQueryKeys.agentAccountStatus(routeId),
    queryFn: ({ signal }) => getAgentAccountStatus(routeId, { signal }),
    enabled,
    staleTime: 60_000,
    retry: false,
  })
}

/**
 * Sign IN to one agent account — the last mile of "add account → Connect → the CLI creates the
 * folder", which is the documented first-run sequence and the only way a second login can be
 * created from cezar.
 *
 * Invalidates both the account listing and the provider card: the login the user just opened is
 * for a named account, but the terminal they finish it in can equally be the discovered one, and a
 * stale card is what makes people press Connect twice.
 */
export function useConnectAgentAccount() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ provider, profileId, reconnect }: ProviderConnectInput) =>
      connectProvider(provider, profileId, reconnect),
    retry: false,
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.agentProfiles }),
        queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.providerStatus }),
      ])
    },
  })
}

/**
 * Start an inline sign-in for one account (spec 2026-11-18-inline-account-reconnect). The answer
 * is written to the account's session cache, which the `agent-login` SSE event keeps current.
 * A pasted code or key is never sent through a mutation: `variables` would sit in the mutation
 * cache, so `sendLoginSessionInput` is called directly by the card.
 */
export function writeLoginSession(queryClient: QueryClient, session: LoginSession): void {
  const key = workspaceQueryKeys.agentLogin(session.provider, session.profileId)
  const current = queryClient.getQueryData<LoginSession | null>(key)
  if (current && current.sessionId !== session.sessionId && isActiveLoginSession(current) && !isActiveLoginSession(session)) return
  if (current?.sessionId === session.sessionId && session.phase === 'starting' && current.phase !== 'starting') return
  queryClient.setQueryData(key, session)
  if (session.phase === 'connected' || session.phase === 'cancelled') {
    setTimeout(() => {
      if (queryClient.getQueryData<LoginSession | null>(key)?.sessionId === session.sessionId) queryClient.setQueryData(key, null)
    }, session.phase === 'connected' ? LOGIN_SUCCESS_SHOWN_MS : 0)
  }
}

/** How long the card's "signed in again" state stays before the surface's quiet line replaces it. */
export const LOGIN_SUCCESS_SHOWN_MS = 30_000

export function clearLoginSession(queryClient: QueryClient, provider: ProviderId, profileId: string): void {
  queryClient.setQueryData(workspaceQueryKeys.agentLogin(provider, profileId), null)
}

export function isActiveLoginSession(session: Pick<LoginSession, 'phase'> | undefined | null): boolean {
  return !!session && (session.phase === 'starting' || session.phase === 'waiting' || session.phase === 'needs-input' || session.phase === 'verifying')
}

export function useStartLoginSession() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: LoginSessionStartInput) => startLoginSession(input),
    retry: false,
    onSuccess: (session) => writeLoginSession(queryClient, session),
  })
}

export function useCancelLoginSession() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (session: Pick<LoginSession, 'sessionId' | 'provider' | 'profileId'>) => cancelLoginSession(session.sessionId),
    retry: false,
    onSettled: (_answer, _error, session) => clearLoginSession(queryClient, session.provider, session.profileId),
  })
}

/**
 * Re-probe ONE account for real (`?refresh=1&recheck=1`), for the "Check again" the pane offers beside
 * Connect — the affordance the cached-by-default listing is designed around.
 *
 * Writes the answer straight into the per-account status cache so the row updates without a second
 * round-trip, and never retries: the interesting failures here are the server's own refusals.
 */
export function useRecheckAgentAccount() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (routeId: string) => {
      if (routeId === 'default:cursor') {
        const cached = queryClient.getQueryData<ProviderStatusResponse>(workspaceQueryKeys.providerStatus)
        const profiles = queryClient.getQueryData<AgentProfilesResponse>(workspaceQueryKeys.agentProfiles)
        const observed = cached?.providers.find((row) => row.provider === 'cursor')
          ?? profiles?.profiles.find((row) => row.isDefault && row.provider === 'cursor')?.status
        if (observed?.authFailureId) await retryProviderAuth('cursor', observed.authFailureId)
      }
      return getAgentAccountStatus(routeId, { recheck: true })
    },
    retry: false,
    onMutate: () => queryClient.getQueryData<ProviderStatusResponse>(workspaceQueryKeys.providerStatus),
    onSuccess: (answer, routeId, requestStart) => {
      let verified = answer
      const cached = queryClient.getQueryData<ProviderStatusResponse>(workspaceQueryKeys.providerStatus)
      if (routeId === `default:${answer.status.provider}` && cached) {
        const response = { providers: cached.providers.map((row) => row.provider === answer.status.provider
          ? { ...answer.status, enabled: answer.status.enabled ?? row.enabled }
          : row) }
        const merged = mergeProviderStatusResponse(requestStart, cached, response)
        queryClient.setQueryData(workspaceQueryKeys.providerStatus, merged)
        const status = merged.providers.find((row) => row.provider === answer.status.provider)
        if (status) verified = { status }
      }
      queryClient.setQueryData(workspaceQueryKeys.agentAccountStatus(routeId), verified)
      void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.agentAccountDetails(routeId) })
      if (answer.status.provider === 'cursor') {
        void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.models('cursor') })
      }
      void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.agentProfiles })
    },
  })
}

/** Hand one of an account's config files to a local app. Nothing to invalidate — opening a file
 *  changes no cezar state, so this deliberately does NOT go through the shared mutation helper. */
export function useOpenAgentAccountFile() {
  return useMutation({
    mutationFn: (variables: { routeId: string } & OpenAgentAccountFileInput) => {
      const { routeId, ...input } = variables
      return openAgentAccountFile(routeId, input)
    },
    retry: false,
  })
}
