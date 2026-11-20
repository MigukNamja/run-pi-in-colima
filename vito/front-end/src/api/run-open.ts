import type { GitCommitResponse, GitPushResponse, GitStatusResponse, OpenInCliResponse, OpenProjectInResponse, OpenTargetsResponse, PickVariantResponse, RemoveTodoResponse, StartTodoInput, StartTodoResponse } from '@open-mercato/cezar-api-client'
import { queryScope } from '@open-mercato/cezar-api-client'
import { type ReadOptions } from './errors'
import { init, runPath } from './helpers'
import { cez, unwrap } from './transport'

/** Inbox "Dismiss" (spec 007): check the follow-up off — the server deletes the entry. */
export async function removeTodo(id: string): Promise<RemoveTodoResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].todos[':id'].$delete({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
    }),
    `/todos/${encodeURIComponent(id)}`,
  )
}

/**
 * The contract's optional `/todos/:id/start` body. Unlike `ContinueOptions`, an omitted
 * `runner`/`model`/`reasoningEffort` starts a NEW run on the host's defaults rather than keeping
 * an existing session. `prompt` is extra instructions appended to the suggestion.
 */
export type StartTodoOptions = NonNullable<StartTodoInput>

/** Inbox "Run" (spec 007): the server turns the entry into a task — a one-off single-step
 *  workflow around the suggested skill when it exists, plain quick-task otherwise — and
 *  answers 201 with the new run. 409 when the entry was already started. An optional
 *  runner/model/reasoningEffort picks the Codex engine settings and an optional `prompt` appends
 *  instructions; with neither, sends no body at all — the historic bodyless POST, kept for
 *  compatibility. */
export async function startTodo(
  id: string,
  opts: StartTodoOptions = {},
): Promise<StartTodoResponse> {
  const body = {
    ...(opts.runner !== undefined ? { runner: opts.runner } : {}),
    ...(opts.model !== undefined ? { model: opts.model } : {}),
    ...(opts.reasoningEffort !== undefined ? { reasoningEffort: opts.reasoningEffort } : {}),
    ...(opts.prompt !== undefined ? { prompt: opts.prompt } : {}),
  }
  return unwrap(
    await cez.api.v1.p[':projectId'].todos[':id'].start.$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
      json: Object.keys(body).length > 0 ? body : undefined,
    }),
    `/todos/${encodeURIComponent(id)}/start`,
  )
}

/** "Pick this one" (spec 010): the winner rests at `review` for the gate; the losers are
 *  cancelled if alive, archived, and their worktrees + branches removed. 409 while the picked
 *  variant is still active — the server's words come back verbatim in the ApiError. */
export async function pickVariant(groupId: string, runId: string): Promise<PickVariantResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].groups[':groupId'].pick.$post({
      param: { projectId: queryScope(), groupId: encodeURIComponent(groupId) },
      json: { runId },
    }),
    `/groups/${encodeURIComponent(groupId)}/pick`,
  )
}

/** Hand the session off to a real terminal (spec 003), in the run's worktree when it still
 *  exists. On 409 the ApiError's `command` carries the manual `cd … && <resume>` to copy. */
export async function openRunInCli(id: string): Promise<OpenInCliResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id']['open-in-cli'].$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
    }),
    runPath(id, '/open-in-cli'),
  )
}

/** The local editors / file-manager / terminal this machine can open a worktree in (#open-in).
 *  Empty in hosted mode (CEZ_REMOTE). */
export async function getOpenTargets(opts?: ReadOptions): Promise<OpenTargetsResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId']['open-targets'].$get(
      { param: { projectId: queryScope() } },
      init(opts),
    ),
    '/open-targets',
  )
}

/** Open the ACTIVE PROJECT's own folder in the chosen local app (Settings → "Project folder").
 *  No path travels: the server opens the scoped project's registered root. 400 for an app this
 *  machine does not have or a `cli:` handoff, 409 in hosted mode or when the launch failed. */
export async function openProjectIn(target: string): Promise<OpenProjectInResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId']['open-in'].$post({
      param: { projectId: queryScope() },
      json: { target },
    }),
    '/open-in',
  )
}

/** Open the run's worktree in the chosen local app. 409 with `path` when it could not launch. */
export async function openRunIn(
  id: string,
  target: string,
): Promise<{ opened: boolean; path: string }> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id']['open-in'].$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
      json: { target },
    }),
    runPath(id, '/open-in'),
  )
}

/** Diff pane "open in default app" (#365, LOCAL MODE ONLY): opens one worktree file with the
 *  OS's default handler for its type — not the file manager, a specific file. 409 (server's own
 *  words) in hosted mode, for a path outside the worktree, or when no app could be launched. */
export async function openRunFileInApp(
  id: string,
  path: string,
): Promise<{ opened: boolean; path: string }> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id']['open-in'].$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
      json: { target: 'default', path },
    }),
    runPath(id, '/open-in'),
  )
}

/** `git add -A && git commit` in the run's worktree (R5). Every predictable git failure —
 *  clean tree, failing hook, missing identity — is a 409 whose ApiError speaks git's words. */
export async function commitRun(id: string, message: string): Promise<GitCommitResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].git.commit.$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
      json: { message },
    }),
    runPath(id, '/git/commit'),
  )
}

/** What the run's worktree holds that has not left it: uncommitted files, unpushed commits. */
export async function getRunGitStatus(id: string, opts?: ReadOptions, projectScope = queryScope()): Promise<GitStatusResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].git.status.$get(
      { param: { projectId: projectScope, id: encodeURIComponent(id) } },
      init(opts),
    ),
    runPath(id, '/git/status'),
  )
}

/** Push the worktree's branch, setting upstream when it has none (R5). No remote, detached
 *  HEAD and rejected pushes all come back as 409 + reason. */
export async function pushRun(id: string): Promise<GitPushResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].git.push.$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
    }),
    runPath(id, '/git/push'),
  )
}
