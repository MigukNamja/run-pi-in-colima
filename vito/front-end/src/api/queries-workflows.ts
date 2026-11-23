import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { getLaunchKey, getImportableSkills, getImportableSkillsWhenReady, getSkills, getSkillsWhenReady, getTodos, getWorkflows, getWorkflowNodes } from './client'
import { queryKeys } from './queries-keys'
import { refreshSkills } from './client'
import { useMutation } from '@tanstack/react-query'

/** The follow-up inbox. Drives the nav badge. */
/** The follow-up inbox. `enabled: false` (the caller passing `false` while
 *  `capabilities.followups` is off, #471) parks the query instead of polling an
 *  endpoint that can only answer `[]` — `data` stays undefined, which the inbox
 *  badge already reads as "no badge". */
export function useTodos(enabled = true) {
  return useQuery({
    queryKey: queryKeys.todos,
    queryFn: ({ signal }) => getTodos({ signal }),
    enabled,
  })
}

/** The graph editor's node catalog — static per server build, so it never refetches. */
export function useWorkflowNodes() {
  return useQuery({
    queryKey: queryKeys.workflowNodes,
    queryFn: ({ signal }) => getWorkflowNodes({ signal }),
    staleTime: Infinity,
  })
}

export function useWorkflows(opts: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: queryKeys.workflows,
    enabled: opts.enabled ?? true,
    queryFn: ({ signal }) => getWorkflows({ signal }),
  })
}

/** `enabled` gates the fetch for surfaces that need skills only once interacted with — the
 *  composer's `/` autocomplete fetches on first trigger, never on every thread visit. (The
 *  palette gets the same laziness structurally: its content mounts only while open.) */
export function useSkills(enabled = true) {
  const queryClient = useQueryClient()
  const skillsKey = queryKeys.skills
  const skillsScope = skillsKey[0]
  const skills = useQuery({
    queryKey: skillsKey,
    queryFn: ({ signal }) => getSkills({ signal }),
    enabled,
  })
  const ready = useQuery({
    queryKey: queryKeys.skillsReady,
    queryFn: ({ signal }) => getSkillsWhenReady({ signal }),
    enabled: enabled && skills.isSuccess,
    staleTime: Infinity,
    retry: false,
  })

  useEffect(() => {
    if (!Array.isArray(ready.data)) return
    const catalogUpdatedAt = queryClient.getQueryState([skillsScope, 'skills'])?.dataUpdatedAt ?? 0
    if (ready.dataUpdatedAt < catalogUpdatedAt) return
    queryClient.setQueryData([skillsScope, 'skills'], ready.data)
  }, [queryClient, ready.data, ready.dataUpdatedAt, skillsScope])

  return skills
}

export function useRefreshSkillCatalog() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async () => {
      const { skills, skillsReady } = queryKeys
      const catalog = await refreshSkills()
      await Promise.all([
        queryClient.cancelQueries({ queryKey: skills, exact: true }),
        queryClient.cancelQueries({ queryKey: skillsReady, exact: true }),
      ])
      queryClient.setQueryData(skills, catalog)
      queryClient.setQueryData(skillsReady, catalog)
      return catalog
    },
  })
}

/** The opt-in catalog for the "Import skills" panel — the default (vendor) repo's full skill
 *  list, regardless of import state. Same fast-then-`wait=1` convergence as `useSkills`: the
 *  panel renders whatever the cache holds immediately, then the cold-clone wait fills it in. */
export function useImportableSkills(enabled = true) {
  const queryClient = useQueryClient()
  const importableKey = queryKeys.importableSkills
  const scope = importableKey[0]
  const importable = useQuery({
    queryKey: importableKey,
    queryFn: ({ signal }) => getImportableSkills({ signal }),
    enabled,
  })
  const ready = useQuery({
    queryKey: queryKeys.importableSkillsReady,
    queryFn: ({ signal }) => getImportableSkillsWhenReady({ signal }),
    enabled: enabled && importable.isSuccess,
    staleTime: Infinity,
    retry: false,
  })

  useEffect(() => {
    if (Array.isArray(ready.data)) queryClient.setQueryData([scope, 'skills', 'importable'], ready.data)
  }, [queryClient, ready.data, scope])

  return importable
}

/** The bookmarklet auto-start secret (spec 011). Mounted ONLY by the Settings → Skills
 *  bookmarklet panel, which bakes it into the generated `javascript:` links exactly like the
 *  legacy generator did. The key never renders as text and never goes back into a URL bar. */
export function useLaunchKey() {
  return useQuery({
    queryKey: queryKeys.launchKey,
    queryFn: ({ signal }) => getLaunchKey({ signal }),
    staleTime: Infinity,
  })
}
