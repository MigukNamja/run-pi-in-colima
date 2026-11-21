import { CopyIcon, LoaderCircleIcon } from 'lucide-react'
import * as React from 'react'
import { ApiError } from '@/api/client'
import { useGithubLogin } from '@/api/queries'
import { OnboardingDialog } from '@/components/onboarding-kit'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toaster'
import { Steps } from '@/components/first-run-shared'

const GH_INSTALL_URL = 'https://cli.github.com'

/**
 * Signing the GitHub CLI in, done by cezar (spec 2026-10-26-first-run-onboarding, "Sign in does
 * the work"): the dialog starts `gh auth login` the moment it needs a login, shows the one-time
 * code GitHub asks for, and the browser is already on the page that takes it (the server refuses
 * a hosted cockpit, whose host is not the user's machine). GitHub Desktop and the device flow it mirrors: one action, no terminal. `onDone`
 * fires once GitHub approves, so the dialog that owns the sign-in can close itself or carry on.
 */
export function useGithubSignIn(enabled: boolean, onDone: (login: string | undefined) => void) {
  const login = useGithubLogin(onDone)
  const begin = login.start.mutate
  React.useEffect(() => {
    if (enabled) begin()
  }, [enabled, begin])
  return login
}

type GithubSignIn = ReturnType<typeof useGithubSignIn>

export function githubSignInLine(signIn: GithubSignIn): string {
  const state = signIn.state
  if (signIn.start.error) return signInErrorMissing(signIn.start.error) ? 'The GitHub CLI is not installed.' : 'Sign-in did not finish.'
  if (state?.status === 'pending') return 'Enter this code on GitHub. It opened in your browser.'
  if (state?.status === 'failed') return 'Sign-in did not finish.'
  if (state?.status === 'done') return 'Signed in.'
  return 'Signing in through your browser.'
}

function signInErrorMissing(error: Error): boolean {
  return error instanceof ApiError && error.status === 503
}

/** Copying can fail (no clipboard permission, a remote cockpit over plain http): say what to do. */
function copyText(text: string, fallback: string) {
  const write = navigator.clipboard?.writeText(text)
  if (!write) {
    toast(fallback)
    return
  }
  void write.then(
    () => toast('Copied'),
    () => toast(fallback),
  )
}

function SignInProgress({ children }: { children: React.ReactNode }) {
  return (
    <p role="status" className="flex items-center gap-2 text-ui text-muted-foreground">
      <LoaderCircleIcon className="size-3.5 animate-spin" aria-hidden="true" />
      {children}
    </p>
  )
}

export function GithubSignInBody({ signIn }: { signIn: GithubSignIn }) {
  const state = signIn.state
  if (signIn.start.error) {
    if (signInErrorMissing(signIn.start.error)) {
      return (
        <Steps>
          <li>
            <a href={GH_INSTALL_URL} target="_blank" rel="noopener noreferrer" className="text-violet hover:underline">
              Install the GitHub CLI
            </a>
          </li>
          <li>Come back and press Try again.</li>
        </Steps>
      )
    }
    return (
      <p role="alert" className="text-ui whitespace-pre-line text-danger">
        {signIn.start.error.message}
      </p>
    )
  }
  if (state?.status === 'failed') {
    return (
      <p role="alert" className="text-ui whitespace-pre-line text-danger">
        {state.error}
      </p>
    )
  }
  if (state?.status === 'done') return <SignInProgress>{state.login ? `Signed in as ${state.login}.` : 'Signed in.'}</SignInProgress>
  if (state?.status === 'pending') {
    return (
      <div className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-background py-3 pr-2 pl-5">
          <span data-testid="github-login-code" aria-label="One-time code" className="font-mono text-2xl tracking-widest text-foreground select-all">
            {state.code}
          </span>
          <Button
            variant="ghost"
            size="icon"
            className="size-8 shrink-0"
            aria-label="Copy code"
            onClick={() => copyText(state.code, 'Select the code and copy it')}
          >
            <CopyIcon aria-hidden="true" />
          </Button>
        </div>
        <SignInProgress>Waiting for GitHub…</SignInProgress>
      </div>
    )
  }
  return <SignInProgress>Starting…</SignInProgress>
}

/** Cancel while waiting (kills the login), Try again after a failure, and the GitHub page as the
 *  primary action while a code is showing — for when the browser did not open on its own. */
export function GithubSignInFooter({ signIn, onClose }: { signIn: GithubSignIn; onClose: () => void }) {
  const state = signIn.state
  const failed = signIn.start.error !== null || state?.status === 'failed'
  if (failed) {
    return (
      <>
        <Button variant="outline" className="font-normal" onClick={onClose}>
          Close
        </Button>
        <Button className="font-normal" onClick={() => signIn.start.mutate()} disabled={signIn.start.isPending}>
          Try again
        </Button>
      </>
    )
  }
  return (
    <>
      <Button
        variant="outline"
        className="font-normal"
        onClick={() => {
          if (state?.status !== 'done') signIn.cancel.mutate()
          onClose()
        }}
      >
        {state?.status === 'done' ? 'Close' : 'Cancel'}
      </Button>
      {state?.status === 'pending' ? (
        <Button asChild className="font-normal">
          <a href={state.url} target="_blank" rel="noopener noreferrer">
            Open GitHub
          </a>
        </Button>
      ) : null}
    </>
  )
}

/** `$ command` with a copy button — the one shape every "run this in a terminal" step uses. */
export function CommandBox({ command }: { command: string }) {
  return (
    <div className="flex items-center gap-3 rounded-lg border border-border bg-background px-3 py-2.5">
      <code className="min-w-0 flex-1 truncate font-mono text-ui text-foreground select-all">
        <span className="text-soft-foreground select-none">$ </span>
        {command}
      </code>
      <Button
        variant="ghost"
        size="icon"
        className="size-7 shrink-0"
        aria-label={`Copy ${command}`}
        onClick={() => copyText(command, 'Select the command and copy it')}
      >
        <CopyIcon aria-hidden="true" />
      </Button>
    </div>
  )
}

/** Cloning needs a signed-in `gh`. cezar signs it in; the dialog closes itself when GitHub approves. */
export function ConnectGithubDialog({ onOpenChange }: { onOpenChange: (open: boolean) => void }) {
  const close = React.useCallback(() => onOpenChange(false), [onOpenChange])
  const signIn = useGithubSignIn(true, (login) => {
    toast(login ? `GitHub connected as ${login}` : 'GitHub connected')
    close()
  })
  return (
    <OnboardingDialog
      title="Connect GitHub"
      description={githubSignInLine(signIn)}
      onOpenChange={onOpenChange}
      footer={<GithubSignInFooter signIn={signIn} onClose={close} />}
    >
      <GithubSignInBody signIn={signIn} />
    </OnboardingDialog>
  )
}
