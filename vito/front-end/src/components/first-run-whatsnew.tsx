import { ArrowRightIcon } from 'lucide-react'
import * as React from 'react'
import { OnboardingDialog } from '@/components/onboarding-kit'
import { Button } from '@/components/ui/button'
import { type Announcement } from '@/lib/onboarding'
import { useNavigate } from '@/lib/project-router'
import { newTaskPrefillHref } from '@/routes/new-task-params'
import { cn } from '@/lib/utils'
import { FeaturePreview } from '@/components/first-run-previews'

/**
 * One feature per page, a picture of it on top (HubSpot, Relume, Lovable): the title, one
 * sentence, and a way to the feature when it has a place. Arrow keys page, ⌘↵ goes on.
 */
export function WhatsNewDialog({
  items,
  description,
  onOpenChange,
}: {
  items: readonly Announcement[]
  description: string
  onOpenChange: (open: boolean) => void
}) {
  const navigate = useNavigate()
  const [index, setIndex] = React.useState(0)
  const item = items[Math.min(index, items.length - 1)]
  if (!item) return null
  const last = index >= items.length - 1
  const next = () => (last ? onOpenChange(false) : setIndex(index + 1))
  const actionLabel = item.to ? item.action : item.hero?.action
  const go = () => {
    onOpenChange(false)
    if (item.to) navigate(item.to)
    else if (item.hero) navigate(newTaskPrefillHref({ ref: item.hero.task }))
  }
  return (
    <OnboardingDialog
      wide
      title="What’s new"
      description={description}
      onOpenChange={onOpenChange}
      onSubmit={next}
      footer={
        <div className="flex w-full items-center gap-2">
          <span className="mr-auto flex items-center gap-1.5" aria-label={`${index + 1} of ${items.length}`}>
            {items.map((entry, at) => (
              <span key={entry.id} aria-hidden="true" className={cn('h-1.5 rounded-full transition-all', at === index ? 'w-4 bg-violet' : 'w-1.5 bg-border')} />
            ))}
          </span>
          {index > 0 ? (
            <Button variant="outline" className="font-normal" onClick={() => setIndex(index - 1)}>
              Back
            </Button>
          ) : null}
          <Button className="font-normal" onClick={next}>
            {last ? 'Done' : 'Next'}
          </Button>
        </div>
      }
    >
      <div
        data-slot="whats-new-item"
        data-feature={item.preview}
        onKeyDown={(event) => {
          if (event.key === 'ArrowRight' && !last) setIndex(index + 1)
          if (event.key === 'ArrowLeft' && index > 0) setIndex(index - 1)
        }}
      >
        <FeaturePreview id={item.preview} />
        <div className="mt-5 flex min-h-32 flex-col">
          <div className="flex items-center gap-2 text-label">
            <span className="rounded-full bg-violet/15 px-2 py-0.5 text-violet">New</span>
            <span className="text-soft-foreground">{new Date(item.releasedAt).toLocaleDateString('en', { month: 'short', day: 'numeric' })}</span>
          </div>
          <h3 className="mt-2 text-lg font-light tracking-tight text-foreground">{item.title}</h3>
          <p className="mt-1 text-ui text-muted-foreground">{item.description}</p>
          {actionLabel ? (
            <button type="button" onClick={go} className="mt-3 inline-flex items-center gap-1 text-ui text-violet hover:underline">
              {actionLabel}
              <ArrowRightIcon className="size-3.5" aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>
    </OnboardingDialog>
  )
}
