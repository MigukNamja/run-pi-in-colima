import type { GithubMergeMethod, GithubPrMergeState } from '@open-mercato/cezar-api-client'
import type { MergeRequirementState } from './github-merge-parts'

export function mergeBoxSummary(
  state: GithubPrMergeState,
  selectedMethod: GithubMergeMethod | null,
  overrideRules: boolean,
) {
  const title =
    state.state === 'merged' ? 'Merged'
      : state.state === 'closed' ? 'Closed'
        : state.isDraft ? 'Draft'
          : state.mergeable === 'conflicting' ? 'Conflicts must be resolved'
            : state.canMerge ? 'Ready to merge'
              : 'Merge blocked'
  const reviewState: MergeRequirementState =
    state.reviewDecision === 'approved' || state.reviewDecision === 'not-required' ? 'passing'
      : state.reviewDecision === 'unknown' ? 'unknown'
        : 'failing'
  const conflictState: MergeRequirementState =
    state.mergeable === 'mergeable' ? 'passing'
      : state.mergeable === 'conflicting' ? 'failing'
        : 'unknown'
  const mergeEnabled = Boolean(selectedMethod && (state.canMerge || (state.canOverride && overrideRules)))
  return { title, reviewState, conflictState, mergeEnabled }
}
