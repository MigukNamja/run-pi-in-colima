import { Loader2Icon, PanelRightIcon, PlusIcon, SquareIcon, TerminalIcon, XIcon } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'

import { useHealth } from '@/api/queries'
import type { TerminalSession } from '@open-mercato/cezar-api-client'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { IconTooltip } from '@/components/ui/icon-tooltip'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { cn } from '@/lib/utils'

import {
  DRAWER_HEIGHT_STEP,
  DRAWER_HEIGHT_STEP_LARGE,
  MAX_DRAWER_HEIGHT,
  MIN_DRAWER_HEIGHT,
  clampDrawerHeight,
} from './drawer-state'
import { CommandPicker, DetectedUrlsStrip } from './terminal-extras'
import { TerminalPane } from './terminal-pane'
import type { TerminalScope } from './terminal-scope'

/**
 * The bottom terminal drawer (spec `.ai/specs/2026-10-07-task-workspace.md` §6).
 *
 * Several tabs, each its own PTY session in this task's worktree, shared by every saved layout —
 * the drawer belongs to the TASK, not to a layout, so switching layouts keeps the same shells.
 *
 * Tab names come from the SERVER, which reads them off the process table rather than from what
 * was typed (`server/terminal/foreground.ts`). That is also where `busy` comes from, so the name
 * on a tab and the warning you get for closing it can never disagree.
 */

/** How often the tab strip re-reads labels and busy flags. The output itself does not wait for
 *  this — each pane streams on its own — so this only has to be quick enough that a tab renames
 *  itself promptly when a command starts. */
const STATE_REFRESH_MS = 2_000

export function TerminalDrawer({
  scope,
  height,
  onHeightChange,
  onClose,
  onMoveToColumn,
  onOpenInBrowser,
  fill = false,
}: {
  /** Whose shells these are — a task's (`taskTerminalScope`) or the project's (`projectTerminalScope`). */
  scope: TerminalScope
  height: number
  onHeightChange: (height: number) => void
  /** Absent in a workspace column, which the column's own header closes. */
  onClose?: () => void
  /** Moves the same shells into a column of the layout. Absent in a column. */
  onMoveToColumn?: () => void
  /** Fill a task-workspace column instead of docking at the bottom with a resizable height. */
  fill?: boolean
  /** Opens a detected address in a Browser column (spec §7). Returns false when the layout had
   *  no room, so the strip can say so. Absent where there is no Preview to open one in. */
  onOpenInBrowser?: (url: string) => boolean
}) {
  const scopeRef = useRef(scope)
  scopeRef.current = scope
  const scopeKey = scope.key

  const [sessions, setSessions] = useState<TerminalSession[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [unavailable, setUnavailable] = useState<string | null>(null)
  const [starting, setStarting] = useState(true)
  /** The tab a close is waiting on, because something is running in it (spec §6). */
  const [confirming, setConfirming] = useState<TerminalSession | null>(null)

  const health = useHealth()
  const hostLabel = typeof window === 'undefined' ? 'this host' : window.location.host
  const repoRoot = health.data?.repo?.root ?? health.data?.repoRoot ?? ''
  const projectLabel = repoRoot.split(/[\\/]/).filter(Boolean).pop() ?? 'project'

  useEffect(() => {
    let cancelled = false
    setStarting(true)
    setUnavailable(null)
    setSessions([])
    setActiveId(null)

    void (async () => {
      try {
        const state = await scopeRef.current.state()
        if (cancelled) return
        if (!state.available) {
          setUnavailable(state.reason ?? 'The terminal is not available in this cockpit.')
          return
        }
        setShells(state.shells ?? [])
        const existing = state.sessions.filter((session) => session.exitCode === null)
        const live = existing.length > 0 ? existing : [await scopeRef.current.create({})]
        if (cancelled) return
        setSessions(live)
        setActiveId(live[0]?.id ?? null)
      } catch (error) {
        if (!cancelled) setUnavailable(error instanceof Error ? error.message : String(error))
      } finally {
        if (!cancelled) setStarting(false)
      }
    })()

    return () => {
      cancelled = true
    }
  }, [scopeKey])

  useEffect(() => {
    if (unavailable || starting) return
    let active = true
    const timer = setInterval(() => {
      void scopeRef.current.state()
        .then((state) => {
          if (!active || !state.available) return
          setSessions(state.sessions)
          setActiveId((current) =>
            current && state.sessions.some((entry) => entry.id === current)
              ? current
              : (state.sessions[0]?.id ?? null),
          )
        })
        .catch(() => {})
    }, STATE_REFRESH_MS)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [scopeKey, starting, unavailable])

  /** What this host will open (spec §6, "shell selection"). The server decides; the picker only
   *  offers what it sent, and an older server that sends nothing leaves the choice out. */
  const [shells, setShells] = useState<string[]>([])

  const addTab = useCallback((shell?: string) => {
    void scopeRef.current.create(shell ? { shell } : {})
      .then((session) => {
        setSessions((current) => [...current, session])
        setActiveId(session.id)
      })
      .catch((error: unknown) => {
        setUnavailable(error instanceof Error ? error.message : String(error))
      })
  }, [])

  /**
   * `Ctrl/Cmd + Shift + \`` opens another tab (spec §6: "Add a tab with a `+` button or a
   * keyboard shortcut") — VS Code's own binding for the same act, which is the terminal strip
   * this drawer is modelled on.
   *
   * Shift is what keeps it off the shell's own keyboard: a bare Ctrl-key combination belongs to
   * the program running in the PTY, and intercepting one would make this drawer a worse terminal
   * than the one it embeds.
   */
  useEffect(() => {
    if (unavailable) return
    const onKey = (event: KeyboardEvent) => {
      if (!event.shiftKey || !(event.ctrlKey || event.metaKey)) return
      if (event.code !== 'Backquote') return
      event.preventDefault()
      addTab()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [addTab, unavailable])

  /** Close a tab and stop its process tree. The last tab closing hides the drawer (spec §6). */
  const closeTab = useCallback(
    (session: TerminalSession) => {
      setConfirming(null)
      void scopeRef.current.stop(session.id).catch(() => {})
      setSessions((current) => {
        const index = current.findIndex((entry) => entry.id === session.id)
        const remaining = current.filter((entry) => entry.id !== session.id)
        if (remaining.length === 0) onClose?.()
        else if (index >= 0) {
          setActiveId((active) =>
            active === session.id ? (remaining[Math.min(index, remaining.length - 1)]?.id ?? null) : active,
          )
        }
        return remaining
      })
    },
    [onClose],
  )

  /**
   * Run a discovered (or typed) command in a NEW tab — never in the one being looked at.
   *
   * The spec is explicit that a selected command runs in a new terminal tab, and the reason is
   * worth stating: the tab you are looking at may be mid-build, and a command typed into it
   * would either queue behind that or interleave with it.
   */
  const runCommand = useCallback(
    (command: string) => {
      void scopeRef.current.create({})
        .then(async (session) => {
          setSessions((current) => [...current, session])
          setActiveId(session.id)
          await scopeRef.current.write(session.id, `${command}\r`)
        })
        .catch(() => {})
    },
    [],
  )

  const active = sessions.find((entry) => entry.id === activeId) ?? null

  return (
    <section
      data-slot="terminal-drawer"
      aria-label="Terminal"
      data-fill={fill ? '' : undefined}
      className={cn(
        'relative flex flex-col bg-background',
        fill ? 'h-full min-h-0' : 'shrink-0 border-t border-border shadow-[0_-12px_24px_-20px_rgb(var(--shadow-color)/0.35)]',
      )}
      style={fill ? undefined : { height: `${height}px` }}
    >
      {fill ? null : <DrawerResizeHandle height={height} onHeightChange={onHeightChange} />}

      {unavailable || !scope.runId || !onOpenInBrowser ? null : <DetectedUrlsStrip runId={scope.runId} onOpen={onOpenInBrowser} />}

      <header className="flex h-10 shrink-0 items-center gap-1.5 pl-3 pr-2">
        <TerminalIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <Tabs value={activeId ?? ''} onValueChange={setActiveId} className="min-w-0 flex-1 gap-0">
        <TabsList
          aria-label="Terminal tabs"
          className="flex w-full min-w-0 justify-start gap-0.5 overflow-x-auto rounded-none bg-transparent p-0 group-data-[orientation=horizontal]/tabs:h-auto"
        >
          {sessions.map((session) => (
            <TerminalTab
              key={session.id}
              session={session}
              active={session.id === activeId}
              onSelect={() => setActiveId(session.id)}
              onClose={() => (session.busy !== false ? setConfirming(session) : closeTab(session))}
            />
          ))}
          {unavailable ? null : shells.length > 1 ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="New terminal tab"
                  title="New terminal tab — pick a shell"
                  className="rounded"
                >
                  <PlusIcon aria-hidden="true" className="size-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-56">
                <DropdownMenuLabel>New tab</DropdownMenuLabel>
                {shells.map((shell, index) => (
                  <DropdownMenuItem key={shell} data-shell={shell} onSelect={() => addTab(shell)}>
                    <span className="truncate font-mono text-xs">{shell}</span>
                    {index === 0 ? (
                      <span className="ml-auto shrink-0 text-xs text-soft-foreground">default</span>
                    ) : null}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="New terminal tab"
              title="New terminal tab"
              onClick={() => addTab()}
              className="rounded"
            >
              <PlusIcon aria-hidden="true" className="size-3.5" />
            </Button>
          )}
        </TabsList>
        </Tabs>

        {active ? (
          <span className="hidden max-w-[34%] shrink lg:block" title={`${hostLabel} · ${projectLabel} · ${active.cwd}`}>
            <span className="block truncate text-meta text-soft-foreground">
              <span className="text-muted-foreground">{hostLabel}</span>
              {' · '}
              {projectLabel}
              {' · '}
              {active.cwd}
            </span>
          </span>
        ) : null}
        {unavailable ? null : <CommandPicker scope={scope} onRun={runCommand} />}
        {active?.busy === true ? (
          <Button
            variant="ghost"
            size="sm"
            className="h-6 shrink-0 px-2 text-xs"
            title="Interrupt the command (Ctrl-C)"
            onClick={() => void scope.write(active.id, '\x03').catch(() => {})}
          >
            <SquareIcon aria-hidden="true" className="size-3" />
            Stop
          </Button>
        ) : null}
        {onMoveToColumn ? (
          <IconTooltip label="Move to column — beside the current view">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              data-action="terminal-to-column"
              aria-label="Move to column"
              onClick={onMoveToColumn}
              className="rounded text-soft-foreground hover:text-foreground"
            >
              <PanelRightIcon aria-hidden="true" className="size-3.5" />
            </Button>
          </IconTooltip>
        ) : null}
        {onClose ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Hide terminal"
            title="Hide terminal — processes keep running"
            onClick={onClose}
            className="rounded"
          >
            <XIcon aria-hidden="true" className="size-3.5" />
          </Button>
        ) : null}
      </header>

      {unavailable ? (
        <p data-slot="terminal-unavailable" className="px-3 py-4 text-xs text-soft-foreground">
          {unavailable}
        </p>
      ) : starting ? (
        <p className="flex items-center gap-2 px-3 py-4 text-xs text-soft-foreground">
          <Loader2Icon aria-hidden="true" className="size-3.5 animate-spin" />
          Starting the shell…
        </p>
      ) : (
        <div
          data-slot="terminal-surface"
          className="relative mx-2 mb-2 min-h-0 flex-1 overflow-hidden rounded-lg border border-border/70 bg-card-2"
        >
          {sessions.map((session) => (
            <TerminalPane
              key={session.id}
              runId={scope.key}
              session={session}
              active={session.id === activeId}
              io={scope.io(session.id)}
            />
          ))}
        </div>
      )}

      <AlertDialog open={confirming !== null} onOpenChange={(open) => !open && setConfirming(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            {}
            <AlertDialogTitle>
              {confirming?.busy === true ? 'Something is running in this tab' : 'Close this tab?'}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirming?.busy === true
                ? `“${confirming.label}” is still running. Closing the tab stops that process and everything it started.`
                : 'This host cannot tell whether something is still running in this shell. Closing the tab stops the shell and everything it started.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => confirming && closeTab(confirming)}>
              Close anyway
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}

function TerminalTab({
  session,
  active,
  onSelect,
  onClose,
}: {
  session: TerminalSession
  active: boolean
  onSelect: () => void
  onClose: () => void
}) {
  return (
    <div
      data-slot="terminal-tab"
      data-active={active ? '' : undefined}
      className={cn(
        'group flex h-7 shrink-0 items-center rounded-md border border-transparent pl-2.5 pr-1 text-xs font-medium transition-colors',
        active
          ? 'border-border/70 bg-card-2 text-foreground shadow-2xs'
          : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
      )}
    >
      {}
      <TabsTrigger
        value={session.id}
        onClick={onSelect}
        title={session.exitCode === null ? session.label : `${session.label} — exited (${session.exitCode})`}
        className="inline-block h-auto max-w-40 flex-none truncate rounded-none border-0 p-0 text-xs font-medium text-inherit hover:text-inherit focus-visible:underline focus-visible:ring-0 focus-visible:outline-0 data-[state=active]:bg-transparent data-[state=active]:font-medium data-[state=active]:text-inherit group-data-[variant=default]/tabs-list:data-[state=active]:shadow-none"
      >
        {session.label}
      </TabsTrigger>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={`Close ${session.label}`}
        onClick={onClose}
        className={cn(
          'ml-1 size-4 rounded text-inherit opacity-0 transition-opacity hover:bg-background hover:text-inherit focus-visible:opacity-100 group-hover:opacity-100',
          active && 'opacity-60',
        )}
      >
        <XIcon aria-hidden="true" className="size-3" />
      </Button>
    </div>
  )
}

/**
 * The drawer's top edge (spec §6: "Its top edge can be dragged to change drawer height").
 *
 * The same ARIA window-splitter pattern the sidebar's handle and the workspace's column dividers
 * use — a `separator` is the one role that is both focusable and carries a value range, so one
 * affordance serves a pointer and a keyboard. Horizontal here, so the keys that move it are Up
 * and Down, and dragging UP makes the drawer taller.
 */
function DrawerResizeHandle({
  height,
  onHeightChange,
}: {
  height: number
  onHeightChange: (height: number) => void
}) {
  const origin = useRef<{ y: number; height: number } | null>(null)

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    origin.current = { y: event.clientY, height }
    event.currentTarget.setPointerCapture(event.pointerId)
    event.preventDefault()
    event.currentTarget.focus()
  }

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const start = origin.current
    if (!start) return
    onHeightChange(clampDrawerHeight(start.height - (event.clientY - start.y)))
  }

  const endDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!origin.current) return
    origin.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? DRAWER_HEIGHT_STEP_LARGE : DRAWER_HEIGHT_STEP
    const next =
      event.key === 'ArrowUp'
        ? height + step
        : event.key === 'ArrowDown'
          ? height - step
          : event.key === 'Home'
            ? MAX_DRAWER_HEIGHT
            : event.key === 'End'
              ? MIN_DRAWER_HEIGHT
              : null
    if (next === null) return
    event.preventDefault()
    onHeightChange(clampDrawerHeight(next))
  }

  return (
    <div
      data-slot="drawer-resize-handle"
      role="separator"
      aria-orientation="horizontal"
      aria-label="Resize terminal"
      aria-valuenow={height}
      aria-valuemin={MIN_DRAWER_HEIGHT}
      aria-valuemax={MAX_DRAWER_HEIGHT}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onKeyDown={onKeyDown}
      title="Drag to resize — arrow keys adjust precisely"
      className="absolute inset-x-0 -top-[3px] z-20 h-[5px] cursor-row-resize touch-none bg-transparent transition-colors hover:bg-violet/40 focus-visible:bg-violet/60 focus-visible:outline-none"
    />
  )
}
