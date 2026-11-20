import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'
import { mergeProviderStatusResponse } from '@/lib/provider-status'
import { cancelAgentSetup, getAgentSetup, startAgentSetup, getProviderStatus, getRunnerModels, retryProviderAuth } from './client'
import { runnerDiscoversModels, type Runner, type ProviderId, type AgentSetupAction, type AgentSetupProvider, type AgentSetupState, type ProviderStatusResponse } from '@open-mercato/cezar-api-client'
import { queryKeys } from './queries-keys'
import { workspaceQueryKeys } from './queries-workspace-keys'

/**
 * One runner's host-discovered catalog, cached per runner (#794 — this used to be hard-wired to
 * Codex, which is why OpenCode had nothing but stale presets to show). Cursor (#807) discovers
 * the same way — nothing runner-specific lives here, `runnerDiscoversModels` already knows it.
 *
 * A runner with no host catalog never fetches and never resolves data, so its picker falls back
 * to static presets — callers can pass any runner and read `data`/`isError` without checking
 * first. Claude joined the discovering runners in #784; pi reads the host's model store (#518).
 *
 * `enabled` lets a caller that only MIGHT render the model pills (the thread's Continue — hooks
 * cannot be called conditionally) skip the fetch when it definitely won't.
 */
export function useRunnerModels(runner: Runner, enabled = true) {
  return useQuery({
    queryKey: workspaceQueryKeys.models(runner),
    queryFn: ({ signal }) =>
      runnerDiscoversModels(runner)
        ? getRunnerModels(runner, { signal })
        : Promise.reject(new Error(`${runner} has no host model catalog`)),
    staleTime: 5 * 60 * 1_000,
    enabled: enabled && runnerDiscoversModels(runner),
  })
}

/**
 * Every runner's catalog at once, keyed by runner — for the screens that render a row PER runner
 * (the Settings default-model selects) rather than one for the runner the user picked.
 *
 * One `useRunnerModels` call per runner in a fixed order, so the hook count never varies and
 * each catalog keeps its own cache entry, `enabled` state and error state.
 */
export function useRunnerModelCatalogs(
  enabled = true,
): Record<Runner, ReturnType<typeof useRunnerModels>> {
  const claude = useRunnerModels('claude', enabled)
  const codex = useRunnerModels('codex', enabled)
  const opencode = useRunnerModels('opencode', enabled)
  const cursor = useRunnerModels('cursor', enabled)
  const pi = useRunnerModels('pi', enabled)
  const junie = useRunnerModels('junie', enabled)
  const copilot = useRunnerModels('copilot', enabled)
  const omp = useRunnerModels('omp', enabled)
  const antigravity = useRunnerModels('antigravity', enabled)
  const gemini = useRunnerModels('gemini', enabled)
  const kimi = useRunnerModels('kimi', enabled)
  return { claude, codex, junie, opencode, cursor, pi, copilot, omp, antigravity, gemini, kimi }
}

export function useProviderStatus() {
  const queryClient = useQueryClient()
  return useQuery({
    queryKey: workspaceQueryKeys.providerStatus,
    queryFn: async ({ signal }) => {
      const requestStart = queryClient.getQueryData<ProviderStatusResponse>(
        workspaceQueryKeys.providerStatus,
      )
      const response = await getProviderStatus(false, { signal })
      return mergeProviderStatusResponse(
        requestStart,
        queryClient.getQueryData(workspaceQueryKeys.providerStatus),
        response,
      )
    },
    staleTime: 5 * 60_000,
    refetchInterval: false,
    refetchOnWindowFocus: true,
  })
}

export function useRefreshProviderStatus() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => getProviderStatus(true),
    onMutate: () => queryClient.getQueryData<ProviderStatusResponse>(workspaceQueryKeys.providerStatus),
    onSuccess: (result, _variables, requestStart) => queryClient.setQueryData<ProviderStatusResponse>(
      workspaceQueryKeys.providerStatus,
      (cached) => mergeProviderStatusResponse(requestStart, cached, result),
    ),
  })
}

/** While a setup terminal runs, its exit code is the page's only signal: read it often, in a hidden
 *  tab too, because the server forgets an exited session after a minute. Nothing is kept for a later
 *  visit: a session remembered as running would read as one that vanished. */
export function useAgentSetup() {
  return useQuery({
    queryKey: workspaceQueryKeys.agentSetup,
    queryFn: ({ signal }) => getAgentSetup({ signal }),
    retry: false,
    gcTime: 0,
    refetchInterval: (state) => {
      const data = state.state.data
      return data?.available && data.session?.exitCode === null ? AGENT_SETUP_POLL_MS : false
    },
    refetchIntervalInBackground: true,
  })
}

const AGENT_SETUP_POLL_MS = 1_000

/** An install changes which runners the composer can offer. */
export function useInvalidateHealth() {
  const queryClient = useQueryClient()
  return useCallback(() => void queryClient.invalidateQueries({ queryKey: queryKeys.health }), [queryClient])
}

export function useStartAgentSetup() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ provider, action }: { provider: AgentSetupProvider; action: AgentSetupAction }) => startAgentSetup(provider, action),
    retry: false,
    onSuccess: (session) => queryClient.setQueryData<AgentSetupState>(workspaceQueryKeys.agentSetup, (state) => (state?.available ? { ...state, session } : state)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.agentSetup }),
  })
}

export function useCancelAgentSetup() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (sessionId: string) => cancelAgentSetup(sessionId),
    retry: false,
    onSettled: () => queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.agentSetup }),
  })
}

export function useRetryProviderAuth() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({
      provider,
      authFailureId,
    }: {
      provider: ProviderId
      authFailureId: string
    }) => retryProviderAuth(provider, authFailureId),
    onMutate: () => queryClient.getQueryData<ProviderStatusResponse>(workspaceQueryKeys.providerStatus),
    onSuccess: (result, variables, requestStart) => {
      queryClient.setQueryData<ProviderStatusResponse>(workspaceQueryKeys.providerStatus, (cached) =>
        mergeProviderStatusResponse(requestStart, cached, result, variables.authFailureId))
    },
  })
}
