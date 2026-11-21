import { hashKey, useMutation, useQueryClient } from '@tanstack/react-query'
import { getGithub, getGithubComments, putUiState } from '@/api/client'
import { queryKeys } from '@/api/queries'
import type { GithubData, UiState } from '@open-mercato/cezar-api-client'
import { toast } from '@/components/ui/toaster'
import type { GithubSort } from './github-filter'
import { LIST_LIMIT } from './github-route-hooks'
import type { GithubView } from './github-route-hooks'

export function mergeGithubPages(pages: readonly GithubData[] | undefined): GithubData | undefined {
  if (!pages || pages.length === 0) return undefined
  const first = pages[0]
  const last = pages[pages.length - 1]
  if (!first || !last) return undefined
  return {
    ...first,
    available: first.available ?? false,
    issues: pages.flatMap((page) => page.issues ?? []),
    prs: pages.flatMap((page) => page.prs ?? []),
    labelColors: Object.assign({}, ...pages.map((page) => page.labelColors ?? {})),
    issuesNextCursor: last.issuesNextCursor,
    prsNextCursor: last.prsNextCursor,
  }
}

export function useGithubSaves() {
  const queryClient = useQueryClient()

  const saveGithubView = (next: GithubView) => {
    queryClient.setQueryData<UiState>(queryKeys.uiState, (prev) => ({ ...prev, githubView: next }))
    putUiState({ githubView: next })
      .then((merged) => queryClient.setQueryData(queryKeys.uiState, merged))
      .catch((error: unknown) => {
        toast(error instanceof Error ? error.message : String(error), { tone: 'danger' })
        void queryClient.invalidateQueries({ queryKey: queryKeys.uiState })
      })
  }

  const saveGithubSort = (next: GithubSort) => {
    queryClient.setQueryData<UiState>(queryKeys.uiState, (prev) => ({ ...prev, githubSort: next }))
    putUiState({ githubSort: next })
      .then((merged) => queryClient.setQueryData(queryKeys.uiState, merged))
      .catch((error: unknown) => {
        toast(error instanceof Error ? error.message : String(error), { tone: 'danger' })
        void queryClient.invalidateQueries({ queryKey: queryKeys.uiState })
      })
  }

  return { saveGithubView, saveGithubSort }
}

export function useGithubRefresh(
  openThreadRef: { current: { kind: 'issue' | 'pr'; number: number } | null },
  checkPrNumbers: readonly number[],
) {
  const queryClient = useQueryClient()
  const refresh = useMutation({
    mutationFn: () => getGithub({ refresh: true, limit: LIST_LIMIT }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.githubPages(LIST_LIMIT) })
      void queryClient.invalidateQueries({ queryKey: queryKeys.githubChecks(checkPrNumbers) })

      const open = openThreadRef.current
      if (!open) {
        void queryClient.removeQueries({ queryKey: ['github', 'comments'] })
        return
      }
      const openKey = queryKeys.githubComments(open.kind, open.number)
      void getGithubComments(open.kind, open.number, { refresh: true })
        .then((thread) => queryClient.setQueryData(openKey, thread))
        .catch(() => {
        })
      void queryClient.removeQueries({
        queryKey: ['github', 'comments'],
        predicate: (q) => q.queryHash !== hashKey(openKey),
      })
    },
    onError: (error) => toast(error.message, { tone: 'danger' }),
  })
  return refresh
}
