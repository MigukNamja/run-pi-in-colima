import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { connectProvider, createAgentProfile, getAgentAccountDetails, getAgentAccountStatus, openAgentAccountFile, removeAgentProfile, selectAgentProfile, updateAgentProfile } from './client'
import { type CreateAgentProfileInput, type ProviderId, type OpenAgentAccountFileInput, type SelectAgentProfileInput, type UpdateAgentProfileInput } from '@open-mercato/cezar-api-client'
import { workspaceQueryKeys } from './queries-workspace-keys'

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
    mutationFn: ({ provider, profileId }: { provider: ProviderId; profileId?: string }) =>
      connectProvider(provider, profileId),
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
 * Re-probe ONE account for real (`?refresh=1&recheck=1`), for the "Check again" the pane offers beside
 * Connect — the affordance the cached-by-default listing is designed around.
 *
 * Writes the answer straight into the per-account status cache so the row updates without a second
 * round-trip, and never retries: the interesting failures here are the server's own refusals.
 */
export function useRecheckAgentAccount() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (routeId: string) => getAgentAccountStatus(routeId, { recheck: true }),
    retry: false,
    onSuccess: (answer, routeId) => {
      queryClient.setQueryData(workspaceQueryKeys.agentAccountStatus(routeId), answer)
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
