import { FolderIcon, PlusIcon, SearchIcon } from 'lucide-react'
import * as React from 'react'
import { useNavigate as useGlobalNavigate } from 'react-router'
import { useGithubOwners, useRegisterProject, useRepoSuggestions } from '@/api/queries'
import type { RepoSuggestion } from '@open-mercato/cezar-api-client'
import { AddProjectDialog } from '@/components/add-project-dialog'
import { CloneProjectDialog } from '@/components/clone-project-dialog'
import { CreateProjectDialog } from '@/components/create-project-dialog'
import { DialogErrorBoundary } from '@/components/dialog-error-boundary'
import { GithubIcon } from '@/components/icons'
import { ChoiceTile } from '@/components/onboarding-kit'
import { toast } from '@/components/ui/toaster'
import { trackAddProjectOpened } from '@/lib/telemetry'
import { cn } from '@/lib/utils'
import { quiet, parentPath } from '@/components/first-run-shared'
import { ConnectGithubDialog } from '@/components/first-run-github-signin'

export function ProjectChoices() {
  const suggestions = useRepoSuggestions()
  const owners = useGithubOwners()
  const register = useRegisterProject()
  const navigate = useGlobalNavigate()
  const [query, setQuery] = React.useState('')
  const [active, setActive] = React.useState(0)
  const [dialog, setDialog] = React.useState<'new' | 'clone' | 'folder' | 'connect' | null>(null)
  const repos = (suggestions.data?.repos ?? []).filter((repo) =>
    repo.name.toLowerCase().includes(query.trim().toLowerCase()),
  )
  const shown = repos.slice(0, 6)
  const githubMissing = owners.data !== undefined && !owners.data.available
  const nothingFound = !suggestions.isPending && (suggestions.data?.repos.length ?? 0) === 0

  const open = (repo: RepoSuggestion) => {
    if (repo.projectId) {
      navigate(`/p/${encodeURIComponent(repo.projectId)}/`)
      return
    }
    register.mutate(repo.path, {
      onSuccess: ({ project }) => navigate(`/p/${encodeURIComponent(project.id)}/`),
      onError: (error: Error) => toast(error.message, { tone: 'danger' }),
    })
  }
  const openDialog = (kind: 'new' | 'clone' | 'folder') => {
    setDialog(kind)
    trackAddProjectOpened(kind)
  }

  return (
    <>
      {nothingFound ? (
        <div data-slot="no-repos" className="mt-8 grid w-full gap-3 sm:grid-cols-3">
          <ChoiceTile
            title="New project"
            description="An empty repository here, or a new private one on GitHub."
            recommended={githubMissing}
            onClick={() => openDialog('new')}
            picture={
              <span className="grid size-12 place-items-center rounded-lg border border-dashed border-muted-foreground/60">
                <span className="relative size-4">
                  <span className="absolute top-1/2 left-0 h-0.5 w-full -translate-y-1/2 rounded bg-muted-foreground" />
                  <span className="absolute top-0 left-1/2 h-full w-0.5 -translate-x-1/2 rounded bg-muted-foreground" />
                </span>
              </span>
            }
          />
          {githubMissing ? (
            <ChoiceTile
              title="Connect GitHub"
              description="Sign in to the GitHub CLI to clone and publish."
              onClick={() => setDialog('connect')}
              picture={<GithubIcon className="size-9 text-muted-foreground" aria-hidden={true} />}
            />
          ) : (
            <ChoiceTile
              title="Clone from GitHub"
              description="Any repository you can read, by URL or owner/name."
              recommended
              onClick={() => openDialog('clone')}
              picture={
                <span className="flex w-16 flex-col gap-1.5">
                  <span className="flex items-center gap-1.5 rounded-md border border-violet bg-violet/15 px-1.5 py-1"><span className="size-1.5 rounded-full bg-violet" /><span className="h-1 flex-1 rounded bg-violet/60" /></span>
                  <span className="flex items-center gap-1.5 rounded-md border border-border px-1.5 py-1"><span className="size-1.5 rounded-full bg-muted-foreground/50" /><span className="h-1 w-3/4 rounded bg-muted" /></span>
                  <span className="flex items-center gap-1.5 rounded-md border border-border px-1.5 py-1"><span className="size-1.5 rounded-full bg-muted-foreground/50" /><span className="h-1 w-1/2 rounded bg-muted" /></span>
                </span>
              }
            />
          )}
          <ChoiceTile
            title="Open a folder"
            description="A repository that already lives on this disk."
            onClick={() => openDialog('folder')}
            picture={
              <span className="flex w-16 flex-col gap-1.5">
                <span className="h-2 w-10 rounded-sm bg-muted-foreground/70" />
                <span className="ml-3 h-1.5 w-9 rounded bg-muted" />
                <span className="ml-3 h-1.5 w-7 rounded bg-muted" />
                <span className="ml-3 h-1.5 w-8 rounded bg-muted" />
              </span>
            }
          />
        </div>
      ) : (
        <>
        <div className="mt-7 w-full rounded-xl border border-border bg-card p-1.5 text-left">
          <label className="flex h-11 items-center gap-2 rounded-lg border border-input bg-background px-3 focus-within:border-ring">
            <SearchIcon className="size-4 text-soft-foreground" aria-hidden="true" />
            <input
              value={query}
              onChange={(event) => {
                setQuery(event.target.value)
                setActive(0)
              }}
              onKeyDown={(event) => {
                if (event.key === 'ArrowDown') {
                  event.preventDefault()
                  setActive((index) => Math.min(index + 1, shown.length - 1))
                } else if (event.key === 'ArrowUp') {
                  event.preventDefault()
                  setActive((index) => Math.max(index - 1, 0))
                } else if (event.key === 'Enter') {
                  const repo = shown[active]
                  if (repo) open(repo)
                }
              }}
              placeholder="Search repositories"
              aria-label="Search repositories"
              className="min-w-0 flex-1 bg-transparent text-lead text-foreground outline-none placeholder:text-soft-foreground"
            />
          </label>
          <ul role="listbox" aria-label="Repositories" className="mt-1">
            {suggestions.isPending ? (
              <li className="px-3 py-2.5 text-ui text-soft-foreground">Looking for repositories…</li>
            ) : shown.length === 0 ? (
              <li className="px-3 py-2.5 text-ui text-soft-foreground">No repositories found</li>
            ) : (
              shown.map((repo, index) => (
                <li key={repo.path} role="option" aria-selected={index === active}>
                  <button
                    type="button"
                    onMouseEnter={() => setActive(index)}
                    onClick={() => open(repo)}
                    disabled={register.isPending}
                    className={cn('flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left', index === active && 'bg-muted')}
                  >
                    <span className="truncate text-lead text-foreground">{repo.name}</span>
                    <span className="ml-auto truncate font-mono text-meta text-soft-foreground">{parentPath(repo.path)}</span>
                  </button>
                </li>
              ))
            )}
          </ul>
        </div>
        <div className="mt-5 flex flex-wrap justify-center gap-6">
          <button type="button" className={quiet} onClick={() => openDialog('new')}>
            <PlusIcon className="size-3.5" aria-hidden="true" />
            New project
          </button>
          {githubMissing ? (
            <button type="button" className={quiet} onClick={() => setDialog('connect')} data-slot="connect-github">
              <GithubIcon className="size-3.5" aria-hidden={true} />
              Connect GitHub
            </button>
          ) : (
            <button type="button" className={quiet} onClick={() => openDialog('clone')}>
              <GithubIcon className="size-3.5" aria-hidden={true} />
              Clone from GitHub
            </button>
          )}
          <button type="button" className={quiet} onClick={() => openDialog('folder')}>
            <FolderIcon className="size-3.5" aria-hidden="true" />
            Browse…
          </button>
        </div>

        </>
      )}
      {dialog === 'new' ? (
        <DialogErrorBoundary label="New project" onError={() => setDialog(null)}>
          <CreateProjectDialog open onOpenChange={(next) => !next && setDialog(null)} />
        </DialogErrorBoundary>
      ) : null}
      {dialog === 'clone' ? (
        <DialogErrorBoundary label="Clone from GitHub" onError={() => setDialog(null)}>
          <CloneProjectDialog open onOpenChange={(next) => !next && setDialog(null)} />
        </DialogErrorBoundary>
      ) : null}
      {dialog === 'folder' ? (
        <DialogErrorBoundary label="Open local folder" onError={() => setDialog(null)}>
          <AddProjectDialog open onOpenChange={(next) => !next && setDialog(null)} />
        </DialogErrorBoundary>
      ) : null}
      {dialog === 'connect' ? <ConnectGithubDialog onOpenChange={(next) => !next && setDialog(null)} /> : null}
    </>
  )
}
