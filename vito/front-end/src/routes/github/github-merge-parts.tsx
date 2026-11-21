import { CircleCheckIcon, CircleIcon, CircleXIcon, LoaderCircleIcon } from 'lucide-react'
import { useHealth } from '@/api/queries'
import type { GithubMergeMethod } from '@open-mercato/cezar-api-client'
import { cn } from '@/lib/utils'
import { ImpactControl } from '../task-assets/impact-control'

export const mergeLabels: Record<GithubMergeMethod, string> = {
  squash: 'Squash and merge',
  merge: 'Create a merge commit',
  rebase: 'Rebase and merge',
}

export type MergeRequirementState = 'passing' | 'failing' | 'pending' | 'unknown'

export function MergeRequirementIcon({ state }: { state: MergeRequirementState }) {
  const iconClass = 'size-4 shrink-0'
  if (state === 'passing') return <CircleCheckIcon aria-hidden="true" data-slot="gh-merge-status-passing" className={cn(iconClass, 'text-success')} />
  if (state === 'failing') return <CircleXIcon aria-hidden="true" data-slot="gh-merge-status-failing" className={cn(iconClass, 'text-danger')} />
  if (state === 'pending') return <LoaderCircleIcon aria-hidden="true" data-slot="gh-merge-status-pending" className={cn(iconClass, 'animate-spin text-warning')} />
  return <CircleIcon aria-hidden="true" data-slot="gh-merge-status-unknown" className={cn(iconClass, 'text-soft-foreground')} />
}

/** Assess Impact for this PR (spec 2026-10-22-html-artifacts-and-impact § GitHub tab → PR detail). */
export function PrImpactControl({ number }: { number: number }) {
  const forge = useHealth().data?.forge
  const unavailable =
    forge === null ? 'Assess impact needs a GitHub remote — none was detected.'
    : forge?.available === false ? `Assess impact needs GitHub: ${forge.reason ?? 'it is unreachable'}.`
    : undefined
  return (
    <section data-slot="gh-impact" aria-label="Change impact" className="mt-6 rounded-lg border border-border bg-card p-3">
      <ImpactControl subject={{ kind: 'pr', number }} unavailable={unavailable} />
    </section>
  )
}
