import type { ChangesPayload, RepoCommitPayload, RunCommitsResponse, RepoTree, WorktreeEntry } from '@open-mercato/cezar-api-client'
import { apiPath, queryScope } from '@open-mercato/cezar-api-client'
import { type ReadOptions } from './errors'
import { init, runPath } from './helpers'
import { cez, unwrap } from './transport'

/** The main working tree's structured uncommitted diff vs HEAD (R5 repo view). 409 (as an
 *  ApiError with the reason) when the server runs outside a git repository. */
export async function getRepoChanges(opts?: ReadOptions): Promise<ChangesPayload> {
  return unwrap(
    await cez.api.v1.p[':projectId'].repo.changes.$get(
      { param: { projectId: queryScope() } },
      init(opts),
    ),
    '/repo/changes',
  )
}

/** The project repository's whole path index for the Git tab's Files sub-tab (#1279) — tracked
 *  plus untracked-not-ignored, sorted, with `truncated` saying whether the server capped it. One
 *  read backs both the tree and its filter, so expanding a folder and typing in the filter box
 *  cost nothing. 409 (as an ApiError) outside a git repository. */
export async function getRepoTree(opts?: ReadOptions): Promise<RepoTree> {
  return unwrap(
    await cez.api.v1.p[':projectId'].repo.tree.$get({ param: { projectId: queryScope() } }, init(opts)),
    '/repo/tree',
  )
}

/** One repository file for the Files sub-tab's viewer. Only a path the index lists is served —
 *  an ignored untracked `.env` 409s with the server's own wording, which is why this route is
 *  safe to point at the real checkout. Always the `file` member: every indexed path is a file. */
export async function getRepoFile(path: string, opts?: ReadOptions): Promise<WorktreeEntry> {
  return unwrap(
    await cez.api.v1.p[':projectId'].repo.files.$get(
      { param: { projectId: queryScope() }, query: { path } },
      init(opts),
    ),
    '/repo/files',
  )
}

/** The same-origin URL an `<img>` loads a repository image's bytes from — `runFileRawUrl`'s
 *  sibling. Same server-side protections: image extensions only, inside the size cap, `nosniff`
 *  and the no-script CSP. Handed to an `<img>`, never fetched, so it is built here. */
export function repoFileRawUrl(path: string): string {
  return apiPath(`/repo/files?path=${encodeURIComponent(path)}&raw=1`)
}

/** One commit's structured diff (R5 repo view): `?structured=1` on the legacy commit route —
 *  additive, the text-blob answer stays for the legacy UI. 409 + reason for unknown shas. */
export async function getRepoCommit(sha: string, opts?: ReadOptions): Promise<RepoCommitPayload> {
  return unwrap(
    await cez.api.v1.p[':projectId'].repo.commit[':sha'].$get(
      { param: { projectId: queryScope(), sha: encodeURIComponent(sha) }, query: { structured: '1' } },
      init(opts),
    ),
    '/repo/commit/:sha',
  )
}

/** A run's whole path index (`/repo/tree`'s shape, read from its worktree) — the ⌘P palette's
 *  `#` file search. 409 when the run has no working directory. */
export async function getRunTree(id: string, opts?: ReadOptions): Promise<RepoTree> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].tree.$get(
      { param: { projectId: queryScope(), id: encodeURIComponent(id) } },
      init(opts),
    ),
    runPath(id, '/tree'),
  )
}

/** A run's own commits (`<base>..HEAD`, newest first) for the task's Commits tab. */
export async function getRunCommits(id: string, opts?: ReadOptions): Promise<RunCommitsResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].commits.$get(
      { param: { projectId: queryScope(), id: encodeURIComponent(id) } },
      init(opts),
    ),
    runPath(id, '/commits'),
  )
}

/** One of a run's commits, structured like the Changes tab. 409 for unknown shas. */
export async function getRunCommit(
  id: string,
  sha: string,
  opts?: ReadOptions,
): Promise<RepoCommitPayload> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].commit[':sha'].$get(
      { param: { projectId: queryScope(), id: encodeURIComponent(id), sha: encodeURIComponent(sha) } },
      init(opts),
    ),
    runPath(id, `/commit/${encodeURIComponent(sha)}`),
  )
}
