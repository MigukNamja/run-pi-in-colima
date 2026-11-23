import { useMemo, type CSSProperties, type ReactNode, type Ref } from 'react'

import { useSkills } from '@/api/queries'
import type { ApiRun } from '@open-mercato/cezar-api-client'
import { Composer } from '@/components/composer/composer'
import type { ComposerOptionRow } from '@/components/composer/composer-options'
import { toast } from '@/components/ui/toaster'
import { Link } from '@/lib/project-router'
import { cn } from '@/lib/utils'

import { useActiveProviderAvailability } from './active-provider'
import { useDeliverPrompt } from './deliver-prompt'
import { DiffCommentChips } from './diff-comment-chips'
import {
  commentsRideWith,
  slashCommandOf,
  messageWithReview,
  type DiffComment,
  type DiffComments,
} from './diff-comments'
import type { ContinueAction } from './follow-up-engine'
import { useStopRun } from './run-confirm-dialog'
import { RunEnginePills } from './run-engine'
import type { Draft } from './thread-draft'

/**
 * The task's reply composer — ONE component for the Session tab's dock and the Changes tab's
 * floating dock, so the two can never disagree about what a send means: the drafted diff comments
 * folded in (and kept out of quick replies and backend slash commands), the continue/deliver
 * re-route, the provider gate, the engine pills.
 *
 * The host owns the state and passes it in: `draft` is a `useDraft` host (two hosts of one surface
 * would each keep their own copy, so a route has exactly one), and `continueAction` is shared with
 * the Session header's engine badge, which must edit the very choice this composer sends.
 * `diffComments` is the run's shared comment list — any number of hosts see the same one.
 */
export function TaskComposer({
  run,
  draft,
  diffComments,
  continueAction,
  getMentionCandidates,
  onSendingChange,
  onOpenComment,
}: {
  run: ApiRun
  draft: Draft
  diffComments: DiffComments
  continueAction: ContinueAction
  getMentionCandidates?: () => string[]
  /** A send started (`true`) or settled (`false`) — for a host that shows the composer only
   *  conditionally and must not drop it mid-send. */
  onSendingChange?: (sending: boolean) => void
  /** Passed to the chips — see `DiffCommentChips.onOpen`. */
  onOpenComment?: (comment: DiffComment) => void
}) {
  const sessionOpen = run.status === 'running' || run.status === 'waiting'
  const queued = run.status === 'queued'
  const hasContinuation = !sessionOpen && !queued && continueAction.available
  const continuable = hasContinuation && continueAction.canContinue

  const deliverPrompt = useDeliverPrompt(run, continueAction.continueWith)

  const hasDiffComments = diffComments.comments.length > 0
  const skillCatalog = useSkills(hasDiffComments)
  const skillNames = useMemo(
    () => (Array.isArray(skillCatalog.data) ? skillCatalog.data.map((skill) => skill.name) : undefined),
    [skillCatalog.data],
  )

  const activeProvider = useActiveProviderAvailability(run)
  const activeProviderBlocked = sessionOpen && !activeProvider.usable
  const continuationProviderBlocked = hasContinuation && !continueAction.canContinue
  const providerBlocked = activeProviderBlocked || continuationProviderBlocked
  const providerReason = activeProviderBlocked ? activeProvider.reason : continueAction.reason

  const engineChip = continuable ? continueAction.engine : <RunEnginePills run={run} />
  const footerStatus = providerBlocked && !continueAction.providerPending ? (
    <Link to="/settings/agents#providers" className="text-xs font-medium text-foreground underline underline-offset-4">
      Configure providers
    </Link>
  ) : undefined
  const optionRows: ComposerOptionRow[] = continuable
    ? [
        { id: 'engine', label: 'Agent · model', control: continueAction.engine },
        ...(continueAction.effortOffered ? [{ id: 'effort', label: 'Effort', control: continueAction.effort }] : []),
      ]
    : []
  const stopRun = useStopRun(run)
  const stoppable = run.status === 'running' || run.status === 'queued'

  return (
    <>
      <Composer
        value={draft.text}
        onValueChange={draft.setText}
        images={draft.images}
        onImagesChange={draft.setImages}
        onSubmit={async (text, images, meta) => {
          if (meta?.quickReply) return deliverPrompt(text, images)
          onSendingChange?.(true)
          try {
            return await draft.submit<unknown>(() => {
              if (hasDiffComments && !commentsRideWith(text, skillNames)) {
                toast(`Diff comments kept — /${slashCommandOf(text)} is a command, so they go with your next message.`)
                return deliverPrompt(text, images)
              }
              return diffComments.submit(async (held) => deliverPrompt(messageWithReview(text, held), images))
            })
          } finally {
            onSendingChange?.(false)
          }
        }}
        draftItems={
          hasDiffComments ?
            <DiffCommentChips
              runId={run.id}
              comments={diffComments.comments}
              onRemove={diffComments.remove}
              onOpen={onOpenComment}
            />
          : undefined
        }
        disabled={providerBlocked || (!sessionOpen && !queued && !continuable)}
        disabledReason={providerBlocked ? providerReason : 'Session closed — no session to resume.'}
        footerStart={engineChip}
        footerEnd={footerStatus}
        options={{ eyebrow: 'Options', rows: optionRows }}
        allowEmptySubmit={continuable || hasDiffComments}
        sendAriaLabel={continuable ? 'Continue' : 'Send'}
        sendShortcut="↵"
        stop={stoppable ? { label: 'Stop the run', onStop: stopRun.request, pending: stopRun.pending } : undefined}
        placeholder={
          queued ? 'Add to the prompt — sent when the run starts…'
          : continuable ? 'Continue — add a prompt, or send to just reopen the session…'
          : run.status === 'waiting' ? 'Reply — / for skills, @ for files…'
          : 'Message the agent — / for skills, @ for files…'
        }
        autocompleteSkills
        quickReplies
        getMentionCandidates={getMentionCandidates}
      />
      {stopRun.dialog}
    </>
  )
}

/**
 * The bottom dock the composer lives in — the Session tab's and the Changes tab's, from ONE
 * markup, so switching tabs leaves the chat box exactly where it was: stuck to the bottom of the
 * shared scroller, centred on the thread's reading measure. `bottom: var(--kb)` is the iOS
 * keyboard lift. `overlay` floats above the dock (the thread's jump-to-latest pill).
 */
export function TaskDock({
  children,
  overlay,
  floating = false,
  className,
  style,
  ref,
}: {
  children: ReactNode
  overlay?: ReactNode
  /** Float OVER the content instead of sitting on a band of its own: no background, no divider,
   *  and clicks pass through everywhere but the box itself — the Changes tab, where the diff and
   *  the file tree should stay visible around and behind the composer. */
  floating?: boolean
  className?: string
  style?: CSSProperties
  ref?: Ref<HTMLDivElement>
}) {
  return (
    <div
      ref={ref}
      data-slot="thread-dock"
      data-floating={floating || undefined}
      style={style}
      className={cn(
        'sticky bottom-[var(--kb,0px)] z-10 bg-background px-3 pt-1 pb-2 max-md:border-t max-md:border-border md:px-6 md:pt-1.5 md:pb-4',
        floating && 'pointer-events-none bg-transparent max-md:border-t-0 [&_[data-slot=composer]]:shadow-lg',
        className,
      )}
    >
      {overlay}
      <div
        className={cn(
          'mx-auto flex w-full max-w-[var(--measure)] flex-col gap-1.5 md:gap-2.5',
          floating && 'pointer-events-auto',
        )}
      >
        {children}
      </div>
    </div>
  )
}
