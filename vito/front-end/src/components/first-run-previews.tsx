import * as React from 'react'
import { PreviewWindow, previewLine } from '@/components/onboarding-kit'
import { type FeaturePreviewId } from '@/lib/onboarding'
import { cn } from '@/lib/utils'

/** A miniature of the feature, drawn with the cockpit's own surfaces. */
export function FeaturePreview({ id }: { id: FeaturePreviewId }) {
  return (
    <div aria-hidden="true" className="onboarding-preview flex h-44 items-end justify-center overflow-hidden rounded-lg border border-border px-8 pt-6">
      {id === 'tabs' ? <TabsPreview /> : null}
      {id === 'palette' ? <PalettePreview /> : null}
      {id === 'design' ? <DesignPreview /> : null}
      {id === 'scripts' ? <ScriptsPreview /> : null}
      {id === 'workflow' ? <WorkflowPreview /> : null}
      {id === 'automations' ? <AutomationsPreview /> : null}
    </div>
  )
}

function TabsPreview() {
  return (
    <PreviewWindow
      bar={
        <span className="ml-3 flex gap-3 text-micro">
          {['Chat', 'Changes', 'Preview', 'Terminal'].map((tab) => (
            <span key={tab} className={tab === 'Preview' ? 'text-foreground underline decoration-violet decoration-2 underline-offset-[9px]' : 'text-soft-foreground'}>
              {tab}
            </span>
          ))}
        </span>
      }
    >
      <div className={cn(previewLine, 'w-3/4')} />
      <div className={cn(previewLine, 'mt-2 w-1/2')} />
      <div className="mt-3 h-12 rounded-md border border-border bg-card" />
    </PreviewWindow>
  )
}

function PalettePreview() {
  return (
    <div className="w-full max-w-xs self-center rounded-lg border border-border bg-background p-2 shadow-[0_18px_40px_-20px_var(--violet)]">
      <div className="flex items-center gap-2 border-b border-border px-1 pb-2 text-meta text-soft-foreground">
        <span className="rounded border border-border px-1 font-mono text-micro text-muted-foreground">⌘P</span>
        Jump to a task or run an action
      </div>
      {['Fix the login redirect', 'Open Changes', 'Terminal in a column'].map((row, at) => (
        <div key={row} className={cn('mt-1 rounded px-2 py-1.5 text-meta', at === 0 ? 'bg-violet/15 text-foreground' : 'text-muted-foreground')}>
          {row}
        </div>
      ))}
    </div>
  )
}

function DesignPreview() {
  return (
    <PreviewWindow>
      <div className={cn(previewLine, 'w-2/3')} />
      <div className="relative mt-4 flex items-center gap-2">
        <span className="relative h-6 w-16 rounded-md border border-violet bg-violet/15">
          <span className="absolute -top-1 -left-1 size-1.5 rounded-[2px] bg-violet" />
          <span className="absolute -top-1 -right-1 size-1.5 rounded-[2px] bg-violet" />
          <span className="absolute -bottom-1 -left-1 size-1.5 rounded-[2px] bg-violet" />
          <span className="absolute -right-1 -bottom-1 size-1.5 rounded-[2px] bg-violet" />
        </span>
        <span className="h-6 w-10 rounded-md bg-muted" />
        <span className="absolute top-7 left-6 rounded-md rounded-tl-sm border border-border bg-card px-2 py-1 text-micro whitespace-nowrap text-foreground shadow-md">
          Make this button larger
        </span>
      </div>
      <div className={cn(previewLine, 'mt-10 w-3/4')} />
    </PreviewWindow>
  )
}

function ScriptsPreview() {
  return (
    <PreviewWindow bar={<span className="ml-3 text-micro text-soft-foreground">After worktree creation</span>}>
      {['npm install', 'cp .env.example .env'].map((command) => (
        <div key={command} className="flex items-center gap-2 py-1 font-mono text-meta">
          <span className="text-soft-foreground">$</span>
          <span className="flex-1 text-foreground">{command}</span>
          <span className="text-success">done</span>
        </div>
      ))}
      <div className="mt-2 flex items-center gap-2 font-mono text-meta text-soft-foreground">
        <span>$</span>
        <span className="h-3 w-1.5 bg-violet" />
      </div>
    </PreviewWindow>
  )
}

function WorkflowPreview() {
  return (
    <div className="flex w-full max-w-64 items-center self-center">
      {['Plan', 'Build', 'Review'].map((step, at) => (
        <React.Fragment key={step}>
          {at > 0 ? <span className="h-px flex-1 bg-muted-foreground/40" /> : null}
          <span
            className={cn(
              'rounded-md border bg-background px-3 py-2 text-meta',
              at === 1 ? 'border-violet text-foreground shadow-[0_10px_30px_-14px_var(--violet)]' : 'border-border text-muted-foreground',
            )}
          >
            {step}
          </span>
        </React.Fragment>
      ))}
    </div>
  )
}

function AutomationsPreview() {
  return (
    <PreviewWindow>
      {['Every weekday at 9:00', 'When a pull request is merged'].map((trigger) => (
        <div key={trigger} className="flex items-center gap-3 py-1.5 text-meta text-foreground">
          <span className="flex-1">{trigger}</span>
          <span className="flex h-3.5 w-6 items-center justify-end rounded-full bg-violet px-0.5">
            <span className="size-2.5 rounded-full bg-violet-foreground" />
          </span>
        </div>
      ))}
    </PreviewWindow>
  )
}
