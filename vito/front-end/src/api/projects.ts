import type { FsBrowseResponse, GithubLoginState, InitProjectGitResponse, PublishProjectGithubInput, PublishProjectGithubResponse, RepoSuggestionsResponse, ProjectsResponse } from '@open-mercato/cezar-api-client'
import { type ReadOptions } from './errors'
import { init } from './helpers'
import { cez, unwrap } from './transport'

/** The workspace project registry (multi-project spec). Workspace-level — one registry no
 *  matter which project is active, so it has no project-scoped spelling.
 *
 *  Migrated to the typed client: the path and the response shape are checked against the
 *  server's handler, and `ProjectsResponse` here is an assertion that the inferred type still
 *  matches the DTO rather than the source of it. */
export async function getProjects(opts?: ReadOptions): Promise<ProjectsResponse> {
  return unwrap(await cez.api.v1.projects.$get({}, init(opts)), '/projects')
}

/** One directory listing for the folder picker (`GET /api/fs/browse`, step 4.1). `path`
 *  omitted means the independently configured browse root, so the dialog never has to know
 *  or duplicate that workspace setting. */
export async function browseFs(
  path?: string,
  opts?: ReadOptions & {
    /** Include dot-directories. Off by default (project folders are not hidden); ON for the
     *  agent-account picker, where EVERY candidate is one — `~/.claude-klaudiusz` and friends. */
    showHidden?: boolean
  },
): Promise<FsBrowseResponse> {
  return unwrap(
    await cez.api.v1.fs.browse.$get(
      {
        query: {
          path: path === '' ? undefined : path,
          ...(opts?.showHidden ? { showHidden: '1' } : {}),
        },
      },
      init(opts),
    ),
    '/fs/browse',
  )
}

/** The first-run "Pick a project" list (spec 2026-10-26-first-run-onboarding). */
export async function getRepoSuggestions(opts?: ReadOptions): Promise<RepoSuggestionsResponse> {
  return unwrap(await cez.api.v1.fs.repos.$get({}, init(opts)), '/fs/repos')
}

/** "Initialize git here" — a `not-git` project becomes a repository with its files committed. */
export async function initProjectGit(projectId: string): Promise<InitProjectGitResponse> {
  return unwrap(
    await cez.api.v1.projects[':projectId']['git-init'].$post({ param: { projectId: encodeURIComponent(projectId) } }),
    `/projects/${encodeURIComponent(projectId)}/git-init`,
  )
}

/** "Publish to GitHub" — a local repository with no remote becomes a new private GitHub repo. */
export async function publishProjectGithub(projectId: string, input: PublishProjectGithubInput): Promise<PublishProjectGithubResponse> {
  return unwrap(
    await cez.api.v1.projects[':projectId']['publish-github'].$post({ param: { projectId: encodeURIComponent(projectId) }, json: input }),
    `/projects/${encodeURIComponent(projectId)}/publish-github`,
  )
}

/** The GitHub device flow run by cezar: start (or join the login already waiting), poll, cancel. */
export async function startGithubLogin(): Promise<GithubLoginState> {
  return unwrap(await cez.api.v1.github.login.$post(), '/github/login')
}

export async function getGithubLogin(opts?: ReadOptions): Promise<GithubLoginState> {
  return unwrap(await cez.api.v1.github.login.$get({}, init(opts)), '/github/login')
}

export async function cancelGithubLogin(): Promise<GithubLoginState> {
  return unwrap(await cez.api.v1.github.login.$delete(), '/github/login')
}
