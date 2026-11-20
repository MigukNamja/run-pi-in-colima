import type { CheckoutProjectInput, CreateProjectInput, GithubOwnersResponse, RegisterProjectResponse, RemoveProjectResponse, UpdateProjectInput, UpdateProjectResponse } from '@open-mercato/cezar-api-client'
import { githubOwnersResponseSchema } from '@open-mercato/cezar-api-client'
import { ApiError, type ReadOptions, errorFor, parseJson } from './errors'
import { init } from './helpers'
import { cez, readBody, send, unwrap, unwrapValidated } from './transport'

/**
 * Register an existing folder (`POST /api/projects`, step 4.2).
 *
 * The one call in this module that does not funnel through `request()`: a 409 (already
 * registered) is NOT a failure for the add-project flow — the server answers it with the
 * EXISTING entry, which is exactly what the dialog needs to navigate to. Every other non-2xx
 * still becomes the same ApiError as anywhere else.
 */
export async function registerProject(root: string): Promise<RegisterProjectResponse> {
  const path = '/projects'
  const res = await send(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ root }),
  })
  const body = await readBody(res)
  const parsed = parseJson(body)
  const project = (parsed as { project?: unknown } | undefined)?.project
  if ((res.ok || res.status === 409) && project !== undefined && project !== null) {
    return parsed as RegisterProjectResponse
  }
  if (!res.ok) throw errorFor(res.status, res.statusText, body)
  throw new ApiError(res.status, `the cezar server answered ${path} without a project`)
}

/**
 * Clone a GitHub repo into the checkout root and register it (`POST /api/projects/checkout`,
 * step 4.3).
 *
 * On the typed client, unlike `registerProject` above: every non-2xx here IS a failure the dialog
 * must show (a 409 means the target folder exists, and there is no entry to navigate to), so
 * `unwrap`'s ordinary contract is the right one. It surfaces the server's `{ error }` string as
 * the ApiError message, which is exactly what the dialog renders — a clone fails for reasons only
 * the server can name.
 *
 * No timeout of our own: cloning a large repo legitimately takes minutes, and the request is
 * what the dialog waits on. Progress meanwhile comes from `checkout-progress` on the workspace
 * stream, keyed by `input.checkoutId`.
 */
export async function checkoutProject(input: CheckoutProjectInput): Promise<RegisterProjectResponse> {
  return unwrap(await cez.api.v1.projects.checkout.$post({ json: input }), '/projects/checkout')
}

/**
 * Create a new project — a fresh git repo, optionally backed by a new private GitHub repo
 * (`POST /api/projects/create`, spec 2026-09-29-create-new-project). Same contract as
 * `checkoutProject`: every non-2xx is a failure whose `{ error }` the dialog shows verbatim, and
 * progress arrives as `checkout-progress` keyed by `input.checkoutId`.
 */
export async function createProject(input: CreateProjectInput): Promise<RegisterProjectResponse> {
  return unwrap(await cez.api.v1.projects.create.$post({ json: input }), '/projects/create')
}

/** Who a new GitHub repository may belong to (`GET /api/projects/github-owners`). Workspace-level.
 *  Validated, not cast: the dialog iterates `owners`, so a body of another shape — a server
 *  started before the owner cards, a proxy — must reject the query rather than throw mid-render. */
export async function getGithubOwners(opts?: ReadOptions): Promise<GithubOwnersResponse> {
  return unwrapValidated(
    await cez.api.v1.projects['github-owners'].$get({}, init(opts)),
    '/projects/github-owners',
    githubOwnersResponseSchema,
  )
}

/**
 * Deregister a project (`DELETE /api/projects/:projectId`, step 4.4).
 *
 * Registry-only by contract — the server deletes NOTHING under the project root — so this
 * never needs an "are you sure you have a backup" ceremony beyond the pane's own confirm.
 * Ordinary `unwrap`: the 409s (running tasks, the boot project) are real failures whose
 * `{ error }` message is what the pane shows, and `errorFor` already surfaces it.
 */
export async function removeProject(projectId: string): Promise<RemoveProjectResponse> {
  return unwrap(
    await cez.api.v1.projects[':projectId'].$delete({ param: { projectId: encodeURIComponent(projectId) } }),
    `/projects/${encodeURIComponent(projectId)}`,
  )
}

/**
 * Set or clear a project's per-project concurrency ceiling
 * (`PATCH /api/v1/projects/:projectId`, spec 2026-07-22). `maxParallel: null`
 * clears the override back to "inherit the workspace cap"; an integer pins it.
 * The server applies the new ceiling live (semaphore refresh), so the answer is
 * the updated entry the pane swaps into its list.
 *
 * Deliberately NOT where a project's agent account is set — that is
 * `selectAgentProfile` (`PUT /api/v1/workspace/agent-profiles/selection`), so
 * the selection is stored beside the accounts it names.
 */
export async function updateProject(
  projectId: string,
  input: UpdateProjectInput,
): Promise<UpdateProjectResponse> {
  return unwrap(
    await cez.api.v1.projects[':projectId'].$patch({
      param: { projectId: encodeURIComponent(projectId) },
      json: input,
    }),
    `/projects/${encodeURIComponent(projectId)}`,
  )
}
