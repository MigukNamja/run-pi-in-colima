import { CenteredState } from '@/components/centered-state'
import { GithubIcon } from '@/components/icons'
import { Button } from '@/components/ui/button'

export function GithubUnavailable({
  reason,
  pending,
  onRetry,
}: {
  reason: string | undefined
  pending: boolean
  onRetry: () => void
}) {
    return (
      <div data-route="github" className="flex min-h-full flex-col">
        <CenteredState
          icon={<GithubIcon />}
          tone="neutral"
          title="GitHub is unavailable here"
          subtitle={reason ?? 'unknown reason'}
          actions={
            <Button
              variant="outline"
              data-action="gh-retry"
              disabled={pending}
              onClick={() => onRetry()}
            >
              Try again
            </Button>
          }
        >
          <p className="text-label leading-relaxed text-muted-foreground">
            The tab needs the <span className="font-mono">gh</span> CLI, logged in (
            <span className="font-mono">gh auth login</span>), and a repo with a GitHub remote.
            Everything else in the cockpit works without it.
          </p>
        </CenteredState>
      </div>
    )
}
