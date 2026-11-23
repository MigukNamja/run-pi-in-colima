import { useMutation, useQueryClient } from '@tanstack/react-query'
import { FileDiffIcon, GitCommitHorizontalIcon } from 'lucide-react'
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ComponentProps } from 'react'
import { useParams, useSearchParams } from 'react-router'

import { ApiError, getRunFile, openRunFileInApp, runFileRawUrl } from '@/api/client'
import { queryKeys, useHealth, useRepo, useRun, useRunChanges } from '@/api/queries'
import type { ApiRun, ChangedFile } from '@open-mercato/cezar-api-client'
import { CenteredState } from '@/components/centered-state'
import { canPreviewMarkdown, Diff, type DiffHandle, type DiffMode, type DiffRevealTarget } from '@/components/diff'
import { toast } from '@/components/ui/toaster'
import { gitActionPolicy, type GitActionId } from '@/lib/git-actions'
import { useIsDesktop } from '@/lib/use-desktop'

import { useDiffComments } from '../task-thread/diff-comments'
import { useContinueAction } from '../task-thread/follow-up-engine'
import { revealFromSearch } from '../task-thread/review-comments-block'
import { TaskComposer, TaskDock } from '../task-thread/task-composer'
import { useDraft } from '../task-thread/thread-draft'
import { useKeyboardInsetVar } from '@/lib/keyboard-inset'
import { isRunActive } from '../task-thread/run-actions'
import { cn } from '@/lib/utils'
import { useRememberedState } from '@/lib/view-memory'
import { RunHeader } from '../task-thread/run-header'
import { RunUsage } from '../task-thread/run-usage'
import { ChangesTree } from './changes-tree'
import { TreePaneResizeHandle, treePaneWidthProps, useTreePaneWidth } from './tree-pane-resize'
import { buildFileTree } from './file-tree'
import { GitTabLoadError, GitTabLoading } from './git-tab-loading'
import { GitToolbar } from './git-toolbar'
import type { DiffNewLineComment } from '@/components/diff/types'
import { trackDiffCommentAdded } from '@/lib/telemetry'

/**
 * `/tasks/:id/changes` — the session git view's Changes tab (spec §"Session git view —
 * Changes & Files tabs (#390)", R5 Step 1.5): the run header with the Changes tab active,
 * the git action toolbar (rendered VERBATIM from `gitActionPolicy` — the rules live there),
 * the collapsible file tree, and the `<Diff>` facade over `GET /api/runs/:id/changes`.
 *
 * Below `md` the view forces unified+wrap (spec: "unified+wrap forced <md") and hides the
 * tree — the per-file sticky headers carry the file names, and a 360px phone has no honest
 * room for a second column.
 *
 * From `md` up the view is a SPLIT layout, in CSS alone: the route fills `main` (`md:h-full`), the
 * header and toolbar keep their natural height, and the body below is two columns that each scroll
 * on their own. Nothing is sized from the header (#918, and the takeover line that outgrew a
 * hard-coded `10rem` offset), so a header of any height can neither clip the tree nor cover a
 * diff file header. Below `md` the page scrolls as one, as before.
 */
export function TaskChangesRoute() {
  const { id } = useParams<{ id: string }>()
  const run = useRun(id)

  if (run.isPending) return <GitTabLoading tab="changes" />
  if (run.isError) return <GitTabLoadError tab="changes" error={run.error} />
  return <ChangesView key={run.data.id} run={run.data} />
}

export function ChangesView({
  run,
  embedded = false,
  stateKey,
}: {
  run: ApiRun
  /** `embedded` drops the run header for a task-workspace column (spec `2026-10-07-task-workspace` §5.1);
   *  `stateKey` remembers the selection across layout switches (`lib/view-memory.ts`). */
  embedded?: boolean
  stateKey?: string
}) {
  const health = useHealth()
  const repo = useRepo()
  const changes = useRunChanges(run.id, isRunActive(run.status))
  const desktop = useIsDesktop()

  const [mode, setMode] = useState<DiffMode>('unified')
  const [wrap, setWrap] = useState(false)
  const [preview, setPreview] = useState(false)
  const [selected, setSelected] = useRememberedState<string | null>(stateKey, null)
  const diffRef = useRef<DiffHandle | null>(null)
  const treePaneRef = useRef<HTMLElement | null>(null)
  const [treeWidth, setTreeWidth] = useTreePaneWidth()
  const treeWidthProps = treePaneWidthProps(treeWidth)
  const diffComments = useDiffComments(run.id)
  const { add: addDiffComment } = diffComments
  const addComment = useCallback(
    (comment: DiffNewLineComment) => {
      const added = addDiffComment(comment)
      if (added) trackDiffCommentAdded(comment.start ? 'multi_line' : 'single_line')
      return added
    },
    [addDiffComment],
  )
  const commentCount = diffComments.comments.length
  const composerDraft = useDraft(run.id, 'composer')
  const [sending, setSending] = useState(false)
  const [dockHeld, setDockHeld] = useState(false)
  if (commentCount > 0 && !dockHeld) setDockHeld(true)
  if (dockHeld && commentCount === 0 && !composerDraft.hasDraft && !sending) setDockHeld(false)
  const showDock = commentCount > 0 || sending || (dockHeld && composerDraft.hasDraft)
  const [dockHeight, setDockHeight] = useState(0)
  const dockRef = useCallback((element: HTMLDivElement | null) => {
    if (!element) {
      setDockHeight(0)
      return
    }
    setDockHeight(element.offsetHeight)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => setDockHeight(element.offsetHeight))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const commentCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const comment of diffComments.comments) counts.set(comment.path, (counts.get(comment.path) ?? 0) + 1)
    return counts
  }, [diffComments.comments])

  const queryClient = useQueryClient()
  const invalidateRuns = () => queryClient.invalidateQueries({ queryKey: queryKeys.runs.all })
  const onError = (error: Error) => toast(error.message, { tone: 'danger' })

  const openImage = useMutation({
    mutationFn: (path: string) => openRunFileInApp(run.id, path),
    onError,
  })

  const changesRefused = changes.isError && changes.error instanceof ApiError && changes.error.status === 409

  const files = changes.data?.files ?? NO_FILES
  const baseSha = changes.data?.baseSha
  const diffFiles = useDeferredValue(files, NO_FILES)
  const diffRendering = diffFiles !== files
  const diffShown = !changes.isPending && !changes.isError && files.length > 0
  const tree = useMemo(() => buildFileTree(files), [files])
  const hasMarkdown = useMemo(() => files.some(canPreviewMarkdown), [files])

  const effectiveMode: DiffMode = desktop ? mode : 'unified'
  const effectiveWrap = desktop ? wrap : true

  type Jump = { path: string } | DiffRevealTarget
  const jump = useCallback((target: Jump) => {
    const handle = diffRef.current
    if ('side' in target && handle?.reveal) handle.reveal(target)
    else handle?.scrollToPath(target.path)
  }, [])
  const [pendingJump, setPendingJump] = useState<Jump | null>(null)
  const jumpOrWait = useCallback(
    (target: Jump) => {
      if (diffRef.current && !diffRendering) jump(target)
      else setPendingJump(target)
    },
    [diffRendering, jump],
  )
  useEffect(() => {
    if (pendingJump === null || diffRendering) return
    let tries = 0
    const timer = setInterval(() => {
      if (!diffRef.current && ++tries < 40) return
      clearInterval(timer)
      jump(pendingJump)
      setPendingJump(null)
    }, 75)
    return () => clearInterval(timer)
  }, [diffRendering, jump, pendingJump])
  const selectFile = (path: string) => {
    setSelected(path)
    jumpOrWait({ path })
  }
  /** To one comment or line — the exact spot, not the top of its file — wherever the renderer can. */
  const revealOrScroll = useCallback(
    (target: DiffRevealTarget) => {
      setSelected(target.path)
      jumpOrWait(target)
    },
    [jumpOrWait, setSelected],
  )

  const [searchParams] = useSearchParams()
  const searchTarget = useMemo(() => revealFromSearch(searchParams), [searchParams])
  const revealed = useRef<string | null>(null)
  useEffect(() => {
    if (!searchTarget || !diffShown || diffRendering) return
    const key = searchParams.toString()
    if (revealed.current === key) return
    let tries = 0
    const timer = setInterval(() => {
      if (!diffRef.current && ++tries < 40) return
      clearInterval(timer)
      revealed.current = key
      revealOrScroll(searchTarget)
    }, 75)
    return () => clearInterval(timer)
  }, [diffRendering, diffShown, revealOrScroll, searchParams, searchTarget])

  return (
    <div data-route="task-changes" className={cn('flex min-h-full flex-col md:h-full', embedded && '@container')}>
      {embedded ? null : <RunHeader run={run} tab="changes" />}

      <GitToolbar
        branch={run.branch}
        stat={changes.data?.stat}
        mode={effectiveMode}
        wrap={effectiveWrap}
        preview={preview}
        onModeChange={setMode}
        onWrapChange={setWrap}
        onPreviewChange={hasMarkdown ? setPreview : undefined}
      />

      {changes.data?.repointedHead ? (
        <p data-slot="repointed-head-note" className="border-b px-4 py-2 text-label text-muted-foreground md:px-6">
          HEAD is on <code>{changes.data.repointedHead.headBranch}</code>, not this task&apos;s branch{' '}
          <code>{changes.data.repointedHead.taskBranch}</code> — showing only what this task changed there.
        </p>
      ) : null}

      {changes.isPending ? (
        <p data-slot="changes-loading" className="px-4 py-6 text-center text-label text-soft-foreground md:px-6">
          Loading changes…
        </p>
      ) : changes.isError ? (
        <CenteredState
          icon={changesRefused ? <FileDiffIcon /> : <GitCommitHorizontalIcon />}
          tone={changesRefused ? 'neutral' : 'danger'}
          heading="h2"
          title={changesRefused ? 'No changes to show' : 'Could not load the changes'}
          subtitle={changes.error.message}
        />
      ) : files.length === 0 ? (
        <CenteredState
          icon={<FileDiffIcon />}
          tone="neutral"
          heading="h2"
          title="No changes yet"
          subtitle="The worktree matches its base branch. Changes appear here as the agent works."
        />
      ) : (
        <div
          className="flex min-h-0 flex-1 gap-5 px-4 py-4 max-md:pb-[calc(1rem_+_var(--changes-dock,0px))] md:px-6 md:py-0"
          style={{ '--changes-dock': `${showDock ? dockHeight : 0}px` } as React.CSSProperties}
        >
          {}
          <aside
            ref={treePaneRef}
            data-slot="changes-tree-pane"
            style={treeWidthProps.style}
            className={cn(
              'hidden w-60 max-w-[60%] shrink-0 overflow-y-auto overscroll-contain pt-4 pb-[calc(1rem_+_var(--changes-dock,0px))]',
              embedded ? 'md:@xl:block @4xl:w-72' : 'md:block lg:w-72',
              treeWidthProps.className,
            )}
          >
            <ChangesTree root={tree} selected={selected} onSelect={selectFile} commentCounts={commentCounts} />
          </aside>
          <TreePaneResizeHandle
            paneRef={treePaneRef}
            width={treeWidth}
            onWidthChange={setTreeWidth}
            className={cn('hidden', embedded ? 'md:@xl:block' : 'md:block')}
          />
          {}
          <div
            data-slot="diff-pane"
            data-diff-scroller={desktop ? '' : undefined}
            className="min-w-0 flex-1 md:overflow-y-auto md:overscroll-contain"
          >
            {diffFiles.length === 0 ? (
              <p data-slot="diff-rendering" className="px-1 pt-4 text-label text-soft-foreground">
                Rendering {files.length.toLocaleString()} {files.length === 1 ? 'file' : 'files'}…
              </p>
            ) : (
              <Diff
                key={run.id}
                files={diffFiles}
                viewRef={diffRef}
                mode={effectiveMode}
                wrap={effectiveWrap}
                preview={desktop && hasMarkdown && preview}
                loadFileText={(path) => loadWorktreeText(run.id, path)}
                imageSrc={(path) => runFileRawUrl(run.id, path)}
                oldImageSrc={baseSha ? (path) => runFileRawUrl(run.id, path, baseSha) : undefined}
                onOpenInApp={
                  health.data?.capabilities.localHandoff ? (path) => openImage.mutate(path) : undefined
                }
                comments={diffComments.comments}
                onAddComment={diffComments.ready ? addComment : undefined}
                onEditComment={diffComments.update}
                onRemoveComment={diffComments.remove}
                className="min-w-0 md:pt-4 md:pb-[calc(1rem_+_var(--changes-dock,0px))] [&_[data-slot=diff-comment-editor]]:scroll-mb-[var(--changes-dock,0px)] [&_[data-slot=diff-line-comment]]:scroll-mb-[var(--changes-dock,0px)] [&_[data-slot=diff-line]]:scroll-mb-[var(--changes-dock,0px)]"
              />
            )}
          </div>
        </div>
      )}

      {showDock ? (
        <TaskDock
          ref={dockRef}
          floating
          className="mt-auto"
          style={{ marginTop: diffShown && dockHeight ? -dockHeight : undefined }}
        >
          <DockedComposer
            run={run}
            draft={composerDraft}
            diffComments={diffComments}
            onSendingChange={setSending}
            onOpenComment={(comment) =>
              revealOrScroll({ path: comment.path, side: comment.side, line: comment.line, commentId: comment.id })
            }
            getMentionCandidates={() => files.map((file) => file.path)}
          />
        </TaskDock>
      ) : null}

    </div>
  )
}

/**
 * The composer as the Changes tab docks it. Its own component so that what only a VISIBLE
 * composer needs — the continue engine's queries (runner models, accounts, providers) and the
 * iOS keyboard tracking behind the dock's `bottom: var(--kb)` — runs only while the dock is shown,
 * not on every visit to the tab.
 */
function DockedComposer(props: Omit<ComponentProps<typeof TaskComposer>, 'continueAction'>) {
  const continueAction = useContinueAction(props.run)
  useKeyboardInsetVar()
  const { run } = props
  const continuable =
    !isRunActive(run.status) && run.status !== 'queued' && continueAction.available && continueAction.canContinue
  return (
    <>
      <TaskComposer {...props} continueAction={continueAction} />
      {}
      <div data-slot="changes-usage" className="flex justify-end px-1">
        <RunUsage run={run} continuationEngine={continuable ? continueAction.pills : undefined} />
      </div>
    </>
  )
}

/** One stable empty list: `useDeferredValue` re-renders on every new identity it is handed. */
const NO_FILES: ChangedFile[] = []

/** The facade's expandable-context source: the file's current text from the worktree, or
 *  null wherever the server can't honestly serve it (dir, binary, too large, gone). */
async function loadWorktreeText(runId: string, path: string): Promise<string | null> {
  try {
    const entry = await getRunFile(runId, path)
    if (entry.type !== 'file' || entry.binary || entry.tooLarge) return null
    return entry.content ?? null
  } catch {
    return null
  }
}
