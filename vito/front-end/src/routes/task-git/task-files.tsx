import { FolderTreeIcon, TriangleAlertIcon } from 'lucide-react'
import { useRef } from 'react'
import { useParams } from 'react-router'

import { ApiError } from '@/api/client'
import { useRun, useRunFile } from '@/api/queries'
import type { ApiRun } from '@open-mercato/cezar-api-client'
import { CenteredState } from '@/components/centered-state'
import { useIsDesktop } from '@/lib/use-desktop'

import { cn } from '@/lib/utils'
import { useRememberedState } from '@/lib/view-memory'
import { RunHeader } from '../task-thread/run-header'
import { FilePreview } from './file-preview'
import { FilesTree } from './files-tree'
import { GitTabLoadError, GitTabLoading } from './git-tab-loading'
import { TreePaneResizeHandle, treePaneWidthProps, useTreePaneWidth } from './tree-pane-resize'

/**
 * `/tasks/:id/files` — the session git view's read-only worktree browser (spec §"Session git
 * view — Changes & Files tabs (#390)", R5 Step 1.6): the run header with the Files tab
 * active, the lazily-loaded directory tree over `GET /api/runs/:id/files?path=`, and the
 * preview pane (Shiki text, inline images, honest too-large/binary states).
 *
 * Layout follows the Changes tab's conventions: tree left, pane right on md-and-up; below
 * `md` the columns stack (tree first) — unlike Changes, the tree cannot be hidden on phones
 * because it is the only way to pick a file.
 */
export function TaskFilesRoute() {
  const { id } = useParams<{ id: string }>()
  const run = useRun(id)

  if (run.isPending) return <GitTabLoading tab="files" />
  if (run.isError) return <GitTabLoadError tab="files" error={run.error} />
  return <FilesView key={run.data.id} run={run.data} />
}

export function FilesView({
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
  const root = useRunFile(run.id, '')
  const [selected, setSelected] = useRememberedState<string | null>(stateKey, null)
  const desktop = useIsDesktop()
  const treePaneRef = useRef<HTMLElement | null>(null)
  const [treeWidth, setTreeWidth] = useTreePaneWidth()
  const treeWidthProps = treePaneWidthProps(treeWidth)

  const refused = root.isError && root.error instanceof ApiError && root.error.status === 409

  return (
    <div data-route="task-files" className={cn('flex min-h-full flex-col md:h-full', embedded && '@container')}>
      {embedded ? null : <RunHeader run={run} tab="files" />}

      {root.isPending ? (
        <p data-slot="files-loading" className="px-4 py-6 text-center text-label text-soft-foreground md:px-6">
          Loading files…
        </p>
      ) : root.isError ? (
        <CenteredState
          icon={refused ? <FolderTreeIcon /> : <TriangleAlertIcon />}
          tone={refused ? 'neutral' : 'danger'}
          heading="h2"
          title={refused ? 'No files to browse' : 'Could not load the files'}
          subtitle={root.error.message}
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-5 px-4 py-4 md:flex-row md:px-6 md:py-0">
          {}
          <aside
            ref={treePaneRef}
            data-slot="files-tree-pane"
            style={treeWidthProps.style}
            className={cn(
              'w-full shrink-0 md:max-w-[60%] md:overflow-y-auto md:overscroll-contain md:py-4',
              embedded ? 'md:w-44 @xl:w-60 @4xl:w-72' : 'md:w-60 lg:w-72',
              treeWidthProps.className,
            )}
          >
            <FilesTree runId={run.id} selected={selected} onSelect={setSelected} />
          </aside>
          <TreePaneResizeHandle
            paneRef={treePaneRef}
            width={treeWidth}
            onWidthChange={setTreeWidth}
            className="hidden md:block"
          />
          {}
          <div
            data-slot="file-preview-pane"
            {...(desktop ? { role: 'region', 'aria-label': 'File preview', tabIndex: 0 } : {})}
            className="min-w-0 flex-1 md:overflow-y-auto md:overscroll-contain"
          >
            {}
            <div className="md:py-4">
              <FilePreview source={{ kind: 'run', runId: run.id }} path={selected} className="min-w-0" />
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
