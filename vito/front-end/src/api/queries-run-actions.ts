import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ApiError, continueRun, continueProjectRun, editQueuedMessage, pinProjectRun, pinRun, archiveProjectRun, archiveRun, removeQueuedMessage, sendMessage, sendProjectRunMessage, type ContinueOptions } from './client'
import { type MessageInput, type TaskActionSurface } from '@open-mercato/cezar-api-client'
import { queryKeys } from './queries-keys'

/**
 * Pin one task to the top of its project's list, or unpin it (#935) — `POST /api/runs/:id/pin`.
 *
 * Invalidate rather than patch, like the header's archive and unlike the read receipt: the answer
 * moves the row between buckets, so the list has to be re-bucketed from the authoritative record
 * anyway, and a pin is not fired at the busy moment a run finishes (the race that makes the
 * receipt hooks patch a single field instead).
 *
 * Both parameters exist for the multi-project sidebar, which paints a quick-list per REGISTERED
 * project and therefore acts on rows outside the scope the URL names:
 *  - `projectId` sends the request to the run's OWN project (`queryScope()` would name whichever
 *    project the page is standing in, which 404s — or, with a colliding run id, pins the wrong
 *    task). Absent is the ordinary case: the caller is already inside the run's project.
 *  - `cacheScope` is the key that project's run list is cached under. It is NOT always the
 *    project id: `useProjectRuns` caches the boot project under `'default'`, because that is the
 *    scope it mounts unscoped under, and invalidating `[<bootId>, 'runs']` would leave the
 *    sidebar's boot group showing the pre-pin order.
 *
 * `surface` names the button for telemetry (`task_pinned`'s label).
 */
export function usePinRun(surface: TaskActionSurface, projectId?: string, cacheScope?: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, pinned, surface: via }: { id: string; pinned: boolean; surface?: TaskActionSurface }) =>
      projectId === undefined
        ? pinRun(id, pinned, via ?? surface)
        : pinProjectRun(projectId, id, pinned, via ?? surface),
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: cacheScope === undefined ? queryKeys.runs.all : ([cacheScope, 'runs'] as const),
      }),
  })
}

/** Archive or restore one run from a list row — `usePinRun`'s twin, same two parameters and the
 *  same invalidate-rather-than-patch rule (the answer moves the row between views). */
export function useArchiveRun(surface: TaskActionSurface, projectId?: string, cacheScope?: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, archived }: { id: string; archived: boolean }) =>
      projectId === undefined
        ? archiveRun(id, archived, surface)
        : archiveProjectRun(projectId, id, archived, surface),
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: cacheScope === undefined ? queryKeys.runs.all : ([cacheScope, 'runs'] as const),
      }),
  })
}

/** Deliver a reply into a live session (`POST /api/runs/:id/messages`). The transcript itself
 *  grows over SSE (`user-message`, then the agent's turn); the invalidation refreshes the
 *  record (status flips waiting → running). Errors are the CALLER's to surface — the composer
 *  restores the draft and toasts, so no toast fires here. A 409 ("session closed") still
 *  invalidates: it means the cached record claimed a live session the server no longer has, so
 *  the refetch flips the composer to its closed/Continue form instead of leaving it aimed at a
 *  session that will keep refusing. */
export function useSendMessage(id: string, projectId?: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (message: MessageInput) =>
      projectId === undefined ? sendMessage(id, message) : sendProjectRunMessage(projectId, id, message),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.runs.all }),
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.runs.all })
      }
    },
  })
}

/** Reopen a closed run's last agent session (`POST /api/runs/:id/continue`), starting it on an
 *  opening prompt. The sibling of `useSendMessage` for a run whose session has already ended:
 *  same invalidation (the record flips to `running`, the transcript grows over SSE) and the
 *  same contract that errors belong to the CALLER, so a refusal can be shown where the user
 *  acted. The thread composer keeps its own mutation (`useContinueAction`) because it also owns
 *  the runner/model pills; this hook is the plain "resume on the run's own engine" path. */
export function useContinueRun(id: string, projectId?: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (opts: ContinueOptions = {}) =>
      projectId === undefined ? continueRun(id, opts) : continueProjectRun(projectId, id, opts),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.runs.all }),
  })
}

/** Edit a message stacked on a queued run (`PATCH /api/runs/:id/queued-messages/:msgId`, #472).
 *  Invalidates `runs.*` so the thread re-renders from the authoritative record — the stack lives
 *  on the record, not in the event stream. Errors are the CALLER's to surface, as with
 *  `useSendMessage`: a 409 means the run started, and the bubble goes read-only on the next
 *  frame anyway. */
export function useEditQueuedMessage(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ msgId, message }: { msgId: string; message: MessageInput }) =>
      editQueuedMessage(id, msgId, message),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.runs.all }),
  })
}

/** Remove a message stacked on a queued run (`DELETE /api/runs/:id/queued-messages/:msgId`). */
export function useRemoveQueuedMessage(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (msgId: string) => removeQueuedMessage(id, msgId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.runs.all }),
  })
}
