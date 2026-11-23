import { useQuery } from '@tanstack/react-query'
import { CheckIcon, RefreshCwIcon, TriangleAlertIcon } from 'lucide-react'
import { useState } from 'react'
import { getGithubPrMergeState } from '@/api/client'
import { queryKeys } from '@/api/queries'
import type { GithubMergeMethod } from '@open-mercato/cezar-api-client'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { useMergeActions } from './github-merge-actions'
import { MergeConfirmDialog } from './github-merge-confirm'
import { MergeRequirementList } from './github-merge-requirements'
import { mergeBoxSummary } from './github-merge-summary'
import { mergeLabels } from './github-merge-parts'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

export function GithubMergeBox({ number }: { number: number }) {
  const mergeState = useQuery({
    queryKey: queryKeys.githubMergeState(number),
    queryFn: ({ signal }) => getGithubPrMergeState(number, {}, { signal }),
    retry: false,
  })
  const state = mergeState.data?.available ? mergeState.data.mergeState : null
  const [method, setMethod] = useState<GithubMergeMethod | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [overrideRules, setOverrideRules] = useState(false)
  const selectedMethod = method && state?.methods.includes(method)
    ? method
    : state?.defaultMethod ?? state?.methods[0] ?? null
  const { refreshMergeState, merge } = useMergeActions(number, state, selectedMethod, overrideRules, () => setConfirming(false))

  if (mergeState.isPending) {
    return <Skeleton data-slot="gh-merge-loading" className="mt-6 h-32 w-full" />
  }
  if (!state) {
    return (
      <section data-slot="gh-merge-unavailable" className="mt-6 rounded-lg border border-border bg-card p-4 text-sm">
        <p className="font-medium">Merge status unavailable</p>
        <p className="mt-1 text-label text-muted-foreground">
          {mergeState.data?.available === false ? mergeState.data.reason : 'GitHub could not load merge requirements.'}
        </p>
      </section>
    )
  }

  const { title, reviewState, conflictState, mergeEnabled } = mergeBoxSummary(state, selectedMethod, overrideRules)

  return (
    <section data-slot="gh-merge-box" aria-live="polite" className="mt-6 rounded-lg border border-border bg-card p-4">
      <div className="flex items-start gap-3">
        {state.canMerge ? (
          <CheckIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-success" />
        ) : (
          <TriangleAlertIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-warning" />
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">{title}</h3>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={refreshMergeState.isPending}
              onClick={() => refreshMergeState.mutate()}
            >
              <RefreshCwIcon aria-hidden="true" className={cn('size-3.5', refreshMergeState.isPending && 'animate-spin')} />
              Refresh
            </Button>
          </div>
          <p className="mt-1 font-mono text-meta text-soft-foreground">
            {state.headRef} ({state.headSha.slice(0, 7)}) → {state.baseRef}
          </p>
          <MergeRequirementList state={state} reviewState={reviewState} conflictState={conflictState} />
          {state.canOverride ? (
            <label className="mt-4 flex cursor-pointer items-start gap-2 rounded-md border border-warning/40 bg-warning/5 p-3 text-xs">
              <input
                type="checkbox"
                checked={overrideRules}
                onChange={(event) => setOverrideRules(event.target.checked)}
                className="mt-0.5 size-4 accent-primary"
              />
              <span>
                <span className="block font-medium">Merge without waiting for requirements</span>
                <span className="mt-0.5 block text-soft-foreground">GitHub will allow this only if your permissions can bypass the repository rules.</span>
              </span>
            </label>
          ) : null}
          {state.state === 'open' && state.methods.length > 0 ? (
            <div className="mt-4 flex flex-col gap-2 sm:flex-row">
              {}
              <Select value={selectedMethod ?? undefined} onValueChange={(next) => setMethod(next as GithubMergeMethod)}>
                <SelectTrigger aria-label="Merge method" data-slot="gh-merge-method" className="w-full min-w-0 sm:flex-1">
                  <SelectValue placeholder="Merge method" />
                </SelectTrigger>
                <SelectContent>
                  {state.methods.map((candidate) => (
                    <SelectItem key={candidate} value={candidate}>{mergeLabels[candidate]}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button disabled={!mergeEnabled} onClick={() => setConfirming(true)}>
                {selectedMethod ? mergeLabels[selectedMethod] : 'Merge'}
              </Button>
            </div>
          ) : null}
        </div>
      </div>
      <MergeConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        number={number}
        state={state}
        selectedMethod={selectedMethod}
        overrideRules={overrideRules}
        merge={merge}
      />
    </section>
  )
}
