import { useMutation, useQueryClient } from '@tanstack/react-query'
import { getGithubPrMergeState, mergeGithubPr } from '@/api/client'
import { queryKeys } from '@/api/queries'
import type { GithubMergeMethod, GithubPrMergeState } from '@open-mercato/cezar-api-client'
import { toast } from '@/components/ui/toaster'
import { LIST_LIMIT } from './github-route-hooks'

export function useMergeActions(
  number: number,
  state: GithubPrMergeState | null,
  selectedMethod: GithubMergeMethod | null,
  overrideRules: boolean,
  onMerged: () => void,
) {
  const queryClient = useQueryClient()
  const refreshMergeState = useMutation({
    mutationFn: () => getGithubPrMergeState(number, { refresh: true }),
    onSuccess: (data) => queryClient.setQueryData(queryKeys.githubMergeState(number), data),
    onError: (error) => toast(error instanceof Error ? error.message : String(error), { tone: 'danger' }),
  })
  const merge = useMutation({
    mutationFn: () => {
      if (!state || !selectedMethod) throw new Error('No merge method is available.')
      return mergeGithubPr(number, {
        method: selectedMethod,
        expectedHeadSha: state.headSha,
        ...(overrideRules && state.canOverride ? { overrideRules: true } : {}),
      })
    },
    onSuccess: () => {
      onMerged()
      toast(`Pull request #${number} merged`)
      void queryClient.invalidateQueries({ queryKey: queryKeys.githubMergeState(number) })
      void queryClient.invalidateQueries({ queryKey: queryKeys.githubPages(LIST_LIMIT) })
      void queryClient.invalidateQueries({ queryKey: queryKeys.githubComments('pr', number) })
    },
    onError: (error) => {
      toast(error instanceof Error ? error.message : String(error), { tone: 'danger' })
      void queryClient.invalidateQueries({ queryKey: queryKeys.githubMergeState(number) })
    },
  })
  return { refreshMergeState, merge }
}
