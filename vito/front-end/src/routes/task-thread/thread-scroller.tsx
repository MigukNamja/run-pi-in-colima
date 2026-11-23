import { ArrowDownIcon } from 'lucide-react'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import { Virtualizer, type VirtualizerHandle } from 'virtua'

import {
  NEAR_BOTTOM_SLACK_PX,
  isNearHistoryStart,
  isNearBottom,
  firstVisibleThreadAnchor,
  readThreadMeasurements,
  readThreadScroll,
  saveThreadMeasurements,
  saveThreadScroll,
  threadAnchorScrollTop,
  threadRowClass,
  type ThreadRowAnchor,
  type ThreadRowPosition,
} from './thread-scroll'

/**
 * The thread's scroll machinery: one hook that owns the shell scroller's behavior for the
 * route's lifetime, plus the threshold-switched rows renderer (flat + `content-visibility`
 * vs virtua — the rule and its measurements live in thread-scroll.ts) and the jump pill.
 *
 * ONE SCROLL OWNER (research §6 gotcha): the app shell's `[data-slot="main"]` region is the
 * only scroller — flat rows scroll it natively, virtua receives it via `scrollRef`, and this
 * hook is the only code steering it. Nothing here owns a nested scroll container.
 */

/**
 * Does this engine re-point `scrollTop` when content above the viewport changes size?
 *
 * Read at render rather than once at import: it is one `CSS.supports` call per rows render, and
 * a module-level constant would freeze whatever the first test in a file happened to stub.
 * Unknown counts as YES — every engine that cannot answer the question is also not the one this
 * guards against (WebKit answers it, with `false`), and the safe default is the behavior that
 * shipped.
 */
export function hasScrollAnchoring(): boolean {
  if (typeof CSS === 'undefined' || typeof CSS.supports !== 'function') return true
  return CSS.supports('overflow-anchor', 'auto')
}

/** One renderable thread row — a user bubble, a grouped block, whatever the view flattened. */
export interface ThreadRow {
  key: string
  node: ReactNode
}

export interface ThreadScrollControls {
  /** Callback ref for the rows container; finds the shell scroller from it. */
  attachContent: (el: HTMLElement | null) => void
  /** The shell scroller, for virtua's `scrollRef`. Filled by `attachContent`. */
  scrollElRef: RefObject<HTMLElement | null>
  /** virtua's imperative handle while the thread is virtualized (VirtualRows fills it) —
   *  programmatic scrolls must go through it, or they race virtua's own offset writes. */
  virtualizerRef: RefObject<VirtualizerHandle | null>
  /** True while the reader is away from the live tail — the pill's visibility. */
  pillVisible: boolean
  /** The pill's action: smooth-scroll to the tail and stick again. */
  jumpToLatest: () => void
  /** Load one older page while preserving the current pixel anchor. */
  loadOlder: () => void
  /** Re-pin if stuck — the keyboard-settled hook (content height didn't change, but the
   *  visual viewport did, so the RO won't fire). */
  restickIfStuck: () => void
  /** Unpin and scroll a row to `inset` px below the scroller's top ("your messages" jumps). */
  revealRow: (key: string, inset: number) => boolean
}

/**
 * Stick-to-bottom, the jump pill, and the per-view scroll cache (spec §"Task thread").
 *
 *  - While content grows, stay pinned to the bottom ONLY while the reader is within
 *    {@link NEAR_BOTTOM_SLACK_PX} of it; the moment they scroll up, growth stops moving them
 *    and the pill appears.
 *  - First visit lands at the tail (chat convention); a revisit restores the cached position —
 *    including through the SSE replay, which re-grows the content after mount: the desired
 *    offset is re-applied on every growth until it is reachable or the user scrolls.
 */
export function useThreadScroll(
  viewKey: string,
  options: {
    surface?: 'document' | 'panel'
    /** Explicit status/result links override an old reading position on arrival. */
    startAtLatest?: boolean
    onLoadOlder?: () => Promise<void>
    onJumpToLatest?: () => Promise<void>
    rowKeys?: readonly string[]
  } = {},
): ThreadScrollControls {
  const { startAtLatest = false, surface = 'document', onLoadOlder, onJumpToLatest, rowKeys = [] } = options
  const scrollElRef = useRef<HTMLElement | null>(null)
  const [contentEl, setContentEl] = useState<HTMLElement | null>(null)
  const [pillVisible, setPillVisible] = useState(false)

  const stuckRef = useRef(true)
  /** A cached offset not yet reachable (content still replaying). Cleared by user intent. */
  const pendingRestoreRef = useRef<number | null>(null)
  /** Arrival (cache restore / land at tail) happens once per view, not once per container. */
  const arrivedForRef = useRef<string | null>(null)
  /** virtua's handle while virtualized (VirtualRows fills it), null in flat mode. */
  const virtualizerRef = useRef<VirtualizerHandle | null>(null)

  const setOffset = useCallback((top: number) => {
    const scroller = scrollElRef.current
    if (!scroller) return
    const handle = virtualizerRef.current
    if (handle) handle.scrollTo(top)
    else scroller.scrollTop = top
  }, [])

  const toBottom = useCallback(() => {
    const scroller = scrollElRef.current
    if (scroller) setOffset(scroller.scrollHeight - scroller.clientHeight)
  }, [setOffset])

  const applyArrival = useCallback(() => {
    const scroller = scrollElRef.current
    if (!scroller) return
    if (arrivedForRef.current !== viewKey) {
      arrivedForRef.current = viewKey
      const memory = startAtLatest ? undefined : readThreadScroll(viewKey)
      if (memory && !memory.atBottom) {
        stuckRef.current = false
        pendingRestoreRef.current = memory.top
      } else {
        stuckRef.current = true
        pendingRestoreRef.current = null
      }
    }
    if (pendingRestoreRef.current !== null) setOffset(pendingRestoreRef.current)
    else if (stuckRef.current) toBottom()
  }, [viewKey, startAtLatest, setOffset, toBottom])

  const attachContent = useCallback((el: HTMLElement | null) => {
    setContentEl(el)
    if (el) {
      scrollElRef.current = el.closest<HTMLElement>(
        surface === 'panel' ? '[data-slot="transcript-viewport"]' : '[data-slot="main"]',
      )
      applyArrival()
    }
  }, [surface, applyArrival])

  const restickIfStuck = useCallback(() => {
    if (stuckRef.current) toBottom()
  }, [toBottom])

  const loadingOlderRef = useRef(false)
  const wheelGestureActiveRef = useRef(false)
  const wheelGestureTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const touchHistoryConsumedRef = useRef(false)
  /** A finger is on the scroller right now — no programmatic scroll may run under it. */
  const touchActiveRef = useRef(false)
  const pointerHistoryConsumedRef = useRef(false)
  /** Where the reader's eyes are, for the anchoring polyfill below. Undefined = nothing to hold. */
  const readingAnchorRef = useRef<ThreadRowAnchor | undefined>(undefined)
  const anchorFrameRef = useRef(0)
  const rowKeysRef = useRef(rowKeys)
  rowKeysRef.current = rowKeys

  const measuredRows = useCallback((scroller: HTMLElement): ThreadRowPosition[] =>
    [...scroller.querySelectorAll<HTMLElement>('[data-slot="thread-row"][data-row-key]')].map((row) => {
      const rect = row.getBoundingClientRect()
      return { key: row.dataset.rowKey!, top: rect.top, bottom: rect.bottom }
    }), [])

  const loadOlder = useCallback(() => {
    const scroller = scrollElRef.current
    if (!scroller || !onLoadOlder || loadingOlderRef.current) return
    loadingOlderRef.current = true
    const beforeHeight = scroller.scrollHeight
    const beforeTop = scroller.scrollTop
    const beforeViewportTop = scroller.getBoundingClientRect().top
    const anchor = firstVisibleThreadAnchor(beforeViewportTop, measuredRows(scroller))
    void onLoadOlder().finally(() => {
      requestAnimationFrame(() => {
        const current = scrollElRef.current
        if (current && !stuckRef.current) {
          const fallbackTop = beforeTop + Math.max(0, current.scrollHeight - beforeHeight)
          const viewportTop = current.getBoundingClientRect().top
          const anchorIndex = anchor === undefined ? -1 : rowKeysRef.current.indexOf(anchor.key)
          const handle = virtualizerRef.current
          if (handle && anchorIndex >= 0) {
            handle.scrollToIndex(anchorIndex, { align: 'start', offset: -anchor!.offset })
          } else {
            setOffset(threadAnchorScrollTop(
              current.scrollTop,
              viewportTop,
              anchor,
              measuredRows(current),
              fallbackTop,
            ))
          }
        }
        loadingOlderRef.current = false
      })
    })
  }, [measuredRows, onLoadOlder, setOffset])

  useEffect(() => () => clearTimeout(wheelGestureTimerRef.current), [])

  const jumpToLatest = useCallback(() => {
    const scroller = scrollElRef.current
    if (!scroller) return
    pendingRestoreRef.current = null
    stuckRef.current = true
    void (onJumpToLatest?.() ?? Promise.resolve()).finally(() => {
      requestAnimationFrame(() => {
        const current = scrollElRef.current
        current?.scrollTo({ top: current.scrollHeight - current.clientHeight, behavior: 'smooth' })
      })
    })
  }, [onJumpToLatest])

  const revealRow = useCallback((key: string, inset: number) => {
    const scroller = scrollElRef.current
    if (!scroller) return false
    pendingRestoreRef.current = null
    stuckRef.current = false
    const handle = virtualizerRef.current
    const index = rowKeysRef.current.indexOf(key)
    if (handle && index >= 0) {
      handle.scrollToIndex(index, { align: 'start', offset: -inset })
      return true
    }
    const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(key) : key.replace(/["\\]/g, '\\$&')
    const row = scroller.querySelector<HTMLElement>(`[data-slot="thread-row"][data-row-key="${escaped}"]`)
    if (!row) return false
    setOffset(scroller.scrollTop + row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - inset)
    return true
  }, [setOffset])

  useLayoutEffect(() => {
    const scroller = scrollElRef.current
    const content = contentEl
    if (!scroller || !content) return
    applyArrival()
  }, [contentEl, applyArrival])

  useEffect(() => {
    const scroller = scrollElRef.current
    const content = contentEl
    if (!scroller || !content) return

    const polyfillAnchoring = !hasScrollAnchoring()
    const rowAtViewportTop = (current: HTMLElement, viewport: DOMRect): ThreadRowPosition | undefined => {
      if (typeof document.elementsFromPoint === 'function') {
        const hit = document.elementsFromPoint(viewport.left + viewport.width / 2, viewport.top + 1)
          .map((element) => element.closest<HTMLElement>('[data-slot="thread-row"][data-row-key]'))
          .find((row) => row !== null && current.contains(row))
        if (hit) {
          const rect = hit.getBoundingClientRect()
          return { key: hit.dataset.rowKey!, top: rect.top, bottom: rect.bottom }
        }
        return undefined
      }
      return measuredRows(current).find(({ bottom }) => bottom > viewport.top)
    }
    const anchoredRow = (current: HTMLElement, key: string): ThreadRowPosition | undefined => {
      const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(key)
        : key.replace(/["\\]/g, '\\$&')
      const row = current.querySelector<HTMLElement>(`[data-slot="thread-row"][data-row-key="${escaped}"]`)
      if (!row) return undefined
      const rect = row.getBoundingClientRect()
      return { key, top: rect.top, bottom: rect.bottom }
    }
    const trackReadingAnchor = () => {
      if (!polyfillAnchoring || stuckRef.current || pendingRestoreRef.current !== null) return
      if (anchorFrameRef.current !== 0) return
      anchorFrameRef.current = requestAnimationFrame(() => {
        anchorFrameRef.current = 0
        const current = scrollElRef.current
        if (!current || stuckRef.current) return
        const viewport = current.getBoundingClientRect()
        const row = rowAtViewportTop(current, viewport)
        readingAnchorRef.current = row === undefined
          ? undefined
          : { key: row.key, offset: row.top - viewport.top }
      })
    }
    const holdReadingAnchor = () => {
      const anchor = readingAnchorRef.current
      if (!polyfillAnchoring || anchor === undefined || virtualizerRef.current) return
      const viewportTop = scroller.getBoundingClientRect().top
      const row = anchoredRow(scroller, anchor.key)
      const corrected = row === undefined
        ? scroller.scrollTop
        : scroller.scrollTop + (row.top - viewportTop - anchor.offset)
      if (Math.abs(corrected - scroller.scrollTop) >= 1) setOffset(corrected)
    }

    const RESTICK_INTENT_MS = 2000
    let downIntentAt = 0
    let lastTouchY: number | null = null
    let pointerScrolling = false
    let previousScrollTop = scroller.scrollTop
    const unstick = () => {
      pendingRestoreRef.current = null
      stuckRef.current = false
      downIntentAt = 0
    }
    const markDown = () => {
      downIntentAt = Date.now()
    }
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY < 0) {
        unstick()
        const freshGesture = !wheelGestureActiveRef.current
        wheelGestureActiveRef.current = true
        clearTimeout(wheelGestureTimerRef.current)
        wheelGestureTimerRef.current = setTimeout(() => {
          wheelGestureActiveRef.current = false
        }, 180)
        if (freshGesture && isNearHistoryStart(scroller)) loadOlder()
      }
      else markDown()
    }
    let pointerInScroller = false
    const onWindowPointerDown = (event: PointerEvent) => {
      pointerInScroller = event.target instanceof Node && scroller.contains(event.target)
    }
    const onKey = (event: KeyboardEvent) => {
      const target = event.target
      const onBody = target === document.body || target === document.documentElement
      if (!(target instanceof Node && scroller.contains(target)) && !(onBody && pointerInScroller)) return
      if (['ArrowUp', 'PageUp', 'Home'].includes(event.key)) {
        unstick()
        if (!event.repeat && isNearHistoryStart(scroller)) loadOlder()
      }
      else if (['ArrowDown', 'PageDown', 'End'].includes(event.key)) markDown()
    }
    const onPointerDown = () => {
      pointerScrolling = true
      pointerHistoryConsumedRef.current = false
      previousScrollTop = scroller.scrollTop
      if (!isNearBottom(scroller, NEAR_BOTTOM_SLACK_PX)) {
        unstick()
        markDown()
      }
    }
    const onPointerUp = () => {
      pointerScrolling = false
    }
    const onTouchStart = (event: TouchEvent) => {
      touchHistoryConsumedRef.current = false
      touchActiveRef.current = true
      lastTouchY = event.touches[0]?.clientY ?? null
    }
    const onTouchEnd = () => {
      if (!touchActiveRef.current) return
      touchActiveRef.current = false
      if (stuckRef.current && pendingRestoreRef.current === null) toBottom()
    }
    const onTouchMove = (event: TouchEvent) => {
      const y = event.touches[0]?.clientY
      if (y === undefined) return
      if (lastTouchY !== null && y > lastTouchY + 1) {
        unstick()
        if (!touchHistoryConsumedRef.current && isNearHistoryStart(scroller)) {
          touchHistoryConsumedRef.current = true
          loadOlder()
        }
      }
      else if (lastTouchY !== null && y < lastTouchY - 1) markDown()
      lastTouchY = y
    }
    const onScroll = () => {
      if (
        pointerScrolling &&
        !pointerHistoryConsumedRef.current &&
        scroller.scrollTop < previousScrollTop &&
        isNearHistoryStart(scroller)
      ) {
        pointerHistoryConsumedRef.current = true
        loadOlder()
      }
      previousScrollTop = scroller.scrollTop
      const near = isNearBottom(scroller, NEAR_BOTTOM_SLACK_PX)
      if (near && pendingRestoreRef.current === null) {
        if (stuckRef.current || Date.now() - downIntentAt < RESTICK_INTENT_MS) stuckRef.current = true
      }
      setPillVisible(!near)
      if (pendingRestoreRef.current === null) {
        saveThreadScroll(viewKey, { top: scroller.scrollTop, atBottom: near })
      }
      trackReadingAnchor()
    }
    scroller.addEventListener('scroll', onScroll, { passive: true })
    scroller.addEventListener('wheel', onWheel, { passive: true })
    scroller.addEventListener('touchstart', onTouchStart, { passive: true })
    scroller.addEventListener('touchmove', onTouchMove, { passive: true })
    window.addEventListener('touchend', onTouchEnd, { passive: true })
    window.addEventListener('touchcancel', onTouchEnd, { passive: true })
    scroller.addEventListener('pointerdown', onPointerDown, { passive: true })
    window.addEventListener('pointerup', onPointerUp, { passive: true })
    window.addEventListener('pointerdown', onWindowPointerDown, { capture: true, passive: true })
    window.addEventListener('keydown', onKey)

    let observer: ResizeObserver | undefined
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        const pending = pendingRestoreRef.current
        if (pending !== null) {
          const maxTop = scroller.scrollHeight - scroller.clientHeight
          setOffset(Math.min(pending, maxTop))
          if (maxTop >= pending) {
            pendingRestoreRef.current = null
            trackReadingAnchor()
          }
        } else if (stuckRef.current) {
          if (!touchActiveRef.current) toBottom()
        } else {
          holdReadingAnchor()
        }
      })
      observer.observe(content)
    }

    trackReadingAnchor()

    return () => {
      cancelAnimationFrame(anchorFrameRef.current)
      anchorFrameRef.current = 0
      readingAnchorRef.current = undefined
      scroller.removeEventListener('scroll', onScroll)
      scroller.removeEventListener('wheel', onWheel)
      scroller.removeEventListener('touchstart', onTouchStart)
      scroller.removeEventListener('touchmove', onTouchMove)
      window.removeEventListener('touchend', onTouchEnd)
      window.removeEventListener('touchcancel', onTouchEnd)
      scroller.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointerdown', onWindowPointerDown, { capture: true })
      window.removeEventListener('keydown', onKey)
      observer?.disconnect()
    }
  }, [viewKey, contentEl, loadOlder, setOffset, toBottom])

  return { attachContent, scrollElRef, virtualizerRef, pillVisible, jumpToLatest, loadOlder, restickIfStuck, revealRow }
}

/**
 * The flattened rows, rendered by the mode thread-scroll.ts picked. Both modes produce the
 * same `[data-slot="thread-row"]` wrappers (each a flex column, so bubbles keep `self-end`);
 * the spacing that used to be the column's `gap` is each row's bottom padding, so the two
 * modes measure identically.
 */
export function ThreadRows({
  runId,
  rows,
  mode,
  controls,
}: {
  runId: string
  rows: ThreadRow[]
  mode: 'flat' | 'virtual'
  controls: ThreadScrollControls
}) {
  if (mode === 'virtual') return <VirtualRows runId={runId} rows={rows} controls={controls} />
  const rowClass = threadRowClass(hasScrollAnchoring())
  return (
    <div ref={controls.attachContent} data-slot="thread-rows" data-virtualized="false">
      {rows.map((row) => (
        <div key={row.key} data-slot="thread-row" data-row-key={row.key} className={rowClass}>
          {row.node}
        </div>
      ))}
    </div>
  )
}

function VirtualRows({
  runId,
  rows,
  controls,
}: {
  runId: string
  rows: ThreadRow[]
  controls: ThreadScrollControls
}) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [measurements] = useState(() => readThreadMeasurements(runId, rows.length))
  const rowCountRef = useRef(rows.length)
  rowCountRef.current = rows.length
  const lastHandleRef = useRef<VirtualizerHandle | null>(null)
  const attachHandle = useCallback(
    (handle: VirtualizerHandle | null) => {
      controls.virtualizerRef.current = handle
      if (handle) {
        lastHandleRef.current = handle
      } else if (lastHandleRef.current) {
        saveThreadMeasurements(runId, { rows: rowCountRef.current, cache: lastHandleRef.current.cache })
        lastHandleRef.current = null
      }
    },
    [runId, controls.virtualizerRef],
  )

  const [startMargin, setStartMargin] = useState(0)
  useLayoutEffect(() => {
    const measure = () => {
      const container = containerRef.current
      const scroller = controls.scrollElRef.current
      if (!container || !scroller) return
      setStartMargin(
        Math.max(
          0,
          Math.round(
            container.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop,
          ),
        ),
      )
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [controls.scrollElRef])

  return (
    <div
      ref={(el) => {
        containerRef.current = el
        controls.attachContent(el)
      }}
      data-slot="thread-rows"
      data-virtualized="true"
    >
      {}
      <Virtualizer
        ref={attachHandle}
        scrollRef={controls.scrollElRef}
        startMargin={startMargin}
        {...(measurements !== undefined ? { cache: measurements } : {})}
      >
        {rows.map((row) => (
          <div key={row.key} data-slot="thread-row" data-row-key={row.key} className="flex w-full flex-col pb-2.5">
            {row.node}
          </div>
        ))}
      </Virtualizer>
    </div>
  )
}

/** The floating "Jump to latest" pill, absolutely positioned above the dock by its caller. */
export function JumpToLatestPill({ onJump }: { onJump: () => void }) {
  return (
    <button
      type="button"
      data-slot="jump-to-latest"
      onClick={onJump}
      className="pointer-events-auto inline-flex min-h-8 items-center gap-1.5 rounded-full border border-border bg-background px-3.5 text-xs font-medium text-muted-foreground shadow-modal hover:text-foreground"
    >
      <ArrowDownIcon aria-hidden className="size-3.5" />
      Jump to latest
    </button>
  )
}
