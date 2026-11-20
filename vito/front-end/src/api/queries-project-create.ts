import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { cancelGithubLogin, getGithubLogin, getRepoSuggestions, initProjectGit, publishProjectGithub, startGithubLogin, checkoutProject, createProject, getGithubOwners } from './client'
import { queryScope, type CheckoutProjectInput, type CreateProjectInput, type GithubLoginState } from '@open-mercato/cezar-api-client'
import { queryKeys } from './queries-keys'
import { workspaceQueryKeys } from './queries-workspace-keys'

export function useCheckoutProject() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: CheckoutProjectInput) => checkoutProject(input),
    retry: false,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.projects }),
  })
}

/** Create a new project (`POST /api/projects/create`). Same invalidation and no-retry rule as
 *  `useCheckoutProject`: a retry would race the server's cleanup and land on the 409, or worse,
 *  try to create the GitHub repository twice. */
export function useCreateProject() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: CreateProjectInput) => createProject(input),
    retry: false,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.projects }),
  })
}

/** Repositories the first-run "Pick a project" list offers (spec 2026-10-26-first-run-onboarding).
 *  Asked only while that screen is up; the list does not change while it is open. */
export function useRepoSuggestions(enabled = true) {
  return useQuery({
    queryKey: workspaceQueryKeys.repoSuggestions,
    queryFn: ({ signal }) => getRepoSuggestions({ signal }),
    enabled,
    staleTime: 60_000,
    retry: false,
  })
}

/** "Initialize git here". A git init changes what the project IS, so every reader of its git
 *  state — the registry status, the scoped repo info, health — is refetched. No retry: a second
 *  attempt would only meet the 409 the first one caused. */
export function useInitProjectGit() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (projectId: string) => initProjectGit(projectId),
    retry: false,
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.projects }),
        queryClient.invalidateQueries({ queryKey: queryKeys.repo }),
        queryClient.invalidateQueries({ queryKey: queryKeys.health }),
      ]),
  })
}

/** "Publish to GitHub". The project gains a GitHub remote, so the registry (forge), the scoped repo
 *  info (remote) and health (forge availability) are refetched. No retry: a second attempt would
 *  try to create the GitHub repository twice. */
export function usePublishProjectGithub() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ projectId, owner, name }: { projectId: string; owner: string; name: string }) =>
      publishProjectGithub(projectId, { owner, name }),
    retry: false,
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.projects }),
        queryClient.invalidateQueries({ queryKey: queryKeys.repo }),
        queryClient.invalidateQueries({ queryKey: queryKeys.health }),
      ]),
  })
}

/**
 * The GitHub sign-in cezar runs (spec 2026-10-26-first-run-onboarding, "Sign in does the work").
 * `start` resolves with the one-time code; the query then polls every two seconds while `gh`
 * waits for GitHub, and stops on `done`, `failed` or `idle`. `done` refetches everything that
 * reads the signed-in state — owners, the GitHub tab, the registry's forge flags, health — and
 * is reported through `onDone` exactly once, so the dialog can close itself.
 */
export function useGithubLogin(onDone?: (login: string | undefined) => void) {
  const queryClient = useQueryClient()
  const doneRef = useRef(onDone)
  doneRef.current = onDone
  const watched = useRef(false)
  const start = useMutation({
    mutationFn: startGithubLogin,
    retry: false,
    onMutate: () => {
      watched.current = true
      queryClient.setQueryData<GithubLoginState>(workspaceQueryKeys.githubLogin, { status: 'starting' })
    },
    onSuccess: (state) => queryClient.setQueryData(workspaceQueryKeys.githubLogin, state),
  })
  const cancel = useMutation({
    mutationFn: cancelGithubLogin,
    retry: false,
    onMutate: () => {
      watched.current = false
    },
    onSuccess: (state) => queryClient.setQueryData(workspaceQueryKeys.githubLogin, state),
  })
  const query = useQuery({
    queryKey: workspaceQueryKeys.githubLogin,
    queryFn: ({ signal }) => getGithubLogin({ signal }),
    enabled: start.isSuccess,
    refetchInterval: (state) => {
      const status = state.state.data?.status
      return status === 'pending' || status === 'starting' ? 2_000 : false
    },
    staleTime: 0,
    retry: false,
  })
  const state = watched.current || start.isPending || start.isSuccess ? query.data : undefined
  const status = state?.status
  const login = state?.status === 'done' ? state.login : undefined
  useEffect(() => {
    if (status !== 'done' || !watched.current) return
    watched.current = false
    void Promise.all([
      queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.githubOwners }),
      queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.projects }),
      queryClient.invalidateQueries({ queryKey: [queryScope(), 'github'] }),
      queryClient.invalidateQueries({ queryKey: queryKeys.repo }),
      queryClient.invalidateQueries({ queryKey: queryKeys.health }),
    ])
    doneRef.current?.(login)
  }, [status, login, queryClient])
  return { state, start, cancel }
}

/** The GitHub accounts (login + orgs) a new repo may belong to. Cached for the session: org
 *  membership does not change while a dialog is open, and each probe is two `gh api` calls. */
export function useGithubOwners() {
  return useQuery({
    queryKey: workspaceQueryKeys.githubOwners,
    queryFn: ({ signal }) => getGithubOwners({ signal }),
    staleTime: 5 * 60_000,
    retry: false,
  })
}
