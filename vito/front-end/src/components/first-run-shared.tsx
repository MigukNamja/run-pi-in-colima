import { CheckIcon } from 'lucide-react'
import * as React from 'react'
import { OnboardingPage, chipLink, quietLink } from '@/components/onboarding-kit'
import { cn } from '@/lib/utils'

/** The first-run page: the shared onboarding page with the three-step rail on the obstacle pages. */
export function Page({
  step,
  ...rest
}: Omit<React.ComponentProps<typeof OnboardingPage>, 'rail'> & {
  /** The rail and the why-line belong to the two obstacle pages; the welcome page is the goal. */
  step?: StepId
}) {
  return <OnboardingPage {...rest} rail={step ? <StepRail current={step} /> : undefined} />
}

type StepId = 'agent' | 'project' | 'task'
const STEPS: ReadonlyArray<{ id: StepId; label: string }> = [
  { id: 'agent', label: 'Agent' },
  { id: 'project', label: 'Project' },
  { id: 'task', label: 'First task' },
]

/** The thread through the first run: three steps, the ones behind the current one ticked. Derived
 *  from the same state that picks the page, so it can never disagree with it. */
function StepRail({ current }: { current: StepId }) {
  const index = STEPS.findIndex((step) => step.id === current)
  return (
    <ol data-slot="step-rail" className="flex items-center gap-2 text-label">
      {STEPS.map((step, i) => {
        const state = i < index ? 'done' : i === index ? 'current' : 'next'
        return (
          <li key={step.id} data-step={step.id} data-state={state} className="flex items-center gap-2">
            {i > 0 ? <span className={cn('h-px w-6', i <= index ? 'bg-violet/60' : 'bg-border')} aria-hidden="true" /> : null}
            <span
              className={cn(
                'inline-flex items-center gap-1.5',
                state === 'current' ? 'text-foreground' : state === 'done' ? 'text-muted-foreground' : 'text-soft-foreground',
              )}
            >
              <span
                className={cn(
                  'grid size-5 place-items-center rounded-full border font-mono text-micro',
                  state === 'done' && 'border-violet/60 bg-violet/15 text-violet',
                  state === 'current' && 'border-violet text-foreground',
                  state === 'next' && 'border-border text-soft-foreground',
                )}
                aria-hidden="true"
              >
                {state === 'done' ? <CheckIcon className="size-3" /> : i + 1}
              </span>
              {step.label}
              {state === 'current' ? <span className="sr-only">(current step)</span> : null}
            </span>
          </li>
        )
      })}
    </ol>
  )
}

export type IconComponent = React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>

export const quiet = quietLink
export const chip = chipLink

/** Numbered, plain-words steps for people who have never opened a terminal. */
export function Steps({ children }: { children: React.ReactNode }) {
  return <ol className="flex list-decimal flex-col gap-2.5 pl-5 text-ui text-muted-foreground marker:text-soft-foreground">{children}</ol>
}

export function folderName(root: string): string {
  return root.split(/[\\/]/).filter(Boolean).pop() ?? root
}

/** A folder name as GitHub would accept it: spaces become dashes, anything else invalid goes. */
export function repoName(folder: string): string {
  return folder.trim().replace(/\s+/g, '-').replace(/[^A-Za-z0-9._-]/g, '').slice(0, 100) || 'project'
}

export function parentPath(path: string): string {
  const parts = path.split('/')
  parts.pop()
  return parts.join('/').replace(/^\/Users\/[^/]+|^\/home\/[^/]+/, '~')
}
