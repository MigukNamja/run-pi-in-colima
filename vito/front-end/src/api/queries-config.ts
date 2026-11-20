import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getAgentConfig, getAgentConfigFile, getAgentProfiles, getAgentFallbackPolicy, putAgentFallbackPolicy, getConfig, getUiState, getWorkspaceConfig, getWorkspaceUiState, getWorktrees, putAgentConfigFile } from './client'
import { type AgentFallbackCandidate, type SetAgentConfigInput } from '@open-mercato/cezar-api-client'
import { queryKeys } from './queries-keys'
import { workspaceQueryKeys } from './queries-workspace-keys'

/** The Settings → Agents knobs (R6 1.5): base branch, default runner, system prompt, per-runner
 *  model presets. Task-start surfaces read this project-scoped query for both runner and model
 *  defaults; `/api/health` is workspace-level and intentionally describes only the boot repo. */
export function useConfig() {
  return useQuery({
    queryKey: queryKeys.config,
    queryFn: ({ signal }) => getConfig({ signal }),
  })
}

/** The worktree management panel (#483). Invalidated by the global event stream when a run
 *  finishes or is reclaimed, so the on-disk list and total stay live while the panel is open. */
export function useWorktrees() {
  return useQuery({
    queryKey: queryKeys.worktrees,
    queryFn: ({ signal }) => getWorktrees({ signal }),
  })
}

export function useUiState() {
  return useQuery({
    queryKey: queryKeys.uiState,
    queryFn: ({ signal }) => getUiState({ signal }),
  })
}

/** The selected project's agent-owned config files and precedence metadata. */
export function useAgentConfig() {
  return useQuery({
    queryKey: queryKeys.agentConfig,
    queryFn: ({ signal }) => getAgentConfig({ signal }),
  })
}

export function useAgentConfigFile(id: string | null) {
  return useQuery({
    queryKey: queryKeys.agentConfigFile(id ?? ''),
    queryFn: ({ signal }) => getAgentConfigFile(id as string, { signal }),
    enabled: id !== null,
  })
}

export function usePutAgentConfigFile(id: string) {
  const queryClient = useQueryClient()
  const listingKey = queryKeys.agentConfig
  const fileKey = queryKeys.agentConfigFile(id)
  return useMutation({
    mutationFn: (body: SetAgentConfigInput) => putAgentConfigFile(id, body),
    onSuccess: (result) => {
      queryClient.setQueryData(fileKey, result)
      void queryClient.invalidateQueries({ queryKey: listingKey })
    },
  })
}

/** The cross-project GUI state (`~/.cezar/ui-state.json`). Read once and cached — the sidebar
 *  applies its own writes optimistically and PUTs behind a debounce, so nothing polls this. */
export function useWorkspaceUiState() {
  return useQuery({
    queryKey: workspaceQueryKeys.uiState,
    queryFn: ({ signal }) => getWorkspaceUiState({ signal }),
  })
}

/** The global settings slice of `~/.cezar/config.json` — Settings → Resources (step 3.5) and
 *  the Projects pane's checkout root (step 4.4). Not scope-led: one workspace, one answer. */
export function useWorkspaceConfig() {
  return useQuery({
    queryKey: workspaceQueryKeys.config,
    queryFn: ({ signal }) => getWorkspaceConfig({ signal }),
  })
}

/**
 * Every agent account on this machine (spec 2026-07-29-agent-profiles).
 *
 * Read by three surfaces — the Accounts settings section, the per-project picker in Settings →
 * Agents, and the composer's override — so it is one cached query rather than three fetches.
 * Not scope-led: one machine, one set of accounts.
 */
export function useAgentProfiles() {
  return useQuery({
    queryKey: workspaceQueryKeys.agentProfiles,
    queryFn: ({ signal }) => getAgentProfiles({ signal }),
  })
}

export function useAgentFallbackPolicy(projectId: string | null) {
  return useQuery({
    queryKey: workspaceQueryKeys.agentFallbackPolicy(projectId ?? 'default'),
    queryFn: ({ signal }) => getAgentFallbackPolicy({ projectId: projectId ?? 'default' }, { signal }),
    enabled: projectId !== null,
    retry: false,
  })
}

export function useSaveAgentFallbackPolicy(projectId: string | null) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { expectedRevision: number; expectedIncarnation: string | null; enabled: boolean; candidates: AgentFallbackCandidate[] }) =>
      putAgentFallbackPolicy({ projectId: projectId ?? 'default', ...input }),
    retry: false,
    onSuccess: (data) => queryClient.setQueryData(workspaceQueryKeys.agentFallbackPolicy(projectId ?? 'default'), data),
  })
}
