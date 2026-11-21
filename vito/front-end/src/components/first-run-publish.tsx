import * as React from 'react'
import { useGithubOwners, usePublishProjectGithub } from '@/api/queries'
import { useProjectScope } from '@/api/project-scope-context'
import { OnboardingDialog } from '@/components/onboarding-kit'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toaster'
import { cn } from '@/lib/utils'
import { repoName } from '@/components/first-run-shared'
import { useGithubSignIn, githubSignInLine, GithubSignInBody, GithubSignInFooter } from '@/components/first-run-github-signin'

/** Publish a local repository to a new PRIVATE GitHub repository. */
export function PublishGithubDialog({ folder, onOpenChange }: { folder: string; onOpenChange: (open: boolean) => void }) {
  const { projectId } = useProjectScope()
  const owners = useGithubOwners()
  const publish = usePublishProjectGithub()
  const available = owners.data?.available === true ? owners.data.owners : null
  const [owner, setOwner] = React.useState<string | null>(null)
  const [name, setName] = React.useState(() => repoName(folder))
  const chosen = owner ?? available?.[0]?.login ?? ''
  const submit = () => {
    if (publish.isPending || !chosen || !name.trim()) return
    publish.mutate(
      { projectId: projectId ?? 'default', owner: chosen, name: name.trim() },
      {
        onSuccess: ({ slug }) => {
          onOpenChange(false)
          toast(`Published to ${slug}`)
        },
      },
    )
  }
  const connected = available !== null
  const needsSignIn = !owners.isPending && !connected
  const signIn = useGithubSignIn(needsSignIn, () => void owners.refetch())
  const noOwnersReason =
    signIn.state?.status === 'done' && !owners.isFetching && owners.data?.available === false ? owners.data.reason : null
  return (
    <OnboardingDialog
      title="Publish to GitHub"
      description={
        connected ? 'A new private repository. You can make it public on GitHub later.' : noOwnersReason ? 'Signed in, but GitHub listed no accounts.' : githubSignInLine(signIn)
      }
      onOpenChange={onOpenChange}
      onSubmit={connected ? submit : undefined}
      footer={
        noOwnersReason ? (
          <>
            <Button variant="outline" className="font-normal" onClick={() => onOpenChange(false)}>
              Close
            </Button>
            <Button className="font-normal" onClick={() => void owners.refetch()}>
              Check again
            </Button>
          </>
        ) : connected ? (
          <>
            <Button variant="outline" className="font-normal" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button className="font-normal" onClick={submit} disabled={publish.isPending || !chosen || !name.trim()}>
              {publish.isPending ? 'Publishing…' : 'Publish'}
            </Button>
          </>
        ) : (
          <GithubSignInFooter signIn={signIn} onClose={() => onOpenChange(false)} />
        )
      }
    >
      {owners.isPending ? (
        <p className="text-ui text-soft-foreground">Checking GitHub…</p>
      ) : noOwnersReason ? (
        <p role="alert" className="text-ui text-danger">
          {noOwnersReason}
        </p>
      ) : !connected ? (
        <GithubSignInBody signIn={signIn} />
      ) : (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Owner">
            {available.map((entry) => (
              <button
                key={entry.login}
                type="button"
                role="radio"
                aria-checked={entry.login === chosen}
                onClick={() => setOwner(entry.login)}
                className={cn(
                  'inline-flex h-8 items-center gap-2 rounded-full border px-3 text-ui transition-colors',
                  entry.login === chosen ? 'border-primary text-foreground' : 'border-border text-muted-foreground hover:text-foreground',
                )}
              >
                {entry.login}
              </button>
            ))}
          </div>
          <label className="flex items-center gap-1 rounded-lg border border-input bg-background px-3 font-mono text-ui focus-within:border-ring">
            <span className="text-soft-foreground">{chosen}/</span>
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              aria-label="Repository name"
              className="h-9 min-w-0 flex-1 bg-transparent text-foreground outline-none"
            />
          </label>
        </div>
      )}
      {publish.error ? (
        <p role="alert" className="mt-3 text-xs whitespace-pre-line text-danger">
          {publish.error.message}
        </p>
      ) : null}
    </OnboardingDialog>
  )
}
