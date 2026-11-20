import type { ChangesPayload, RunArtifactsResponse, ArtifactsBySubjectResponse, ProjectAssetsResponse, ImpactSubjectInput, StartImpactInput, StartImpactResponse, GroupResponse, WorktreeEntry } from '@open-mercato/cezar-api-client'
import { apiPath, queryScope, artifactsBySubjectResponseSchema, projectAssetsResponseSchema } from '@open-mercato/cezar-api-client'
import { type ReadOptions } from './errors'
import { init, requestText, runPath } from './helpers'
import { cez, unwrap, unwrapValidated } from './transport'

/** The run's worktree diff against its base, as unified-diff text. Also the plain-text
 *  "(no worktree — …)" sentence for runs that executed in the repo working tree. */
export function getRunDiff(id: string, opts?: ReadOptions): Promise<string> {
  return requestText(runPath(id, '/diff'), { method: 'GET', signal: opts?.signal })
}

/** The run's handoff journal (spec 007) as markdown text. `''` until the file is seeded —
 *  the server only 404s for an unknown run, never for a missing file. */
export function getRunHandoff(id: string, opts?: ReadOptions): Promise<string> {
  return requestText(runPath(id, '/handoff'), { method: 'GET', signal: opts?.signal })
}

/** The run's structured working-directory-vs-base diff (R5): per-file status/±/patch + the
 *  aggregate stat. Worktree-off runs read the repo checkout they executed in. */
export async function getRunChanges(id: string, opts?: ReadOptions): Promise<ChangesPayload> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].changes.$get(
      { param: { projectId: queryScope(), id: encodeURIComponent(id) } },
      init(opts),
    ),
    runPath(id, '/changes'),
  )
}

/** One worktree path (R5 Files tab; also the Changes tab's expandable-context source):
 *  a directory listing, or a file with content unless binary/too large. */
export async function getRunFile(id: string, path: string, opts?: ReadOptions): Promise<WorktreeEntry> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].files.$get(
      { param: { projectId: queryScope(), id: encodeURIComponent(id) }, query: { path } },
      init(opts),
    ),
    '/runs/:id/files',
  )
}

/** The same-origin URL an `<img>` can load an image file's bytes from (R5 Files tab). The
 *  server serves raw ONLY for image extensions within the size cap — everything else 409s.
 *  Scoped here rather than in send() — this URL is handed to an `<img>`, never fetched. */
export function runFileRawUrl(id: string, path: string, rev?: string): string {
  const at = rev ? `&rev=${encodeURIComponent(rev)}` : ''
  return apiPath(runPath(id, `/files?path=${encodeURIComponent(path)}&raw=1${at}`))
}

/** The files the run's agent published for the user (spec 2026-10-22-html-artifacts-and-impact). */
export async function getRunArtifacts(id: string, opts?: ReadOptions): Promise<RunArtifactsResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].artifacts.$get(
      { param: { projectId: queryScope(), id: encodeURIComponent(id) } },
      init(opts),
    ),
    runPath(id, '/artifacts'),
  )
}

/** A listed name (`file` or `folder/file`) as URL path segments, so a nested page's relative
 *  `<img src>` resolves inside its own folder. */
function artifactPath(name: string): string {
  return name.split('/').map(encodeURIComponent).join('/')
}

/** A text artifact's body (markdown, JSON) — the same raw route, read as text. */
export function getRunArtifactText(id: string, name: string, opts?: ReadOptions): Promise<string> {
  return requestText(runPath(id, `/artifacts/${artifactPath(name)}`), { method: 'GET', signal: opts?.signal })
}

/** One artifact's raw bytes, for an iframe/`<img>`/new tab — never fetched here. HTML is served
 *  with a CSP `sandbox` header, so even opened directly it gets an opaque origin (spec Q3). */
export function runArtifactRawUrl(id: string, name: string, version?: number): string {
  const kept = version === undefined ? '' : `?v=${version}`
  return apiPath(runPath(id, `/artifacts/${artifactPath(name)}${kept}`))
}

/** `pr:<n>` / `spec:<path>` — the `GET /artifacts?subject=` spelling of a subject. */
export function impactSubjectKey(subject: ImpactSubjectInput): string {
  return subject.kind === 'pr' ? `pr:${subject.number}` : `spec:${subject.path}`
}

/** Start an `assess-impact` run on a PR or a spec; the server resolves and pins the subject.
 *  409/404 carry one human line (no gh, PR not open, spec not committed…). */
export async function startImpact(input: StartImpactInput): Promise<StartImpactResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].impact.$post({ param: { projectId: queryScope() }, json: input }),
    '/impact',
  )
}

/** The newest run that assessed this subject, its artifacts, versions and staleness. */
export async function getImpactForSubject(
  subject: ImpactSubjectInput,
  opts?: ReadOptions,
): Promise<ArtifactsBySubjectResponse> {
  const key = impactSubjectKey(subject)
  return unwrapValidated(
    await cez.api.v1.p[':projectId'].artifacts.$get(
      { param: { projectId: queryScope() }, query: { subject: key } },
      init(opts),
    ),
    `/artifacts?subject=${encodeURIComponent(key)}`,
    artifactsBySubjectResponseSchema,
  )
}

/** Every artifact across the project's runs, newest first (the project Assets page, Phase 3). */
export async function getProjectAssets(opts?: ReadOptions): Promise<ProjectAssetsResponse> {
  return unwrapValidated(
    await cez.api.v1.p[':projectId'].assets.$get({ param: { projectId: queryScope() } }, init(opts)),
    '/assets',
    projectAssetsResponseSchema,
  )
}

/** The variant-compare data (spec 010): one entry per variant of the group, with the legacy
 *  `git diff --stat` text and the handoff Progress excerpt. 404 for an unknown group. */
export async function getGroup(groupId: string, opts?: ReadOptions): Promise<GroupResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].groups[':groupId'].$get(
      { param: { projectId: queryScope(), groupId: encodeURIComponent(groupId) } },
      init(opts),
    ),
    `/groups/${encodeURIComponent(groupId)}`,
  )
}
