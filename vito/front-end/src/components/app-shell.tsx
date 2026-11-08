import {
  CheckIcon,
  ChevronDownIcon,
  FolderIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  LayersIcon,
  LayoutDashboardIcon,
  MenuIcon,
  PanelLeftOpenIcon,
  PlusIcon,
  SettingsIcon,
  XIcon,
} from 'lucide-react'
import * as React from 'react'
import type { ReactNode } from 'react'
import { Link as RouterLink, NavLink, matchPath, useLocation } from 'react-router'

import { TRACKER_PROVIDERS } from '@/lib/tracker-providers'
import { AddProjectDialog } from '@/components/add-project-dialog'
import { CloneProjectDialog } from '@/components/clone-project-dialog'
import { CreateProjectDialog } from '@/components/create-project-dialog'
import { DialogErrorBoundary } from '@/components/dialog-error-boundary'
import { trackAddProjectOpened } from '@/lib/telemetry'
import { CommandPaletteHint } from '@/components/command-palette-hint'
import { GithubIcon } from '@/components/icons'
import { Link, stripProjectPrefix } from '@/lib/project-router'
import { formatChord, shortcutsBlocked } from '@/lib/keybindings'
import { useCommandShortcut } from '@/lib/use-command-shortcut'
import { isSettingsPathname } from '@/lib/settings-path'
import { CEZAR_REPO_URL, formatStarCount } from '@/lib/star-promo'
import { BrandLockup, BrandMark } from '@/components/brand-mark'
import { SelfUpdateDialog } from '@/components/self-update-dialog'
import { StatusDot } from '@/components/status-dot'
import { ThemeToggle } from '@/components/theme-toggle'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Sheet, SheetTrigger } from '@/components/ui/sheet'
import { activeNavItem, activeNavPath, visibleNavItems, type NavItem } from '@/components/nav-items'
import type { TrackerKind } from '@open-mercato/cezar-api-client'
import { FOLD_ARIA_KEYS, SidebarDrawer, SidebarFoldButton, SidebarFrame, useDesktopShell, useSidebarFolded, useSidebarWidth, type SidebarResize } from '@/components/sidebar-frame'
import { cn } from '@/lib/utils'
import { exitSidebarRail, useSidebarRail } from '@/lib/sidebar-rail'
/** Tailwind's `md`. The drawer is the `<md` affordance, so this must stay in step with the
 *  `md:hidden` / `md:flex` classes below — they are the same breakpoint expressed twice, once
 *  for CSS and once for the state machine. */
const DESKTOP_MEDIA_QUERY = '(min-width: 768px)'

export type RepoChip = {
  name: string
  branch: string
}

/** The rail-mode header's project switcher: the registry's projects and the selected one. */
export type ProjectSwitcher = {
  activeId: string | null
  activeName: string | null
  projects: ReadonlyArray<{ id: string; name: string }>
}

export type AppShellProps = {
  /** The routed view. Renders into the one scrolling region. */
  children: ReactNode
  /** Repo + branch for the brand chip. Null until Step 3.1/3.2 wires `/api/health` — the chip
   *  is simply absent rather than showing an invented repo name. */
  repo?: RepoChip | null
  /** Inbox badge count. Null/0 renders no badge. Step 3.2 feeds it from the SSE stream. */
  inboxCount?: number | null
  /** Unread done-items count for the Tasks badge (#unread-done-items). Null/0 renders no badge;
   *  the container derives it from the run list via `unreadDoneCount`. */
  unreadCount?: number | null
  /** A quiet, accessible marker on Skills when a checked update remains actionable. */
  skillsUpdateAvailable?: boolean
  /** Nav items (`to`) whose feature shipped since the user started and is not opened yet. */
  newNavItems?: ReadonlySet<string>
  /** cezar version for the footer chip. Null until Step 3.1 reads it from `/api/health`. */
  version?: string | null
  /** The npm registry's newer version, when the server's update check found one (#368). The
   *  chip grows a pulsing pending dot + tooltip; absent or equal to `version`, it stays plain. */
  latestVersion?: string | null
  /** cezar's own GitHub star count for the footer's ⭐ ask. `null` — offline, rate-limited, or
   *  promos silenced with `CEZ_NO_BANNER=1` — renders NO chip at all rather than an empty one:
   *  a button asking to be clicked while admitting it cannot count is worse than no button. */
  starCount?: number | null
  /** Step 3.3's grouped task quick-list. */
  taskQuickList?: ReactNode
  /** The sidebar's machine glance (spec `.ai/specs/2026-09-20-host-telemetry-sidebar-widget.md`):
   *  effective CPU, its sparkline and compact RAM, rendered as the footer's first row. It is a
   *  SLOT because `AppShell` stays presentational and QueryClient-free - the container supplies a
   *  node whose own viewport/transport gate decides whether anything mounts at all. */
  hostWidget?: ReactNode
  /** The footer's "What's new" row (spec 2026-10-26-first-run-onboarding, "Coming back"). */
  whatsNew?: ReactNode
  /** Step 4.2's Tools dropdown trigger. */
  toolsMenu?: ReactNode
  /** Forge gating (R6 Step 1.1): `false` drops the GitHub nav item — see `visibleNavItems`.
   *  Defaults to shown so the presentational shell stays renderable alone; the container
   *  passes the health payload's truth. */
  forgeAvailable?: boolean
  /** Inbox gating (#471): `false` drops the Inbox nav item and its badge — the global inbox is
   *  opt-in via `CEZ_FOLLOWUPS=1`. Defaults to shown for the same reason as `forgeAvailable`. */
  inboxAvailable?: boolean
  /** Automations gating (#801): `false` drops the Automations nav item — GitHub automations are
   *  opt-in via `CEZ_AUTOMATIONS=1`. Defaults to shown for the same reason as `forgeAvailable`;
   *  the container passes the health payload's truth. */
  automationsAvailable?: boolean
  tracker?: TrackerKind
  /** Single-project capability gating: hides workspace-expansion affordances. Defaults off so
   *  standalone and older callers preserve the multi-project shell. */
  singleProject?: boolean
  /** Global chrome banner, rendered in its own row above the scroller. Absent renders nothing —
   *  the slot is generic and currently unused (the #391 skills promo it once held is gone,
   *  replaced by the opt-in Import panel on the Skills page). */
  banner?: ReactNode
  /** The bottom edge of the main column, above the composer row: the telemetry consent bar
   *  (docs/telemetry.md) lives here, so it never covers the view or interrupts a flow. */
  footerBanner?: ReactNode
  /** Step 3.3's multi-project sidebar: one collapsible group per registered project, each
   *  carrying its own nav + task list. When present it REPLACES the flat nav and the
   *  `taskQuickList` slot (each group brings its own copies of both); absent — the registry
   *  still loading, or unreachable — the shell renders the single-project sidebar it always
   *  did, which is the honest degradation, not a special case. */
  projectGroups?: ReactNode
  brandName?: string
  brandLogoUrl?: string | null
  /** Feeds the header shown while the sidebar is an icon rail. Absent: the header names the repo
   *  and offers no switch. */
  projectSwitcher?: ProjectSwitcher | null
}

/**
 * The drawer's close-on-navigate callback, published to whatever renders inside the sidebar's
 * slots (`projectGroups`, `taskQuickList`). The route-change effect already closes the drawer
 * for every *changed* route; this covers re-clicking a link to the CURRENT route (per the spec,
 * Tasks navigates home even when already active), which changes no pathname at all. Undefined
 * on desktop, where there is nothing to close.
 */
const SidebarNavigateContext = React.createContext<(() => void) | undefined>(undefined)

const AppShellMain = React.memo(function AppShellMain({
  children,
  mainRef,
}: {
  children: ReactNode
  mainRef: React.RefObject<HTMLElement | null>
}) {
  return (
    <main
      ref={mainRef}
      data-slot="main"
      className="row-start-3 min-h-0 overflow-y-auto overscroll-contain"
    >
      {children}
    </main>
  )
})

export function useSidebarNavigate(): (() => void) | undefined {
  return React.useContext(SidebarNavigateContext)
}

/** The main transcript owns cached/tail arrival; every other routed surface uses shell-top. */
const NO_NEW_NAV_ITEMS: ReadonlySet<string> = new Set()

export function routeOwnsScrollArrival(pathname: string): boolean {
  return matchPath({ path: '/tasks/:id', end: true }, stripProjectPrefix(pathname)) !== null
}

/**
 * The cockpit's app shell: a fixed sidebar plus a single scrolling main region.
 *
 * Layout contract (spec, "App shell & navigation"):
 *  - `h-dvh` (never `100vh` — that ignores mobile browser chrome and clips the composer).
 *  - The main column is a `auto auto 1fr auto` grid — top bar / banner / scroller / composer
 *    dock. Rows are placed explicitly (`row-start-*`) so hiding the mobile bar at `md`, or
 *    passing no `banner`, leaves that row empty instead of promoting the scroller into the
 *    `auto` row and collapsing it.
 *  - The banner is a peer row of the scroller, never a child of it: routed views own
 *    `sticky top-0` headers (at both `z-10` and `z-20`), so a banner sticking to the same edge
 *    inside `main` would tie with them in the stacking order and be painted over. Its own row
 *    keeps it visible while the view scrolls under it, with no z-index coupling to any route.
 *  - `overflow-hidden` here and on `body` means the document never scrolls; only the main
 *    region does, with `overscroll-contain` so a thread at its end doesn't rubber-band the page.
 *  - Safe-area insets are the shell's job, not each view's: left/right on the root, top on the
 *    mobile bar, bottom on the composer row (which stays mounted, so the home indicator always
 *    has its gutter even before Step R4 puts a composer in it).
 *  - Below `md` the sidebar is gone and its content moves, unchanged, into an overlay drawer
 *    (`MobileNavDrawer`). Same components, only the framing changes.
 */
export const AppShell = React.memo(function AppShell({
  children,
  repo = null,
  inboxCount = null,
  unreadCount = null,
  skillsUpdateAvailable = false,
  newNavItems = NO_NEW_NAV_ITEMS,
  version = null,
  latestVersion = null,
  starCount = null,
  taskQuickList,
  hostWidget,
  whatsNew,
  toolsMenu,
  forgeAvailable = true,
  inboxAvailable = true,
  automationsAvailable = true,
  tracker,
  singleProject = false,
  banner,
  footerBanner,
  projectGroups,
  brandName = 'cezar',
  brandLogoUrl = null,
  projectSwitcher = null,
}: AppShellProps) {
  const { pathname } = useLocation()
  const areaPathname = stripProjectPrefix(pathname)
  const activeTo = activeNavPath(areaPathname)
  const currentBase = activeNavItem(areaPathname)
  const current = currentBase?.to === '/tracker' && tracker
    ? { ...currentBase, label: TRACKER_PROVIDERS[tracker].label }
    : currentBase
  const chromeless = isSettingsPathname(pathname)
  const [menuOpen, setMenuOpen] = React.useState(false)
  const closeMenu = React.useCallback(() => setMenuOpen(false), [])
  const mainRef = React.useRef<HTMLElement>(null)
  const routeOwnsArrival = routeOwnsScrollArrival(pathname)
  const [sidebarWidth, changeSidebarWidth] = useSidebarWidth()

  React.useLayoutEffect(() => {
    if (routeOwnsArrival) return
    const main = mainRef.current
    if (main) main.scrollTop = 0
  }, [pathname, routeOwnsArrival])

  React.useEffect(() => {
    setMenuOpen(false)
  }, [pathname])

  React.useEffect(() => {
    const query = window.matchMedia?.(DESKTOP_MEDIA_QUERY)
    if (!query) return
    if (query.matches) setMenuOpen(false)
    const onChange = (event: MediaQueryListEvent) => {
      if (event.matches) setMenuOpen(false)
    }
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [])

  const items = React.useMemo(
    () => visibleNavItems({ forge: forgeAvailable, inbox: inboxAvailable, automations: automationsAvailable, tracker }),
    [forgeAvailable, inboxAvailable, automationsAvailable, tracker],
  )

  const nav = {
    activeTo,
    items,
    repo,
    inboxCount: inboxAvailable ? inboxCount : null,
    unreadCount,
    skillsUpdateAvailable,
    newNavItems,
    version,
    latestVersion,
    starCount,
    taskQuickList,
    hostWidget,
    whatsNew,
    toolsMenu,
    projectGroups,
    singleProject,
    brandName,
    brandLogoUrl,
  }

  const desktop = useDesktopShell()
  const railed = useSidebarRail()
  const [folded] = useSidebarFolded()
  const rail = !chromeless && (railed || folded)

  return (
    <div
      data-slot="app-shell"
      data-desktop={desktop ?? undefined}
      data-chromeless={chromeless ? '' : undefined}
      className="flex h-dvh overflow-hidden bg-background text-foreground pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]"
    >
      {}
      {desktop === 'macos' ? (
        <div
          data-slot="desktop-titlebar"
          data-tauri-drag-region=""
          className="fixed inset-x-0 top-0 z-[60] flex h-[28px] select-none items-center pl-[80px]"
        >
          {version && latestVersion && latestVersion !== version ? (
            <TitlebarUpdateButton latestVersion={latestVersion} brandName={brandName} />
          ) : null}
        </div>
      ) : null}
      {chromeless ? null : railed ? (
        <FocusSidebarRail {...nav} desktop={desktop} />
      ) : (
        <Sidebar {...nav} width={sidebarWidth} onWidthChange={changeSidebarWidth} desktop={desktop} />
      )}
      <div
        className={cn(
          'grid min-w-0 flex-1 grid-rows-[auto_auto_1fr_auto] overflow-hidden',
          desktop === 'macos' && 'pt-[28px]',
        )}
      >
        {}
        {}
        {chromeless ? null : (
          <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
            <MobileTopBar title={current?.label ?? brandName} />
            {}
            <MobileNavDrawer {...nav} onNavigate={closeMenu} />
          </Sheet>
        )}
        {rail ? (
          <ProjectHeader
            switcher={projectSwitcher}
            fallbackName={repo?.name ?? brandName}
            activeTo={activeTo}
          />
        ) : null}

        {banner ? (
          <div data-slot="banner-slot" className="row-start-2">
            {banner}
          </div>
        ) : null}

        <AppShellMain mainRef={mainRef}>{children}</AppShellMain>

        {}
        <div
          data-slot="composer"
          className="row-start-4 pb-[env(safe-area-inset-bottom)]"
        >
          {footerBanner}
        </div>
      </div>
    </div>
  )
})

/**
 * The title strip's "Update cezar" button (desktop shell only): shown whenever the channel the
 * cockpit follows has something newer than what is running, sitting right after the traffic
 * lights where the native title would be. With nothing running, one click starts the update and
 * the dialog shows the install log and the restart. With tasks in flight the dialog opens to its
 * warning instead and waits for "Update & restart": a restart interrupts them.
 */
function TitlebarUpdateButton({ latestVersion, brandName }: { latestVersion: string; brandName: string }) {
  const [open, setOpen] = React.useState(false)
  return (
    <>
      <button
        type="button"
        data-slot="titlebar-update"
        onClick={() => setOpen(true)}
        title={`Update ${brandName} to v${latestVersion} and restart`}
        className="inline-flex h-[18px] items-center gap-1 rounded-full border border-primary/40 bg-primary/15 px-2 text-meta font-semibold text-foreground transition-colors hover:bg-primary/30"
      >
        <StatusDot tone="pending" pulse className="size-[5px] shrink-0" />
        Update {brandName}
        <span className="font-mono font-medium text-muted-foreground">v{latestVersion}</span>
      </button>
      {open ? <SelfUpdateDialog open={open} onOpenChange={setOpen} autoApply={latestVersion} brandName={brandName} /> : null}
    </>
  )
}

type NavProps = {
  activeTo: string | null
  items: NavItem[]
  repo: RepoChip | null
  inboxCount: number | null
  unreadCount: number | null
  skillsUpdateAvailable: boolean
  newNavItems: ReadonlySet<string>
  version: string | null
  latestVersion: string | null
  starCount: number | null
  taskQuickList?: ReactNode
  hostWidget?: ReactNode
  whatsNew?: ReactNode
  toolsMenu?: ReactNode
  projectGroups?: ReactNode
  brandName: string
  brandLogoUrl: string | null
  singleProject: boolean
}

/** The desktop column: the shared `SidebarFrame` (resizable, #788) around the app's content,
 *  foldable into a rail. Focus follows a fold the user makes, so the keyboard is never dropped. */
const Sidebar = React.memo(function Sidebar({
  width,
  onWidthChange,
  desktop = null,
  ...props
}: NavProps & SidebarResize & { desktop?: 'macos' | 'windows' | 'linux' | null }) {
  const [folded, setFolded] = useSidebarFolded()
  const [toggled, setToggled] = React.useState(false)
  const foldButton = React.useRef<HTMLButtonElement>(null)
  React.useEffect(() => {
    if (toggled && !folded) foldButton.current?.focus()
  }, [toggled, folded])
  const toggle = (next: boolean) => {
    setToggled(true)
    setFolded(next)
  }
  useCommandShortcut(
    'b',
    () => {
      if (shortcutsBlocked()) return
      const active = document.activeElement
      setToggled(!active || active === document.body || active.closest('[data-slot="sidebar"], [data-slot="sidebar-rail"]') !== null)
      setFolded(!folded)
    },
    { inEditable: true },
  )
  if (folded) {
    return (
      <SidebarIconRail
        {...props}
        slot="sidebar-rail"
        onExpand={() => toggle(false)}
        expandTitle={`Show sidebar (${formatChord('Mod+B')})`}
        expandShortcut={FOLD_ARIA_KEYS}
        autoFocus={toggled}
        desktop={desktop}
      />
    )
  }
  return (
    <SidebarFrame width={width} onWidthChange={onWidthChange} titlebarInset={desktop === 'macos'}>
      <SidebarContent
        {...props}
        compactHeader={desktop === 'macos'}
        headerAction={<SidebarFoldButton ref={foldButton} onFold={() => toggle(true)} />}
      />
    </SidebarFrame>
  )
})

/** The rail a Focus view holds. ⌘B lives on `Sidebar`, which is unmounted here, so the rail
 *  carries its own: same chord as its expand button, which turns Focus off. */
function FocusSidebarRail({ desktop, ...props }: NavProps & { desktop: 'macos' | 'windows' | 'linux' | null }) {
  useCommandShortcut(
    'b',
    () => {
      if (shortcutsBlocked()) return
      exitSidebarRail()
    },
    { inEditable: true },
  )
  return (
    <SidebarIconRail
      {...props}
      slot="focus-sidebar-rail"
      onExpand={exitSidebarRail}
      expandTitle={`Show sidebar (${formatChord('Mod+B')}, turns Focus off)`}
      expandShortcut={FOLD_ARIA_KEYS}
      desktop={desktop}
    />
  )
}

/**
 * The sidebar folded to icons — by the user (⌘B, `slot="sidebar-rail"`) or by a view holding
 * Focus (`focus-sidebar-rail`, spec 2026-10-22-html-artifacts-and-impact R2). One rail for both:
 * the mark, the New task `+`, every project area as an icon, and the expand button at the foot.
 * Desktop only — below `md` the drawer is the sidebar and there is no width to win back.
 */
function SidebarIconRail({
  slot,
  items,
  activeTo,
  inboxCount,
  unreadCount,
  skillsUpdateAvailable,
  newNavItems,
  brandName,
  brandLogoUrl,
  onExpand,
  expandTitle,
  expandShortcut,
  autoFocus = false,
  desktop,
}: Pick<NavProps, 'items' | 'activeTo' | 'inboxCount' | 'unreadCount' | 'skillsUpdateAvailable' | 'newNavItems' | 'brandName' | 'brandLogoUrl'> & {
  slot: 'sidebar-rail' | 'focus-sidebar-rail'
  onExpand: () => void
  expandTitle: string
  expandShortcut?: string
  /** Only after a fold the user just made, never on a page that loads folded. */
  autoFocus?: boolean
  desktop: 'macos' | 'windows' | 'linux' | null
}) {
  return (
    <aside
      data-slot={slot}
      className={cn(
        'hidden w-12 shrink-0 flex-col items-center gap-1 border-r border-border bg-sidebar pt-[max(env(safe-area-inset-top),0.75rem)] pb-[max(env(safe-area-inset-bottom),0.5rem)] md:flex',
        desktop === 'macos' && 'pt-[36px]',
      )}
    >
      <span data-slot="rail-brand" role="img" aria-label={brandName} title={brandName} className="flex h-8 items-center text-foreground">
        {brandLogoUrl ? <img src={brandLogoUrl} alt="" className="size-[22px] object-contain" /> : <BrandMark height={22} />}
      </span>
      <Button asChild variant="contrast" size="icon-sm" className="mt-1">
        <Link to="/new" data-slot="rail-new-task" aria-label="New task" title="New task (C)">
          <PlusIcon className="size-4" aria-hidden="true" />
        </Link>
      </Button>
      <nav aria-label="Main" className="flex min-h-0 flex-col items-center gap-1 overflow-y-auto pt-2">
        {items.map((item) => {
          const Icon = item.icon
          const isActive = item.to === activeTo
          const marked =
            (item.badge === 'inbox-count' && Boolean(inboxCount))
            || (item.badge === 'tasks-unread' && Boolean(unreadCount))
            || (item.badge === 'skills-update' && skillsUpdateAvailable)
            || newNavItems.has(item.to)
          return (
            <Link
              key={item.to}
              to={item.to}
              aria-label={item.label}
              title={item.label}
              aria-current={isActive ? 'page' : undefined}
              className={cn(
                'relative flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground',
                isActive && 'bg-muted text-foreground',
              )}
            >
              <Icon className="size-4" aria-hidden="true" />
              {marked ? (
                <span data-slot="rail-marker" aria-hidden="true" className="absolute top-1 right-1 size-1.5 rounded-full bg-violet" />
              ) : null}
            </Link>
          )
        })}
      </nav>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        data-slot={slot === 'sidebar-rail' ? 'sidebar-unfold' : undefined}
        data-action={slot === 'focus-sidebar-rail' ? 'expand-sidebar' : undefined}
        aria-label="Show sidebar"
        aria-keyshortcuts={expandShortcut}
        title={expandTitle}
        autoFocus={autoFocus}
        onClick={onExpand}
        className="mt-auto shrink-0 text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <PanelLeftOpenIcon className="size-4" aria-hidden="true" />
      </Button>
    </aside>
  )
}

/**
 * The main column's header while the sidebar is a rail: the selected project's name, and a
 * dropdown to switch to another one, landing on the same area (Git stays Git). Desktop only —
 * below `md` the mobile top bar owns row 1.
 */
function ProjectHeader({
  switcher,
  fallbackName,
  activeTo,
}: {
  switcher: ProjectSwitcher | null
  fallbackName: string
  activeTo: string | null
}) {
  const name = switcher?.activeName ?? fallbackName
  const projects = switcher?.projects ?? []
  return (
    <header
      data-slot="project-header"
      className="row-start-1 hidden h-11 shrink-0 items-center border-b border-border bg-card px-3 md:flex"
    >
      {projects.length === 0 ? (
        <span data-slot="project-header-name" className="truncate px-2 text-body font-semibold">{name}</span>
      ) : (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              data-slot="project-switcher"
              aria-label={`Project: ${name} — switch project`}
              className="min-w-0 gap-1.5 px-2 text-body font-semibold"
            >
              <span className="truncate">{name}</span>
              <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-60">
            <DropdownMenuLabel className="text-xs text-soft-foreground">Projects</DropdownMenuLabel>
            <DropdownMenuSeparator />
            {projects.map((project) => {
              const current = project.id === switcher?.activeId
              return (
                <DropdownMenuItem key={project.id} asChild>
                  {}
                  <RouterLink
                    to={`/p/${encodeURIComponent(project.id)}${activeTo && activeTo !== '/' ? activeTo : '/'}`}
                    data-slot="project-switcher-item"
                    aria-current={current ? 'true' : undefined}
                  >
                    <span className="min-w-0 flex-1 truncate">{project.name}</span>
                    {current ? <CheckIcon className="size-4" aria-hidden="true" /> : null}
                  </RouterLink>
                </DropdownMenuItem>
              )
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </header>
  )
}

/** The `<md` drawer: the shared `SidebarDrawer` around the SAME content the column renders. */
const MobileNavDrawer = React.memo(function MobileNavDrawer({ onNavigate, ...props }: NavProps & { onNavigate: () => void }) {
  return (
    <SidebarDrawer slot="mobile-nav-drawer" title="Navigation">
      {(closeButton) => <SidebarContent {...props} onNavigate={onNavigate} headerAction={closeButton} />}
    </SidebarDrawer>
  )
})

/**
 * Everything inside the sidebar: brand lockup, New task CTA, nav, quick-list, footer. Framed by
 * `Sidebar` on desktop and by `MobileNavDrawer` below `md` — the two callers differ only in the
 * box around this, which is what keeps the mobile nav from drifting away from the desktop one.
 *
 * The safe-area insets live here rather than on the frames because both need them: the drawer is
 * a full-height overlay under the same notch and home indicator the sidebar sits under.
 */
function SidebarContent({
  activeTo,
  items,
  repo,
  inboxCount,
  unreadCount,
  skillsUpdateAvailable,
  newNavItems,
  version,
  latestVersion,
  starCount,
  taskQuickList,
  hostWidget,
  whatsNew,
  toolsMenu,
  projectGroups,
  singleProject,
  brandName,
  brandLogoUrl,
  onNavigate,
  headerAction,
  compactHeader = false,
}: NavProps & {
  brandName: string
  brandLogoUrl: string | null
  /** Fires on any in-drawer navigation. The route-change effect already closes the drawer for
   *  every *changed* route; this also covers re-clicking the active item (per the spec, Tasks
   *  navigates home even when already active), which changes no pathname at all. */
  onNavigate?: () => void
  /** The drawer's close button. Absent on desktop, which has nothing to close. */
  headerAction?: ReactNode
  /** Under the desktop shell's title strip the brand row already has 28px above it, so it
   *  gives up most of its own top padding — otherwise the logo floats a full toolbar's height
   *  below the traffic lights. */
  compactHeader?: boolean
}) {
  return (
    <div
      data-slot="sidebar-content"
      className="@container/sidebar flex min-h-0 flex-1 flex-col pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]"
    >
      <div className={cn('flex items-center gap-[9px] px-3.5 pb-2.5', compactHeader ? 'pt-1.5' : 'pt-3.5')}>
        <BrandLockup name={brandName} logoUrl={brandLogoUrl} />
        {}
        {repo && !projectGroups ? (
          <span
            data-slot="repo-chip"
            className="ml-auto truncate font-mono text-meta font-medium text-soft-foreground"
          >
            {repo.name} / {repo.branch}
          </span>
        ) : null}
        {headerAction ? (
          <div className={cn('shrink-0', (!repo || projectGroups) && 'ml-auto')}>{headerAction}</div>
        ) : null}
      </div>

      <div className="flex gap-1.5 px-2.5 pt-1 pb-2">
        <Button asChild variant="contrast" className="relative min-w-0 flex-1 justify-center">
          {}
          <Link to="/new" onClick={onNavigate}>
            <PlusIcon className="size-[15px]" aria-hidden="true" />
            New task
            {}
            <kbd
              aria-hidden="true"
              className="absolute right-2.5 rounded-[5px] border border-b-2 border-contrast-foreground/25 bg-transparent px-[5px] py-px font-mono text-micro font-medium text-contrast-foreground/60"
            >
              C
            </kbd>
          </Link>
        </Button>
        {singleProject ? null : <AddProjectMenu />}
      </div>

      {}
      <div className="shrink-0 px-1.5">
        <DashboardLink onNavigate={onNavigate} />
      </div>
      {projectGroups ? (
        <>
          {}
          <div className="shrink-0 border-b border-border px-1.5 pt-0.5 pb-2">
            <AllTasksLink onNavigate={onNavigate} />
          </div>
          {}
          <div
            data-slot="project-groups"
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-1.5 pt-1.5 pb-2"
          >
            <SidebarNavigateContext.Provider value={onNavigate}>
              {projectGroups}
            </SidebarNavigateContext.Provider>
          </div>
        </>
      ) : (
        <>
          <nav aria-label="Main" className="px-2.5 py-1.5">
            {items.map((item) => {
              const isActive = item.to === activeTo
              const Icon = item.icon
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  onClick={onNavigate}
                  aria-current={isActive ? 'page' : undefined}
                  className={cn(
                    'flex h-11 w-full items-center gap-2.5 rounded-md px-2.5 text-ui font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground md:h-[34px]',
                    isActive && 'bg-muted font-semibold text-foreground'
                  )}
                >
                  <Icon className="size-4 shrink-0" aria-hidden="true" />
                  {item.label}
                  {item.badge === 'inbox-count' && inboxCount ? (
                    <span
                      data-slot="nav-badge"
                      className="ml-auto rounded-full bg-violet px-1.5 py-px text-micro font-semibold text-violet-foreground"
                    >
                      {inboxCount}
                    </span>
                  ) : null}
                  {}
                  {item.badge === 'tasks-unread' && unreadCount ? (
                    <span
                      data-slot="nav-unread-badge"
                      title={`${unreadCount} unread finished ${unreadCount === 1 ? 'task' : 'tasks'}`}
                      className="ml-auto rounded-full bg-violet px-1.5 py-px text-micro font-semibold text-violet-foreground"
                    >
                      {unreadCount}
                    </span>
                  ) : null}
                  {item.badge === 'skills-update' && skillsUpdateAvailable ? (
                    <span
                      data-slot="nav-update-marker"
                      className="ml-auto flex items-center"
                    >
                      <span className="size-1.5 rounded-full bg-violet" aria-hidden="true" />
                      <span className="sr-only">Skills update available</span>
                    </span>
                  ) : null}
                  {newNavItems.has(item.to) ? (
                    <span data-slot="nav-new-marker" className="ml-auto flex items-center">
                      <span className="size-1.5 rounded-full bg-violet" aria-hidden="true" />
                      <span className="sr-only">New</span>
                    </span>
                  ) : null}
                </Link>
              )
            })}
          </nav>

          {}
          <div
            data-slot="task-quick-list"
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2.5 pb-2"
          >
            {taskQuickList}
          </div>
        </>
      )}

      {}
      <div
        data-slot="sidebar-footer"
        className="flex flex-col gap-1.5 border-t border-border px-3.5 py-2.5"
      >
        {whatsNew}
        {hostWidget}
        <CommandPaletteHint />
        <div data-slot="sidebar-footer-controls" className="flex items-center gap-2">
          {}
          <div data-slot="tools-menu" className="shrink-0">
            {toolsMenu}
          </div>
          {version ? <VersionChip version={version} latestVersion={latestVersion} brandName={brandName} /> : null}
          {starCount === null ? null : <StarChip count={starCount} />}
          <GlobalSettingsLink onNavigate={onNavigate} className="ml-auto" />
          <ThemeToggle />
        </div>
      </div>
    </div>
  )
}

/**
 * The shared skin of the sidebar's two top-level doors — Dashboard and All tasks. They stack
 * directly on top of each other, so they are peers and must be painted as one: the same row
 * height, the same type scale, the same violet icon.
 *
 * ONE constant rather than two copies on purpose. Dashboard shipped as its own inline class
 * string and drifted to `min-h-11`/`text-sm`/no icon colour, which read on desktop as an 8px
 * taller row with the only grey icon of the pair. A shared string is what makes the next tweak
 * land on both rows or on neither.
 *
 * Not the per-project nav rows below them: those are a lower tier (muted foreground, semibold
 * only when active, `md:h-[34px]`) and are deliberately NOT peers of these two.
 */
const SIDEBAR_SECTION_LINK_CLASS =
  'flex h-11 w-full items-center gap-2.5 rounded-md px-2.5 text-ui font-semibold text-foreground transition-colors hover:bg-muted md:h-9'

/**
 * The accent icon of a top-level door — violet, the same hue the tag chips and the Tasks page's
 * own selected filters use, so the door and the room match. Full strength once the row is the
 * current page.
 */
function sidebarSectionIconClass(isActive: boolean) {
  return cn('size-4 shrink-0', isActive ? 'text-violet' : 'text-violet/70')
}

/**
 * The way into the cross-project Dashboard (`/dashboard`).
 *
 * A `NavLink`, unlike its `AllTasksLink` neighbour: `/dashboard` carries its own view and period
 * query strings (`?view=costs`, `?period=30d`), and NavLink's path-only matching keeps the row
 * lit across all of them where a `pathname ===` check on a full location would not.
 */
function DashboardLink({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <NavLink
      to="/dashboard"
      data-slot="dashboard-link"
      onClick={onNavigate}
      className={({ isActive }) => cn(SIDEBAR_SECTION_LINK_CLASS, isActive && 'bg-muted')}
    >
      {({ isActive }) => (
        <>
          <LayoutDashboardIcon className={sidebarSectionIconClass(isActive)} aria-hidden="true" />
          Dashboard
        </>
      )}
    </NavLink>
  )
}

/**
 * The way into the global Tasks page (`/tasks`) — every project's work in one table, filtered
 * and grouped by project, tag, status or workflow.
 *
 * A PLAIN router Link, like the footer's global-settings one and for the same reason: the page
 * sits outside every project, and the scoped `Link` this file otherwise uses would prefix it
 * with the active `/p/<id>`, which is not a route. Its own icon (layers, not the per-project
 * checklist) so the two Tasks surfaces never read as the same button.
 */
function AllTasksLink({ onNavigate }: { onNavigate?: () => void }) {
  const { pathname } = useLocation()
  const isActive = pathname === '/tasks'
  return (
    <RouterLink
      to="/tasks"
      data-slot="all-tasks-link"
      onClick={onNavigate}
      aria-current={isActive ? 'page' : undefined}
      className={cn(SIDEBAR_SECTION_LINK_CLASS, isActive && 'bg-muted')}
    >
      <LayersIcon className={sidebarSectionIconClass(isActive)} aria-hidden="true" />
      All tasks
    </RouterLink>
  )
}

/**
 * The footer's way into `/settings/global/*` (multi-project spec, "Sidebar → Footer").
 *
 * A PLAIN router Link, deliberately: global settings sit outside every project, and the scoped
 * `Link` this file otherwise uses would prefix the target with the active `/p/<id>` — a path
 * that is not a route. Icon-only to keep the footer's one row intact; the accessible name and
 * the tooltip both carry the label.
 */
function GlobalSettingsLink({
  className,
  onNavigate,
}: {
  className?: string
  onNavigate?: () => void
}) {
  return (
    <Button asChild variant="ghost" size="icon" className={cn('size-7', className)}>
      <RouterLink
        to="/settings/global"
        data-slot="global-settings-link"
        aria-label="Global settings"
        title="Global settings"
        onClick={onNavigate}
      >
        <SettingsIcon className="size-4" aria-hidden="true" />
      </RouterLink>
    </Button>
  )
}

/**
 * The "Add project" dropdown beside the New task CTA (multi-project spec, "Sidebar → Header").
 *
 * "Open local folder…" opens the folder-browser dialog (step 4.2); "Clone from GitHub…" opens
 * the checkout dialog (step 4.3); "New project…" opens the create dialog (spec
 * 2026-09-29-create-new-project) — a fresh git repo, optionally a new private GitHub repo.
 *
 * Neither item is gh-gated here, deliberately. The spec's "disabled with a reason when `gh` is
 * unavailable" would mean reading `GET /api/health` from this component — and the dialogs are
 * mounted only while open precisely BECAUSE this shell must keep rendering where no QueryClient
 * is provided. So the degradation lands one click later instead, in the dialog, which shows the
 * server's own `gh CLI not found — install it and run 'gh auth login'` verbatim: the same
 * information, at the moment it is actionable, without a query in the shell.
 *
 * The dialogs are mounted only while open, ON PURPOSE: they are the one part of this shell that
 * talks to the API (queries + a mutation), and the shell itself must keep rendering in the
 * places that mount it without a QueryClient. The cost is no close animation, which is the
 * cheaper half of the trade.
 */
function AddProjectMenu() {
  const [browsing, setBrowsing] = React.useState(false)
  const [cloning, setCloning] = React.useState(false)
  const [creating, setCreating] = React.useState(false)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {}
        <Button
          variant="outline"
          size="icon"
          aria-label="Add project"
          title="Add project"
          className="size-11 shrink-0 md:size-9"
        >
          <FolderOpenIcon className="size-4" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <DropdownMenuLabel className="text-xs text-soft-foreground">Add project</DropdownMenuLabel>
        <DropdownMenuItem
          data-slot="add-project-local"
          onSelect={() => {
            setBrowsing(true)
            trackAddProjectOpened('folder')
          }}
        >
          <FolderIcon aria-hidden="true" />
          Open local folder…
        </DropdownMenuItem>
        <DropdownMenuItem
          data-slot="add-project-clone"
          onSelect={() => {
            setCloning(true)
            trackAddProjectOpened('clone')
          }}
        >
          <GithubIcon aria-hidden="true" />
          Clone from GitHub…
        </DropdownMenuItem>
        <DropdownMenuItem
          data-slot="add-project-create"
          onSelect={() => {
            setCreating(true)
            trackAddProjectOpened('new')
          }}
        >
          <FolderPlusIcon aria-hidden="true" />
          New project…
        </DropdownMenuItem>
      </DropdownMenuContent>
      {browsing ? (
        <DialogErrorBoundary label="Open local folder" onError={() => setBrowsing(false)}>
          <AddProjectDialog open onOpenChange={setBrowsing} />
        </DialogErrorBoundary>
      ) : null}
      {cloning ? (
        <DialogErrorBoundary label="Clone from GitHub" onError={() => setCloning(false)}>
          <CloneProjectDialog open onOpenChange={setCloning} />
        </DialogErrorBoundary>
      ) : null}
      {creating ? (
        <DialogErrorBoundary label="New project" onError={() => setCreating(false)}>
          <CreateProjectDialog open onOpenChange={setCreating} />
        </DialogErrorBoundary>
      ) : null}
    </DropdownMenu>
  )
}


/**
 * The footer's `v{version}` chip — exported, with `StarChip`, for the settings sidebar's footer,
 * which mirrors this one (spec 2026-10-13-unified-settings). When the server's npm-registry check found something newer
 * (`latestVersion`, #368), the chip grows a pulsing pending-tone dot and names the version in
 * its tooltip — an affordance, not an alert: updating is optional, so the chrome stays quiet.
 *
 * The chip is the controls row's ONE elastic item, and that is load-bearing. Every other control
 * there is `shrink-0` (the icon buttons inherit it from the button base class), so whatever a
 * version string costs beyond the column's width has to come out of somewhere — and while this
 * chip was `shrink-0` too, there was nowhere for it to come from: a nightly version (#876's
 * dist-tag, some 173px of it) shoved the gear and the theme toggle clean outside the sidebar
 * rather than clipping anything. Truncating from the tail keeps the half that carries meaning,
 * the semver, and the `title` keeps the whole string — which is why the tooltip is now there
 * even with no update to announce.
 */
export function VersionChip({ version, latestVersion, brandName }: { version: string; latestVersion: string | null; brandName: string }) {
  const updateAvailable = Boolean(latestVersion && latestVersion !== version)
  const [open, setOpen] = React.useState(false)
  return (
    <>
      <button
        type="button"
        data-slot="version-chip"
        data-update-available={updateAvailable ? 'true' : undefined}
        title={updateAvailable ? `v${version} — update available: v${latestVersion}` : `v${version}`}
        aria-label={updateAvailable ? `${brandName} v${version}, update to v${latestVersion} available — open updater` : `${brandName} v${version} — open updater`}
        onClick={() => setOpen(true)}
        className="flex min-w-0 cursor-pointer items-center gap-1 rounded-full border border-border px-1.5 py-px font-mono text-micro font-medium text-soft-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        {updateAvailable ? <StatusDot tone="pending" pulse className="size-[5px] shrink-0" /> : null}
        <span className="truncate">v{version}</span>
      </button>
      {open ? <SelfUpdateDialog open={open} onOpenChange={setOpen} brandName={brandName} /> : null}
    </>
  )
}

/**
 * The footer's ⭐ ask: a link to cezar's repository with its current star count.
 *
 * It is a request and only a request. Nothing about cezar behaves differently for someone who
 * never clicks it, there is no reward on the other side, and it cannot be "completed" — which is
 * also why it has no dismiss control: a chip the size of the version chip, sitting quietly in the
 * chrome, has nothing to dismiss.
 *
 * `shrink-0`, unlike `VersionChip`. That chip is the controls row's ONE elastic item on purpose
 * (#876: a long nightly version string has to come out of somewhere), and a second elastic
 * control would give the row two ways to lose — this one is at most six characters wide
 * (`⭐ 12.3k`), so it can afford to be rigid and let the version string keep the give.
 *
 * `rel="noreferrer"` alongside `noopener`: a local cockpit's URL is nobody's business, and the
 * whole point of the ask is that github.com learns nothing about the person making it.
 */
export function StarChip({ count }: { count: number }) {
  const formatted = formatStarCount(count)
  return (
    <a
      data-slot="star-chip"
      href={CEZAR_REPO_URL}
      target="_blank"
      rel="noopener noreferrer"
      title={`Star cezar on GitHub — ${count.toLocaleString()} stars`}
      aria-label={`Star cezar on GitHub — ${count.toLocaleString()} stars`}
      className="flex shrink-0 items-center gap-1 rounded-full border border-border px-1.5 py-px font-mono text-micro font-medium text-soft-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      <span aria-hidden="true">⭐</span>
      <span>{formatted}</span>
    </a>
  )
}

/** Mobile chrome (<md): the sidebar's replacement. Its menu button opens `MobileNavDrawer`. */
function MobileTopBar({ title }: { title: string }) {
  return (
    <header
      data-slot="mobile-top-bar"
      className="row-start-1 border-b border-border bg-card pt-[env(safe-area-inset-top)] md:hidden"
    >
      <div className="flex h-11 items-center gap-2.5 px-3">
        {}
        <SheetTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Open menu"
            className="-ml-1.5 size-11"
          >
            <MenuIcon className="size-[17px]" aria-hidden="true" />
          </Button>
        </SheetTrigger>
        <span className="truncate text-body font-semibold">{title}</span>
        {}
        <div data-slot="mobile-status" className="ml-auto flex items-center gap-2" />
      </div>
    </header>
  )
}
