import { GiftIcon, XIcon } from 'lucide-react'
import * as React from 'react'
import { useHealth, useWorkspaceUiState } from '@/api/queries'
import type { RunRecord } from '@open-mercato/cezar-api-client'
import { useOnboardingWrite } from '@/components/onboarding-kit'
import { Button } from '@/components/ui/button'
import { NAV_ITEMS } from '@/components/nav-items'
import { announcementsSince, navOwnsPath, newFeaturePaths, recentAnnouncements, tasksNeedingYou, visitPatch, welcomeBackSince, whatsNewHasUnseen, welcomeBackSentence } from '@/lib/onboarding'
import { Link } from '@/lib/project-router'
import { WhatsNewDialog } from '@/components/first-run-whatsnew'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'

/**
 * Records the visit and answers which sidebar items wear a "new" dot (spec
 * 2026-10-26-first-run-onboarding, "Coming back"). Called by the shell, so landing on any page
 * counts as a visit; opening a feature's page counts as having seen it.
 */
export function useFeatureNews(pathname: string): ReadonlySet<string> {
  const uiState = useWorkspaceUiState()
  const health = useHealth()
  const write = useOnboardingWrite()
  const onboarding = uiState.data?.onboarding
  const loaded = uiState.data !== undefined
  const recorded = React.useRef(false)
  React.useEffect(() => {
    if (!loaded || recorded.current) return
    recorded.current = true
    const patch = visitPatch(onboarding, Date.now())
    if (patch) write(patch)
  }, [loaded, onboarding, write])
  const designMode = health.data?.capabilities.designMode
  const automations = health.data?.capabilities.automations
  const paths = React.useMemo(
    () => (loaded ? newFeaturePaths(onboarding, { designMode, automations }, Date.now()) : new Map<string, string>()),
    [loaded, onboarding, designMode, automations],
  )
  React.useEffect(() => {
    const opened = [...paths].filter(([path]) => pathname === path || pathname.startsWith(`${path}/`)).map(([, id]) => id)
    if (opened.length > 0) write({ dismissedAnnouncements: [...(onboarding?.dismissedAnnouncements ?? []), ...opened].slice(-50) })
  }, [pathname, paths, onboarding, write])
  return React.useMemo(
    () => new Set(NAV_ITEMS.filter((item) => [...paths.keys()].some((path) => navOwnsPath(item.to, path))).map((item) => item.to)),
    [paths],
  )
}

/**
 * After two weeks away (spec 2026-10-26-first-run-onboarding, "Coming back"): one greeting line
 * above the task table, the way Gumloop, Causal and AI Studio greet on their home pages. The task
 * table and the sidebar already show the user's work, so the line only points at what waits on
 * them; what changed sits behind one pill that opens "What's new".
 */
export function WelcomeBack({ runs }: { runs: readonly RunRecord[] }) {
  const uiState = useWorkspaceUiState()
  const health = useHealth()
  const write = useOnboardingWrite()
  const [now] = React.useState(() => Date.now())
  const [showNews, setShowNews] = React.useState(false)
  const since = welcomeBackSince(uiState.data?.onboarding, now)
  if (!since) return null
  const waiting = tasksNeedingYou(runs)
  const news = announcementsSince(since, {
    designMode: health.data?.capabilities.designMode,
    automations: health.data?.capabilities.automations,
  })
  const month = new Date(since).toLocaleString('en', { month: 'long' })
  const first = waiting[0]
  const sentence = welcomeBackSentence(waiting, news.length)
  if (!sentence) return null
  return (
    <section
      data-onboarding=""
      data-slot="welcome-back"
      aria-label="Welcome back"
      className="onboarding-announcement relative mb-4 flex flex-col gap-4 rounded-xl border py-5 pr-14 pl-6 sm:flex-row sm:items-center sm:gap-8 sm:pr-20"
    >
      <div className="min-w-0 sm:flex-1">
        <h2 className="text-xl font-light tracking-tight text-foreground">Welcome back</h2>
        <p className="mt-1 text-body text-muted-foreground">{sentence}</p>
      </div>
      {}
      <div className="grid shrink-0 auto-cols-fr grid-flow-col gap-2">
        {first ? (
          <Button asChild size="sm" className="w-full font-normal">
            <Link to={`/tasks/${first.id}`} data-slot="welcome-back-waiting">
              {waiting.length > 1 ? 'Open tasks' : first.status === 'review' ? 'Review task' : 'Open task'}
            </Link>
          </Button>
        ) : null}
        {news.length > 0 ? (
          <Button
            variant="outline"
            size="sm"
            className="w-full font-normal"
            data-slot="welcome-back-news"
            onClick={() => {
              setShowNews(true)
              write({ whatsNewSeenAt: new Date().toISOString() })
            }}
          >
            See what’s new
          </Button>
        ) : null}
      </div>
      <button
        type="button"
        onClick={() => write({ welcomeBackClosedAt: new Date().toISOString() })}
        aria-label="Close welcome back"
        className="absolute top-3 right-3 grid size-8 place-items-center rounded-full text-soft-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        <XIcon className="size-4" aria-hidden="true" />
      </button>
      {showNews ? (
        <WhatsNewDialog
          items={news}
          description={`${news.length} ${news.length === 1 ? 'change' : 'changes'} since ${month}.`}
          onOpenChange={setShowNews}
        />
      ) : null}
    </section>
  )
}

/**
 * The sidebar's permanent way into "What's new" (Linear, Riverside): a row with a dot while
 * something shipped since the user last opened it. `menuItem` renders it inside the sidebar's
 * "⋯" menu (redesign, Proposal 1); the item keeps the menu open so its dialog outlives the click.
 */
export function WhatsNewNavItem({ menuItem = false }: { menuItem?: boolean } = {}) {
  const uiState = useWorkspaceUiState()
  const health = useHealth()
  const write = useOnboardingWrite()
  const [open, setOpen] = React.useState(false)
  const [now] = React.useState(() => Date.now())
  const capabilities = { designMode: health.data?.capabilities.designMode, automations: health.data?.capabilities.automations }
  const items = recentAnnouncements(capabilities, now)
  if (!uiState.data || items.length === 0) return null
  const unseen = whatsNewHasUnseen(uiState.data.onboarding, capabilities, now)
  const show = () => {
    setOpen(true)
    write({ whatsNewSeenAt: new Date().toISOString() })
  }
  const label = (
    <>
      <GiftIcon className="size-4 shrink-0" aria-hidden="true" />
      What’s new
      {unseen ? (
        <span className="ml-auto flex items-center">
          <span className="size-1.5 rounded-full bg-violet" aria-hidden="true" />
          <span className="sr-only">Unread</span>
        </span>
      ) : null}
    </>
  )
  return (
    <>
      {menuItem ? (
        <DropdownMenuItem
          data-slot="whats-new"
          onSelect={(event) => {
            event.preventDefault()
            show()
          }}
        >
          {label}
        </DropdownMenuItem>
      ) : (
        <button
          type="button"
          data-slot="whats-new"
          onClick={show}
          className="flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-ui text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          {label}
        </button>
      )}
      {open ? <WhatsNewDialog items={items} description="Recent changes in cezar." onOpenChange={setOpen} /> : null}
    </>
  )
}
