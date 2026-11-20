import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { mergeRun } from './events'
import { markRunSeen, markRunUnseen, patchRun } from './client'
import { type ApiRun, type PatchRunInput, type RunRecord } from '@open-mercato/cezar-api-client'
import { queryKeys } from './queries-keys'
import { workspaceQueryKeys } from './queries-workspace-keys'

/** Rename a run (#389): `PATCH /api/runs/:id`. Invalidates `runs.*` so the list and the detail
 *  view refetch the authoritative record. The run header's inline title edit sits on this. */
export function usePatchRun(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (patch: PatchRunInput) => patchRun(id, patch),
    onSuccess: (updated) => {
      writePatchedRunToCaches(queryClient, updated)
      void queryClient.invalidateQueries({ queryKey: queryKeys.runs.all })
    },
  })
}

/** Put a successful rename receipt into every project-scoped cache before refetching. */
export function writePatchedRunToCaches(queryClient: QueryClient, updated: RunRecord): void {
  queryClient.setQueryData<ApiRun[]>(queryKeys.runs.list(), (list) =>
    list?.map((current) => (current.id === updated.id ? mergeRun(current, updated) : current)),
  )
  queryClient.setQueryData<ApiRun>(queryKeys.runs.detail(updated.id), (current) =>
    current ? mergeRun(current, updated) : updated,
  )
  invalidateRunsIndex(queryClient)
}

/**
 * Mark the WORKSPACE run index stale after a change to one run's read state.
 *
 * The index (`GET /workspace/runs-index`) is a third cache, independent of the project-scoped
 * run list and detail these mutations patch, and it has a 30s staleTime. Without this, opening an
 * unread task from the global Tasks page and coming straight back showed it STILL unread until
 * the next poll or a refresh — which reads as "the click did not work".
 *
 * Invalidate rather than patch, deliberately. Patching would need the run's project id (the index
 * keys on `projectId + id`, because a run id is only unique inside one project), and this
 * mutation knows a run only by id — deriving the project from the router would couple a data hook
 * to a `<Router>` that its own unit tests, and any non-routed caller, do not provide. Nothing is
 * observing the index while you are in a thread, so this costs no request: it simply means the
 * global page's next mount reads the truth instead of a stale snapshot.
 */
function invalidateRunsIndex(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.runsIndex })
}

/**
 * Mark one run read (#unread-done-items): `POST /api/runs/:id/read`. Opening a finished task's
 * thread fires this so the unread dot clears without waiting for the round-trip — the list and
 * detail caches are stamped with `seenAt` optimistically, then reconciled to the server's exact
 * value (which also arrives independently over the `run` SSE). On error the optimistic stamp is
 * rolled back, so a run that could not be marked read honestly stays unread.
 */
export function useMarkRunSeen() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => markRunSeen(id),
    onMutate: async (id: string) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.runs.list() })
      await queryClient.cancelQueries({ queryKey: queryKeys.runs.detail(id) })
      const prevList = queryClient.getQueryData<RunRecord[]>(queryKeys.runs.list())
      const prevDetail = queryClient.getQueryData<RunRecord>(queryKeys.runs.detail(id))
      const now = new Date().toISOString()
      queryClient.setQueryData<RunRecord[]>(queryKeys.runs.list(), (list) =>
        list?.map((run) => (run.id === id ? { ...run, seenAt: now } : run)),
      )
      queryClient.setQueryData<RunRecord>(queryKeys.runs.detail(id), (run) =>
        run ? { ...run, seenAt: now } : run,
      )
      return { prevList, prevDetail, id }
    },
    onError: (_error, id, context) => {
      if (context?.prevList) queryClient.setQueryData(queryKeys.runs.list(), context.prevList)
      if (context?.prevDetail) queryClient.setQueryData(queryKeys.runs.detail(id), context.prevDetail)
    },
    onSuccess: (updated) => {
      const stampReceipt = (run: RunRecord): RunRecord =>
        run.id === updated.id ? { ...run, seenAt: updated.seenAt } : run
      queryClient.setQueryData<RunRecord[]>(queryKeys.runs.list(), (list) => list?.map(stampReceipt))
      queryClient.setQueryData<RunRecord>(queryKeys.runs.detail(updated.id), (current) =>
        current ? stampReceipt(current) : updated,
      )
      invalidateRunsIndex(queryClient)
    },
  })
}

/**
 * Put one finished run back to unread (#775): `POST /api/runs/:id/unread`. The exact inverse of
 * `useMarkRunSeen`, down to the cache choreography — both caches cancelled so an in-flight
 * refetch cannot re-stamp the receipt after the optimistic write, `seenAt` *cleared* instead of
 * stamped, and a guarded rollback so a run that could not be marked unread honestly stays read
 * (which is also the mixed-version failure mode: an older server 404s this route, and the user
 * sees the marker not come back rather than a cockpit lying about the server's state).
 *
 * Clearing is spelled as a rest-destructure rather than `seenAt: undefined`: the reader is
 * `isUnread`, which keys on the field being absent, and an explicit `undefined` would survive
 * into a record shape the server never writes.
 */
export function useMarkRunUnseen() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => markRunUnseen(id),
    onMutate: async (id: string) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.runs.list() })
      await queryClient.cancelQueries({ queryKey: queryKeys.runs.detail(id) })
      const prevList = queryClient.getQueryData<RunRecord[]>(queryKeys.runs.list())
      const prevDetail = queryClient.getQueryData<RunRecord>(queryKeys.runs.detail(id))
      queryClient.setQueryData<RunRecord[]>(queryKeys.runs.list(), (list) =>
        list?.map((run) => (run.id === id ? withoutReceipt(run) : run)),
      )
      queryClient.setQueryData<RunRecord>(queryKeys.runs.detail(id), (run) =>
        run ? withoutReceipt(run) : run,
      )
      return { prevList, prevDetail, id }
    },
    onError: (_error, id, context) => {
      if (context?.prevList) queryClient.setQueryData(queryKeys.runs.list(), context.prevList)
      if (context?.prevDetail) queryClient.setQueryData(queryKeys.runs.detail(id), context.prevDetail)
    },
    onSuccess: (updated) => {
      const clearReceipt = (run: RunRecord): RunRecord =>
        run.id === updated.id ? withoutReceipt(run) : run
      queryClient.setQueryData<RunRecord[]>(queryKeys.runs.list(), (list) => list?.map(clearReceipt))
      queryClient.setQueryData<RunRecord>(queryKeys.runs.detail(updated.id), (current) =>
        current ? clearReceipt(current) : updated,
      )
      invalidateRunsIndex(queryClient)
    },
  })
}

/** A copy of the record with the read receipt gone — the optimistic half of `useMarkRunUnseen`. */
function withoutReceipt(run: RunRecord): RunRecord {
  const { seenAt: _dropped, ...rest } = run
  return rest
}
