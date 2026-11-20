import { useQuery } from '@tanstack/react-query'
import { getProjectRun, getProjectRuns, getRunTree, getRun, getRunChanges, getRunGitStatus, getRunDiff, getRunFile, getRuns, getRunsIndex } from './client'
import { type RunsIndexResponse, type ApiRun } from '@open-mercato/cezar-api-client'
import { queryKeys } from './queries-keys'
import { workspaceQueryKeys } from './queries-workspace-keys'

/** The authoritative run list. */
export function useRuns<TData = ApiRun[]>(select?: (runs: ApiRun[]) => TData) {
  return useQuery({
    queryKey: queryKeys.runs.list(),
    queryFn: ({ signal }) => getRuns({ signal }),
    select,
  })
}

/**
 * Every registered project's recent tasks, slim — the ⌘K palette's cross-project finder.
 *
 * `enabled` rather than always-on, and the palette passes `false` in a single-project workspace:
 * there is nothing to aggregate there, and the active project's own `useRuns()` entry (already
 * warm, and stream-patched) answers better than this snapshot could.
 *
 * ONE request for the whole registry, deliberately — the alternative, N `useProjectRuns` calls,
 * ships a full `RunRecord` per run (`steps[]` and all) times the registry, to render a title and
 * a dot. `staleTime` because a task search is a glance, not a live view: the palette mounts on
 * open, and re-opening it seconds later should not re-ask the whole workspace. The active
 * project's rows come from `useRuns()` anyway, so the live half of the list is never this stale.
 */
export function useRunsIndex(
  enabled = true,
  refetchIntervalMs?: number | ((data: RunsIndexResponse | undefined) => number | false),
) {
  return useQuery({
    queryKey: workspaceQueryKeys.runsIndex,
    queryFn: ({ signal }) => getRunsIndex({ signal }),
    enabled,
    staleTime: 30_000,
    ...(refetchIntervalMs === undefined
      ? {}
      : {
          refetchInterval:
            typeof refetchIntervalMs === 'function'
              ? (query: { state: { data: RunsIndexResponse | undefined } }) => refetchIntervalMs(query.state.data)
              : refetchIntervalMs,
        }),
  })
}

/**
 * One project's run list by EXPLICIT id — the sidebar's per-group task lists (step 3.3), which
 * must read projects the mounted scope cannot reach. Keyed `[projectId, 'runs', 'list']`: for
 * the ACTIVE project that is the very entry `useRuns()` fills and the stream patches, so the
 * two views share one cache; for any other project it is that project's own entry, kept fresh
 * by refetch-on-expand rather than by the stream (the stream filter applies only the active
 * scope's events). `enabled: false` parks the fetch — a COLLAPSED group costs one registry
 * row, never a runs request (spec, "40 registered projects" row) — while still reading any
 * cached answer, which is what lets a collapsed group keep its attention badge.
 *
 * `boot: true` aliases the key scope to `'default'`: the boot project mounts UNSCOPED
 * (routes.tsx keeps its legacy `/api/*` surface), so its main view and the SSE patcher both
 * live under the `'default'`-led keys — the boot group must read that SAME entry, or its list
 * and needs-you badge freeze at whatever the expand-time fetch answered. The fetch itself
 * still goes to `/api/p/<bootId>/runs`, which the server answers byte-identically (the
 * route-parity contract).
 */
export function useProjectRuns<TData = ApiRun[]>(
  projectId: string,
  enabled = true,
  boot = false,
  select?: (runs: ApiRun[]) => TData,
) {
  return useQuery({
    queryKey: [boot ? 'default' : projectId, 'runs', 'list'] as const,
    queryFn: ({ signal }) => getProjectRuns(projectId, { signal }),
    enabled,
    select,
  })
}

/**
 * A run list for a project chosen OUTSIDE `ProjectScopeProvider` (the app shell and command
 * palette live above the routed provider). Do not use `useRuns()` there: its key is read during
 * the shell render, while its fetch runs after the route provider has written the module scope,
 * which can cache project B's response under project A's key.
 */
export function useRunsForProject<TData = ApiRun[]>(
  projectId: string | null,
  bootProjectId: string | null | undefined,
  select?: (runs: ApiRun[]) => TData,
) {
  const selected = projectId === 'default' ? null : projectId
  const boot = selected === null || (bootProjectId != null && selected === bootProjectId)
  return useProjectRuns(boot ? 'default' : selected ?? 'default', true, boot, select)
}

/**
 * The authoritative single-run read, as options rather than a hook — so a caller that needs the
 * record RIGHT NOW (`queryClient.fetchQuery`, with its own `staleTime: 0`) asks the same question
 * at the same cache key as the thread's own `useRun`, and the answer lands in the cache every
 * mounted view already reads. Spelling it twice would mean a refetch that heals nothing.
 */
export function runQueryOptions(id: string) {
  return {
    queryKey: queryKeys.runs.detail(id),
    queryFn: ({ signal }: { signal: AbortSignal }) => getRun(id, { signal }),
  }
}

/** One run, authoritative. `id` may be absent while a route param is still unresolved. */
export function useRun(id: string | undefined) {
  return useQuery({
    ...runQueryOptions(id ?? ''),
    enabled: Boolean(id),
  })
}

/**
 * One run of a NAMED project — what a surface outside `/p/:projectId` has to use.
 *
 * `enabled` is the point as much as the project: the only caller is a panel that opens on hover
 * (the conflict chip's "Resolve conflicts"), and a table must not fetch a record per row for
 * panels nobody has opened. Keyed by the project, so the global page and that project's own page
 * share one cache entry rather than two spellings of the same run.
 */
export function useProjectRun(projectId: string | undefined, id: string | undefined, enabled = true) {
  return useQuery({
    queryKey: [projectId ?? 'default', 'runs', 'detail', id ?? ''] as const,
    queryFn: ({ signal }) => getProjectRun(projectId as string, id as string, { signal }),
    enabled: enabled && Boolean(projectId) && Boolean(id),
  })
}

export function useRunDiff(id: string | undefined) {
  return useQuery({
    queryKey: queryKeys.runs.diff(id ?? ''),
    queryFn: ({ signal }) => getRunDiff(id as string, { signal }),
    enabled: Boolean(id),
  })
}

/** The structured session diff behind the Changes tab (R5). A 409 (for example, a reclaimed
 *  worktree whose directory is unavailable) is a real answer, not a network hiccup — retrying
 *  cannot change it, so retries are off and the view renders the server's own reason. */
export function useRunChanges(id: string | undefined, live = false) {
  return useQuery({
    queryKey: queryKeys.runs.changes(id ?? ''),
    queryFn: ({ signal }) => getRunChanges(id as string, { signal }),
    enabled: Boolean(id),
    retry: false,
    refetchInterval: live ? 4000 : false,
    refetchOnWindowFocus: true,
    staleTime: 0,
  })
}

/** What the run's worktree has not published yet — the header's one git button reads it on
 *  every tab, so it is the cheap `git status` answer rather than `/changes` and its patches.
 *  Polled while the agent may still be writing; refetched on focus, like `useRunChanges`. */
export function useRunGitStatus(id: string, enabled: boolean, live = false) {
  return useQuery({
    queryKey: queryKeys.runs.gitStatus(id),
    queryFn: ({ signal }) => getRunGitStatus(id, { signal }),
    enabled,
    retry: false,
    refetchInterval: live ? 10_000 : false,
    refetchOnWindowFocus: true,
    staleTime: 0,
  })
}

/** A run's whole path index for the ⌘P palette's `#` file search. Read only while the palette is
 *  in that mode; same freshness override as `useRepoTree` — the agent may be adding files. */
export function useRunTree(id: string | undefined, enabled = true) {
  return useQuery({
    queryKey: queryKeys.runs.tree(id ?? ''),
    queryFn: ({ signal }) => getRunTree(id as string, { signal }),
    enabled: enabled && Boolean(id),
    retry: false,
    staleTime: 0,
  })
}

/** One worktree path for the Files tab (R5): the root/dir listings the tree lazy-loads and
 *  the file entries the preview renders. `path` is '' for the worktree root and `undefined`
 *  while nothing is selected. Like /changes, a 409 ("no worktree — …") is an answer retries
 *  cannot change, so retries are off. Cached per (run, path) — re-expanding a folder is free. */
export function useRunFile(id: string | undefined, path: string | undefined) {
  return useQuery({
    queryKey: queryKeys.runs.file(id ?? '', path ?? ''),
    queryFn: ({ signal }) => getRunFile(id as string, path as string, { signal }),
    enabled: Boolean(id) && path !== undefined,
    retry: false,
  })
}
