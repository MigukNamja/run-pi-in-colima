import type { GithubPrMergeState } from '@open-mercato/cezar-api-client'
import { isHttpUrl } from '@/lib/utils'
import { MergeRequirementIcon, type MergeRequirementState } from './github-merge-parts'

export function MergeRequirementList({
  state,
  reviewState,
  conflictState,
}: {
  state: GithubPrMergeState
  reviewState: MergeRequirementState
  conflictState: MergeRequirementState
}) {
  return (
      <ul className="mt-3 space-y-2 text-xs">
        <li className="flex items-center gap-2">
          <MergeRequirementIcon state={reviewState} />
          <span>Reviews: {state.reviewDecision.replaceAll('-', ' ')}</span>
        </li>
        <li className="flex items-center gap-2">
          <MergeRequirementIcon state={conflictState} />
          <span>Conflicts: {state.mergeable === 'conflicting' ? 'present' : state.mergeable === 'mergeable' ? 'none' : 'unknown'}</span>
        </li>
        {state.checks.length === 0 && state.checksTier !== 'none' ? <li>No checks configured</li> : state.checks.map((check) => (
          <li key={check.name} className="flex items-center justify-between gap-3">
            <span className="flex min-w-0 items-center gap-2">
              <MergeRequirementIcon state={check.state} />
              <span>{check.name} · {check.state}{check.required === true ? ' · required' : check.required === null ? ' · requiredness unknown' : ''}</span>
            </span>
            {check.url && isHttpUrl(check.url) ? <a href={check.url} target="_blank" rel="noopener noreferrer" className="text-muted-foreground underline">details</a> : null}
          </li>
        ))}
        {}
        {state.checksTier === 'aggregate' || state.checksTier === 'none' ? (
          <li data-slot="gh-merge-checks-degraded" className="flex items-start gap-2">
            <MergeRequirementIcon state="unknown" />
            <span className="min-w-0">
              {state.checksTier === 'aggregate'
                ? 'Only the rolled-up check state is readable here — per-check detail is not.'
                : 'This token cannot read the checks on this pull request.'}
              {state.checksReason ? <span className="mt-0.5 block break-words text-soft-foreground">{state.checksReason}</span> : null}
            </span>
          </li>
        ) : null}
        {}
        {state.blockers
          .filter((blocker) => !(blocker.code === 'checks-unknown' && state.checksTier === 'none'))
          .map((blocker) => <li key={blocker.code} className="text-soft-foreground">{blocker.message}</li>)}
      </ul>
  )
}
