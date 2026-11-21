import { ArrowRightIcon, FileTextIcon, FlaskConicalIcon, GitCommitHorizontalIcon, XIcon } from 'lucide-react'
import * as React from 'react'
import { useHealth, useRepo, useGithub, useWorkspaceUiState } from '@/api/queries'
import { useOnboardingWrite } from '@/components/onboarding-kit'
import { Button } from '@/components/ui/button'
import { currentAnnouncement } from '@/lib/onboarding'
import { useNavigate } from '@/lib/project-router'
import { newTaskPrefillHref } from '@/routes/new-task-params'
import { cn } from '@/lib/utils'
import { Page } from '@/components/first-run-shared'
import { ActivityStrip, StartFrom } from '@/components/first-run-activity'

const input =
  'flex h-14 w-full items-center gap-3 rounded-xl border border-border bg-card px-5 transition-colors focus-within:border-primary focus-within:shadow-[0_0_0_4px_color-mix(in_srgb,var(--violet)_14%,transparent)]'


const SUGGESTIONS = [
  { icon: FlaskConicalIcon, label: 'Fix a failing test', task: 'Find a failing or flaky test and fix it.' },
  { icon: GitCommitHorizontalIcon, label: 'Summarize recent commits', task: 'Summarize the recent commits on this branch.' },
  { icon: FileTextIcon, label: 'Update the README', task: 'Update the README for the recent changes.' },
]

/** A repository with nothing in it yet has no tests to fix and no history to summarize. */
const FRESH_SUGGESTIONS = [
  { icon: FileTextIcon, label: 'Write a README', task: 'Write a README that explains what this project is for and how to run it.' },
  { icon: FlaskConicalIcon, label: 'Set up tests', task: 'Set up a test runner with one passing example test.' },
  { icon: GitCommitHorizontalIcon, label: 'Add a CI workflow', task: 'Add a CI workflow that installs dependencies and runs the tests on every push.' },
]

export function Welcome() {
  const navigate = useNavigate()
  const health = useHealth()
  const repo = useRepo()
  const forge = health.data?.forge
  const github = useGithub({ limit: 3 }, forge?.kind === 'github' && forge.available !== false)
  const issues = github.data?.available ? github.data.issues.filter((item) => item.kind === 'issue').slice(0, 3) : []
  const [task, setTask] = React.useState('')
  const start = (text: string) => navigate(newTaskPrefillHref({ ref: text.trim() }))
  const fresh = repo.data?.info !== undefined && repo.data.info !== null && repo.data.log.length <= 1 && issues.length === 0 && !github.isFetching
  const suggestions = fresh ? FRESH_SUGGESTIONS : SUGGESTIONS
  return (
    <Page title="What should we build?" slot="welcome" banner={<AnnouncementCard />}>
      <form
        className={cn(input, 'mt-7')}
        onSubmit={(event) => {
          event.preventDefault()
          start(task)
        }}
      >
        <input
          value={task}
          onChange={(event) => setTask(event.target.value)}
          placeholder="Describe a task for the agent…"
          aria-label="Describe a task for the agent"
          className="h-full min-w-0 flex-1 bg-transparent text-lead text-foreground outline-none placeholder:text-soft-foreground"
        />
        <Button type="submit" size="icon" variant="ghost" aria-label="Continue to the composer" className="size-9 shrink-0">
          <ArrowRightIcon aria-hidden="true" />
        </Button>
      </form>
      <div className="mt-3 flex flex-wrap justify-center gap-2">
        {suggestions.map(({ icon: Icon, label, task: text }) => (
          <button
            key={label}
            type="button"
            onClick={() => start(text)}
            className="inline-flex h-8 items-center gap-2 rounded-full px-3 text-ui text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <Icon className="size-3.5" aria-hidden="true" />
            {label}
          </button>
        ))}
      </div>
      <ActivityStrip />
      <StartFrom fresh={fresh} issues={issues} colors={github.data?.labelColors ?? {}} />
    </Page>
  )
}

/** One new feature, announced above the page until the user tries or closes it. The right side
 *  is a small picture of the feature built from plain boxes: an app frame, a picked element, a
 *  note — nothing to load, correct in both themes. */
function AnnouncementCard() {
  const health = useHealth()
  const uiState = useWorkspaceUiState()
  const write = useOnboardingWrite()
  const navigate = useNavigate()
  const dismissed = uiState.data?.onboarding?.dismissedAnnouncements
  const item = uiState.data ? currentAnnouncement({ dismissed, designMode: health.data?.capabilities.designMode }) : null
  if (!item) return null
  const close = () => write({ dismissedAnnouncements: [...(dismissed ?? []), item.id] })
  return (
    <div data-slot="announcement" className="onboarding-announcement relative mb-14 flex w-full items-stretch overflow-hidden rounded-xl border text-left">
      <div className="flex min-w-0 flex-1 flex-col justify-center p-6">
        <span className="eyebrow text-violet">New</span>
        <span className="mt-1 text-2xl font-light tracking-tight text-foreground">{item.title}</span>
        <p className="mt-2 max-w-sm text-ui text-muted-foreground">{item.description}</p>
        <Button
          size="sm"
          className="mt-5 self-start font-normal"
          onClick={() => {
            close()
            navigate(newTaskPrefillHref({ ref: item.hero.task }))
          }}
        >
          {item.hero.action}
          <ArrowRightIcon aria-hidden="true" />
        </Button>
      </div>
      <DesignModePicture />
      <button
        type="button"
        onClick={close}
        aria-label={`Close ${item.title} announcement`}
        className="absolute top-3 right-3 grid size-7 place-items-center rounded-full text-soft-foreground hover:text-foreground"
      >
        <XIcon className="size-3.5" aria-hidden="true" />
      </button>
    </div>
  )
}

/** A tiny app window with one element picked and a note beside it. */
function DesignModePicture() {
  return (
    <div className="onboarding-picture hidden w-64 shrink-0 items-end justify-center pt-6 pr-6 sm:flex" aria-hidden="true">
      <div className="w-full rounded-t-lg border border-b-0 border-border bg-background p-3 shadow-[0_-12px_40px_-20px_var(--violet)]">
        <div className="flex gap-1.5">
          <span className="size-1.5 rounded-full bg-muted-foreground/40" />
          <span className="size-1.5 rounded-full bg-muted-foreground/40" />
          <span className="size-1.5 rounded-full bg-muted-foreground/40" />
        </div>
        <div className="mt-3 h-2 w-2/3 rounded bg-muted" />
        <div className="mt-2 h-2 w-1/2 rounded bg-muted" />
        <div className="relative mt-4 flex items-center gap-2">
          <span className="relative h-6 w-16 rounded-md border border-violet bg-violet/15 outline-2 outline-offset-2 outline-violet/40">
            <span className="absolute -top-1 -left-1 size-1.5 rounded-[2px] bg-violet" />
            <span className="absolute -top-1 -right-1 size-1.5 rounded-[2px] bg-violet" />
            <span className="absolute -bottom-1 -left-1 size-1.5 rounded-[2px] bg-violet" />
            <span className="absolute -right-1 -bottom-1 size-1.5 rounded-[2px] bg-violet" />
          </span>
          <span className="h-6 w-10 rounded-md bg-muted" />
          <span className="absolute top-7 left-6 rounded-md rounded-tl-sm border border-border bg-card px-2 py-1 text-micro whitespace-nowrap text-foreground shadow-md">
            Make this button larger
          </span>
        </div>
        <div className="mt-9 h-2 w-3/4 rounded bg-muted" />
      </div>
    </div>
  )
}

/** The optional setup that is left, derived each render; only "hidden" is stored. */
