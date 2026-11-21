import type { GithubMergeMethod, GithubPrMergeState } from '@open-mercato/cezar-api-client'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { mergeLabels } from './github-merge-parts'

export function MergeConfirmDialog({
  open,
  onOpenChange,
  number,
  state,
  selectedMethod,
  overrideRules,
  merge,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  number: number
  state: GithubPrMergeState
  selectedMethod: GithubMergeMethod | null
  overrideRules: boolean
  merge: { error: Error | null; isPending: boolean; mutate: () => void }
}) {
  return (
  <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent data-slot="gh-merge-confirm" showCloseButton={false}>
      <DialogHeader>
        <DialogTitle>{selectedMethod ? mergeLabels[selectedMethod] : 'Merge'} pull request #{number}?</DialogTitle>
        <DialogDescription>
          This will merge “{state.title}” into {state.baseRef}. GitHub will re-check the exact reviewed head before changing the repository.
          {overrideRules && state.canOverride ? ' You are asking GitHub to bypass unmet repository requirements; GitHub may refuse if your permissions do not allow it.' : ''}
        </DialogDescription>
      </DialogHeader>
      {merge.error ? <p className="text-sm text-danger">{merge.error.message}</p> : null}
      <DialogFooter>
        <Button variant="outline" disabled={merge.isPending} onClick={() => onOpenChange(false)}>Cancel</Button>
        <Button disabled={merge.isPending} onClick={() => merge.mutate()}>
          {merge.isPending ? 'Merging…' : selectedMethod ? mergeLabels[selectedMethod] : 'Merge'}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
  )
}
