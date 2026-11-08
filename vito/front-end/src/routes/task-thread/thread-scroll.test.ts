import { afterEach, describe, expect, it } from 'vitest'
import type { CacheSnapshot } from 'virtua'

import {
  HISTORY_BOUNDARY_SLACK_PX,
  NEAR_BOTTOM_SLACK_PX,
  VIRTUALIZE_THRESHOLD,
  clearThreadScrollCaches,
  firstVisibleThreadAnchor,
  isNearBottom,
  isNearHistoryStart,
  readThreadMeasurements,
  readThreadScroll,
  saveThreadMeasurements,
  saveThreadScroll,
  threadAnchorScrollTop,
  threadRenderMode,
  threadRowClass,
} from './thread-scroll'

afterEach(() => clearThreadScrollCaches())

describe('isNearBottom — the shared stick rule', () => {
  const box = (scrollTop: number) => ({ scrollTop, scrollHeight: 1000, clientHeight: 400 })

  it.each([
    [600, undefined, true],
    [580, undefined, true],
    [576, undefined, false],
    [500, undefined, false],
    [521, NEAR_BOTTOM_SLACK_PX, true],
    [520, NEAR_BOTTOM_SLACK_PX, false],
    [0, NEAR_BOTTOM_SLACK_PX, false],
  ])('scrollTop %d, slack %s → %s', (scrollTop, slack, expected) => {
    expect(isNearBottom(box(scrollTop), slack)).toBe(expected)
  })
})

describe('threadRowClass — content-visibility only where scroll anchoring can pay for it', () => {
  it('hints the browser to skip off-screen rows when the engine anchors scrolling', () => {
    const className = threadRowClass(true)
    expect(className).toContain('[content-visibility:auto]')
    expect(className).toContain('[contain-intrinsic-block-size:auto_3rem]')
  })

  it('drops BOTH the skip and its size estimate on an engine without anchoring (WebKit/iOS)', () => {
    const className = threadRowClass(false)
    expect(className).not.toContain('content-visibility')
    expect(className).not.toContain('contain-intrinsic')
  })

  it('keeps the layout identical either way — only the render hints differ', () => {
    for (const className of [threadRowClass(true), threadRowClass(false)]) {
      expect(className).toContain('flex')
      expect(className).toContain('w-full')
      expect(className).toContain('flex-col')
      expect(className).toContain('pb-2.5')
    }
  })
})

describe('isNearHistoryStart — intent is consumed only near the retained boundary', () => {
  it('uses the larger of one viewport and the fixed history slack', () => {
    expect(isNearHistoryStart({ scrollTop: HISTORY_BOUNDARY_SLACK_PX - 1, clientHeight: 400 })).toBe(true)
    expect(isNearHistoryStart({ scrollTop: HISTORY_BOUNDARY_SLACK_PX, clientHeight: 400 })).toBe(false)
    expect(isNearHistoryStart({ scrollTop: 899, clientHeight: 900 })).toBe(true)
    expect(isNearHistoryStart({ scrollTop: 900, clientHeight: 900 })).toBe(false)
  })
})

describe('stable history anchors', () => {
  const before = [
    { key: 'row-a', top: 80, bottom: 120 },
    { key: 'row-b', top: 120, bottom: 180 },
  ]

  it('captures the first partially visible row and its pixel offset', () => {
    expect(firstVisibleThreadAnchor(100, before)).toEqual({ key: 'row-a', offset: -20 })
  })

  it('restores row identity when tail eviction cancels the total-height delta', () => {
    const anchor = firstVisibleThreadAnchor(100, before)
    const after = [
      { key: 'new-row', top: 60, bottom: 120 },
      { key: 'row-a', top: 200, bottom: 240 },
    ]
    expect(threadAnchorScrollTop(500, 100, anchor, after, 500)).toBe(620)
  })

  it('falls back to height-delta restoration when the anchor row was evicted', () => {
    expect(threadAnchorScrollTop(500, 100, { key: 'gone', offset: 0 }, before, 740)).toBe(740)
  })
})

describe('threadRenderMode — the ~300-row virtualization threshold', () => {
  it.each([
    ['', 0, 'flat'],
    ['', VIRTUALIZE_THRESHOLD, 'flat'],
    ['', VIRTUALIZE_THRESHOLD + 1, 'virtual'],
    ['', 5000, 'virtual'],
    ['?thread=flat', 5000, 'flat'],
    ['?thread=virtual', 3, 'virtual'],
    ['?thread=bogus', 5000, 'virtual'],
  ] as const)('search %j with %d rows → %s', (search, rows, expected) => {
    expect(threadRenderMode(search, rows)).toBe(expected)
  })
})

describe('the per-run scroll cache', () => {
  it('remembers the last position per run id, latest write wins', () => {
    saveThreadScroll('r1', { top: 100, atBottom: false })
    saveThreadScroll('r1', { top: 250, atBottom: false })
    saveThreadScroll('r2', { top: 0, atBottom: true })
    expect(readThreadScroll('r1')).toEqual({ top: 250, atBottom: false })
    expect(readThreadScroll('r2')).toEqual({ top: 0, atBottom: true })
  })

  it('knows nothing about a run never scrolled', () => {
    expect(readThreadScroll('never-seen')).toBeUndefined()
  })
})

describe('the per-run measurement cache', () => {
  const snapshot = { fake: true } as unknown as CacheSnapshot

  it('returns the snapshot only at the row count it was taken at (the virtua caveat)', () => {
    saveThreadMeasurements('r1', { rows: 400, cache: snapshot })
    expect(readThreadMeasurements('r1', 400)).toBe(snapshot)
    expect(readThreadMeasurements('r1', 120)).toBeUndefined()
    expect(readThreadMeasurements('r2', 400)).toBeUndefined()
  })
})
