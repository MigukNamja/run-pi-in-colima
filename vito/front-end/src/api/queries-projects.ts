import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { browseFs, getProjects, registerProject, removeProject, updateProject } from './client'
import { normalizeTagsForDisplay } from '@/lib/project-tags'
import { type ProjectListEntry, type ProjectsResponse, type UpdateProjectInput } from '@open-mercato/cezar-api-client'
import { workspaceQueryKeys } from './queries-workspace-keys'

/** The workspace project registry (`GET /api/projects`): the `/p/:projectId` route gate's
 *  known/unknown answer, the boot slug behind the `/p/default` alias, and the list the
 *  unknown-project screen offers. Step 3.3's sidebar reads it too. */
export function useProjects() {
  return useQuery({
    queryKey: workspaceQueryKeys.projects,
    queryFn: ({ signal }) => getProjects({ signal }),
  })
}

/** One directory listing for the add-project folder picker (step 4.2). `path: null` asks for
 *  the browse root. Retries are off: the interesting failures here are the deliberate 400/404s
 *  (outside the root, no such directory) — re-asking cannot change those answers, and the
 *  dialog shows the server's own words instead. */
export function useFsBrowse(path: string | null, showHidden = false) {
  return useQuery({
    queryKey: workspaceQueryKeys.fsBrowse(path, showHidden),
    queryFn: ({ signal }) => browseFs(path ?? undefined, { signal, showHidden }),
    retry: false,
  })
}

/**
 * Register a browsed folder (`POST /api/projects`, step 4.2).
 *
 * Invalidates the registry so the sidebar grows the new project WITHOUT a reload — the caller
 * navigates to `/p/<id>/` on success, and the `/p/:projectId` route gate reads that same query
 * to decide the id is known, so a stale list would bounce a just-added project to the
 * unknown-project screen.
 *
 * A 409 (already registered) resolves rather than rejects — see `registerProject` in client.ts;
 * the caller navigates to the existing entry either way.
 */
export function useRegisterProject() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (root: string) => registerProject(root),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.projects }),
  })
}

/**
 * Clone a GitHub repo into the checkout root and register it (`POST /api/projects/checkout`,
 * step 4.3). Same registry invalidation as `useRegisterProject` and for the same reason — the
 * caller navigates to `/p/<id>/`, and the route gate reads that query to decide the id is known.
 *
 * No retry: a clone is a long, side-effecting call. Re-running it after a failure would race
 * the server's own cleanup of the partial directory and land on the 409 instead of the real
 * error, which is precisely the confusing outcome the cleanup exists to prevent.
 */
/**
 * Deregister a project (`DELETE /api/projects/:projectId`, step 4.4 — Settings → Projects).
 *
 * Same registry invalidation as the two add paths, for the mirror reason: the sidebar must
 * LOSE the group without a reload. The server also emits `project-removed` on the workspace
 * stream, which invalidates the same key for every OTHER open tab (global-events.tsx) — this
 * one is for the tab that pressed the button, whose own answer arrives before the event.
 *
 * No retry: the interesting failures are the deliberate 409s (running tasks, the boot
 * project), and re-asking cannot change those answers.
 *
 * The invalidation is deliberately NOT returned: TanStack awaits a promise a mutation callback
 * returns before running the per-call ones, so returning it would make the caller's `onSuccess`
 * wait for the registry REFETCH. Settings → General removes the project its own URL names and
 * navigates away in that callback — gating that on a second round-trip leaves the user on a page
 * for a project that no longer exists for as long as the refetch takes.
 */
export function useRemoveProject() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (projectId: string) => removeProject(projectId),
    retry: false,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.projects })
    },
  })
}

/**
 * Edit one registry entry — the per-project concurrency ceiling (spec 2026-07-22) and the
 * grouping tags — from Settings → Projects.
 *
 * **Optimistic, and that is load-bearing rather than cosmetic.** The editors are bound to the
 * server value with no local mirror, so between the PATCH and the refetch the cached project
 * still holds the OLD list. Adding two tags in a row therefore read the stale list twice and the
 * second save overwrote the first: click `api`, click `web`, and `api` was gone — the whole list
 * is replaced wholesale, so a stale read is a silent deletion, not a stale display.
 *
 * Writing the new value into the cache immediately closes that window: the next click composes on
 * top of it. The server's own answer then replaces the row (it is the authority on normalization),
 * and the final invalidate re-reads the registry. A failure rolls the snapshot back, so a refused
 * edit leaves the row exactly as it was.
 *
 * No retry — an out-of-range value or unknown id (400/404) is a deterministic refusal re-asking
 * cannot change.
 */
export function useUpdateProject() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (variables: { id: string } & UpdateProjectInput) => {
      const { id, ...patch } = variables
      return updateProject(id, patch)
    },
    retry: false,
    onMutate: async ({ id, ...patch }) => {
      await queryClient.cancelQueries({ queryKey: workspaceQueryKeys.projects })
      const previous = queryClient.getQueryData<ProjectsResponse>(workspaceQueryKeys.projects)
      queryClient.setQueryData<ProjectsResponse>(workspaceQueryKeys.projects, (current) =>
        current === undefined
          ? current
          : {
              ...current,
              projects: current.projects.map((project) =>
                project.id === id ? applyProjectPatch(project, patch) : project,
              ),
            },
      )
      return { previous }
    },
    onError: (_error, _variables, context) => {
      if (context?.previous) {
        queryClient.setQueryData(workspaceQueryKeys.projects, context.previous)
      }
    },
    onSuccess: ({ project: updated }) => {
      queryClient.setQueryData<ProjectsResponse>(workspaceQueryKeys.projects, (current) =>
        current === undefined
          ? current
          : {
              ...current,
              projects: current.projects.map((project) =>
                project.id === updated.id ? updated : project,
              ),
            },
      )
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.projects }),
  })
}

/** One registry entry with a PATCH body applied — the same per-key rule the route follows: a
 *  field changes only when the body NAMED it, and `null` (or, for tags, an empty list) clears. */
function applyProjectPatch(
  project: ProjectListEntry,
  patch: UpdateProjectInput,
): ProjectListEntry {
  const { maxParallel: _mp, tags: _tags, ...rest } = project
  const next: ProjectListEntry = { ...rest }
  const maxParallel = 'maxParallel' in patch ? patch.maxParallel : project.maxParallel
  if (maxParallel !== null && maxParallel !== undefined) next.maxParallel = maxParallel
  const tags = 'tags' in patch && patch.tags !== undefined ? patch.tags : project.tags
  const normalized = tags === null || tags === undefined ? [] : normalizeTagsForDisplay(tags)
  if (normalized.length > 0) next.tags = normalized
  return next
}
