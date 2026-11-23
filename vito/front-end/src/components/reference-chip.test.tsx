import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import type { ReferenceStatus } from '@open-mercato/cezar-api-client'

import { ReferenceChip, useCloseReferenceCard } from './reference-chip'
import { REFERENCE_CONFLICT, REFERENCE_STATUS } from '@/lib/reference-status'

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
})

afterEach(cleanup)

const PR = { kind: 'PR' as const, number: 402, url: 'https://github.com/o/r/pull/402' }

/** The one panel every chip opens — a popover, hover-driven, since it had to hold a button
 *  without costing the chip its own tap and keyboard behaviour. */
const panelText = () => document.querySelector('[data-slot="reference-status-card"]')?.textContent ?? ''

function chipOf(ui: React.ReactElement) {
  const { container } = render(ui)
  const chip = container.querySelector('[data-slot="pr-chip"], [data-slot="issue-chip"]')
  if (!chip) throw new Error('ReferenceChip did not render')
  return chip
}

describe('ReferenceChip without a status', () => {
  it('is the neutral chip, with the URL as its native tooltip', () => {
    const chip = chipOf(<ReferenceChip reference={PR} taskTitle="Add checkout" />)

    expect(chip.getAttribute('data-status')).toBeNull()
    expect(chip.className).toContain('text-muted-foreground')
    expect(chip.getAttribute('title')).toBe('https://github.com/o/r/pull/402')
    expect(chip.textContent).toBe('#402')
  })

  it('carries no status glyph', () => {
    const chip = chipOf(<ReferenceChip reference={PR} taskTitle="Add checkout" />)
    expect(chip.querySelector('[data-slot="status-dot"]')).toBeNull()
  })
})

describe('ReferenceChip with a status', () => {
  it('paints the tone, the icon and the state — three channels, not one', () => {
    const chip = chipOf(<ReferenceChip reference={PR} taskTitle="Add checkout" status="checks-failing" />)

    expect(chip.getAttribute('data-status')).toBe('checks-failing')
    expect(chip.className).toContain('text-danger-strong')
    expect(chip.querySelector('svg')).not.toBeNull()
    expect(chip.getAttribute('aria-label')).toContain('Checks failing')
  })

  it.each([
    ['review-required', 'text-info', 'lucide-git-pull-request'],
    ['ready', 'text-success-strong', 'lucide-circle-check'],
    ['merged', 'text-merged', 'lucide-git-merge'],
    ['closed', 'text-closed', 'lucide-git-pull-request-closed'],
    ['draft', 'text-muted-foreground', 'lucide-git-pull-request-draft'],
    ['checks-failing', 'text-danger-strong', 'lucide-circle-x'],
    ['changes-requested', 'text-danger-strong', 'lucide-message-square-warning'],
    ['open', 'text-info', 'lucide-circle-dot'],
    ['completed', 'text-merged', 'lucide-circle-check'],
    ['not-planned', 'text-closed', 'lucide-circle-slash'],
  ] as const)('paints %s with %s and the %s glyph', (status, tone, icon) => {
    const chip = chipOf(<ReferenceChip reference={PR} taskTitle="t" status={status} />)
    expect(chip.className).toContain(tone)
    expect(chip.querySelector('svg')?.getAttribute('class')).toContain(icon)
  })

  it.each([
    ['merged', 'ready'],
    ['ready', 'review-required'],
    ['closed', 'changes-requested'],
    ['closed', 'draft'],
    ['completed', 'open'],
  ] as const)('never paints %s in the colour of %s', (a, b) => {
    const toneOf = (status: ReferenceStatus) =>
      chipOf(<ReferenceChip reference={PR} taskTitle="t" status={status} />).className
    const first = toneOf(a)
    cleanup()
    const second = toneOf(b)
    expect(first).not.toBe(second)
    expect(first).not.toContain('text-violet')
    expect(second).not.toContain('text-violet')
  })

  it('turns the WHOLE chip amber while checks run, and keeps the pulsing dot', () => {
    const chip = chipOf(<ReferenceChip reference={PR} taskTitle="t" status="checks-pending" />)
    const dot = chip.querySelector('[data-slot="status-dot"]')

    expect(chip.className).toContain('text-pending-strong')
    expect(dot?.getAttribute('data-tone')).toBe('pending')
    expect(dot?.className).toContain('animate-pulse')
  })

  it('writes that amber with the INK token, not the dot fill', () => {
    const chip = chipOf(<ReferenceChip reference={PR} taskTitle="t" status="checks-pending" />)
    expect(chip.className).not.toMatch(/\btext-pending\b(?!-strong)/)
  })

  it('drops the native title so the two tooltips cannot fight', () => {
    const chip = chipOf(<ReferenceChip reference={PR} taskTitle="t" status="merged" />)
    expect(chip.getAttribute('title')).toBeNull()
    expect(chip.getAttribute('href')).toBe('https://github.com/o/r/pull/402')
  })

  it('explains the status in words before the chip is ever clicked', async () => {
    render(<ReferenceChip reference={PR} taskTitle="t" status="changes-requested" />)
    fireEvent.focus(screen.getByRole('link'))

    await waitFor(() => {
      expect(panelText()).toContain(REFERENCE_STATUS['changes-requested'].hint)
    })
  })

  it('renders a status from a LATER version as the neutral chip rather than throwing', () => {
    const chip = chipOf(
      <ReferenceChip reference={PR} taskTitle="Add checkout" status={'queued-for-merge' as ReferenceStatus} />,
    )

    expect(chip.className).toContain('text-muted-foreground')
    expect(chip.querySelector('svg[data-slot="status-dot"]')).toBeNull()
    expect(chip.getAttribute('title')).toBe('https://github.com/o/r/pull/402')
    expect(chip.getAttribute('aria-label')).toBe('Open the pull request for Add checkout')
  })

  it('keeps a non-http reference inert while still saying where it stands', () => {
    const chip = chipOf(
      <ReferenceChip
        reference={{ kind: 'Issue', number: 12, url: 'javascript:void(0)' }}
        taskTitle="t"
        status="completed"
      />,
    )
    expect(chip.tagName).toBe('SPAN')
    expect(chip.getAttribute('data-status')).toBe('completed')
  })
})

describe('the status card', () => {
  it('writes the status in the chip’s own ink and glyph — merged reads purple there too', async () => {
    chipOf(<ReferenceChip reference={PR} taskTitle="t" status="merged" />)
    fireEvent.focus(screen.getByRole('link'))
    const headline = await waitFor(() => {
      const node = document.querySelector('[data-slot="reference-status-headline"]')
      expect(node).not.toBeNull()
      return node!
    })
    expect(headline.textContent).toBe('Merged')
    expect(headline.className).toContain('text-merged')
    expect(headline.querySelector('svg')?.getAttribute('class')).toContain('lucide-git-merge')
    expect(panelText()).toContain(REFERENCE_STATUS.merged.hint)
  })
})

describe('ReferenceChip on a pull request that will not merge', () => {
  it('takes the chip over — its own colour, not a second chip and not a shade of red', () => {
    const chip = chipOf(<ReferenceChip reference={PR} taskTitle="t" status="ready" conflicting />)

    expect(chip.className).toContain('text-conflict')
    expect(chip.className).not.toContain('text-success')
    expect(chip.className).not.toContain('text-danger')
    expect(chip.getAttribute('data-conflicting')).toBe('true')
    expect(chip.getAttribute('aria-label')).toContain(REFERENCE_CONFLICT.label)
  })

  it('keeps the status it painted over, in the attribute and in the tooltip', async () => {
    const chip = chipOf(<ReferenceChip reference={PR} taskTitle="t" status="ready" conflicting />)
    expect(chip.getAttribute('data-status')).toBe('ready')

    fireEvent.focus(screen.getByRole('link'))
    await waitFor(() => {
      expect(panelText()).toContain(REFERENCE_CONFLICT.hint)
      expect(panelText()).toContain(REFERENCE_STATUS.ready.hint)
    })
  })

  it('swaps the glyph too, including the pulsing dot of a PR whose checks are still running', () => {
    const chip = chipOf(<ReferenceChip reference={PR} taskTitle="t" status="checks-pending" conflicting />)

    expect(chip.querySelector('[data-slot="status-dot"]')).toBeNull()
    expect(chip.querySelector('svg')).not.toBeNull()
  })

  it('says nothing at all until the forge says CONFLICTING', () => {
    for (const conflicting of [undefined, false]) {
      const chip = chipOf(<ReferenceChip reference={PR} taskTitle="t" status="ready" conflicting={conflicting} />)
      expect(chip.className).toContain('text-success-strong')
      expect(chip.getAttribute('data-conflicting')).toBeNull()
      cleanup()
    }
  })

  it('never speaks for an issue, which has no base branch to conflict with', () => {
    const chip = chipOf(
      <ReferenceChip reference={{ kind: 'Issue', number: 12 }} taskTitle="t" status="open" conflicting />,
    )
    expect(chip.className).not.toContain('text-conflict')
    expect(chip.getAttribute('data-conflicting')).toBeNull()
  })
})

describe('the conflict chip’s offered action', () => {
  /** A stand-in for whatever a surface hands the panel — the chip is not supposed to know. */
  function Probe({ onMount }: { onMount?: () => void }) {
    const close = useCloseReferenceCard()
    onMount?.()
    return (
      <button type="button" onClick={close}>
        Resolve conflicts
      </button>
    )
  }

  const openPanel = async () => {
    fireEvent.focus(screen.getByRole('link'))
    return waitFor(() => screen.getByRole('button', { name: 'Resolve conflicts' }))
  }

  it('leaves the chip’s own link alone — no cancelled taps on a touch device', async () => {
    render(<ReferenceChip reference={PR} taskTitle="t" status="ready" conflicting conflictAction={<Probe />} />)
    const link = screen.getByRole('link')
    const touch = new Event('touchstart', { bubbles: true, cancelable: true })
    link.dispatchEvent(touch)

    expect(touch.defaultPrevented).toBe(false)
    expect(link.getAttribute('href')).toBe('https://github.com/o/r/pull/402')
  })

  it('keeps the button reachable by keyboard, in the panel and in the tab order', async () => {
    render(<ReferenceChip reference={PR} taskTitle="t" status="ready" conflicting conflictAction={<Probe />} />)
    const link = screen.getByRole('link')
    fireEvent.focus(link)
    const button = await waitFor(() => screen.getByRole('button', { name: 'Resolve conflicts' }))

    expect(button.getAttribute('tabindex')).not.toBe('-1')
    fireEvent.keyDown(link, { key: 'Tab' })
    await waitFor(() => expect(document.activeElement).toBe(button))
  })

  it('does not touch the tab order of a chip with nothing to press', async () => {
    render(<ReferenceChip reference={PR} taskTitle="t" status="ready" />)
    const link = screen.getByRole('link')
    fireEvent.focus(link)
    await waitFor(() => expect(panelText()).toContain(REFERENCE_STATUS.ready.hint))

    const tab = fireEvent.keyDown(link, { key: 'Tab' })
    expect(tab).toBe(true)
  })

  it('offers it in a panel the pointer can actually reach', async () => {
    render(<ReferenceChip reference={PR} taskTitle="t" status="ready" conflicting conflictAction={<Probe />} />)
    await openPanel()

    const card = document.querySelector('[data-slot="reference-status-card"]')
    expect(card?.textContent).toContain(REFERENCE_CONFLICT.hint)
    expect(card?.textContent).toContain(REFERENCE_STATUS.ready.hint)
    expect(document.querySelector('[data-slot="reference-status-tooltip"]')).toBeNull()
  })

  it('lets the action shut the panel once its work is done', async () => {
    render(<ReferenceChip reference={PR} taskTitle="t" status="ready" conflicting conflictAction={<Probe />} />)
    fireEvent.click(await openPanel())

    await waitFor(() => expect(screen.queryByRole('button', { name: 'Resolve conflicts' })).toBeNull())
  })

  it('mounts it only when the panel opens — never just because a row was painted', async () => {
    const onMount = vi.fn()
    render(
      <ReferenceChip reference={PR} taskTitle="t" status="ready" conflicting conflictAction={<Probe onMount={onMount} />} />,
    )
    expect(onMount).not.toHaveBeenCalled()

    await openPanel()
    expect(onMount).toHaveBeenCalled()
  })

  it('leaves a chip that is NOT conflicting with the panel and nothing in it', async () => {
    const onMount = vi.fn()
    render(<ReferenceChip reference={PR} taskTitle="t" status="ready" conflictAction={<Probe onMount={onMount} />} />)
    fireEvent.focus(screen.getByRole('link'))

    await waitFor(() => expect(panelText()).toContain(REFERENCE_STATUS.ready.hint))
    expect(screen.queryByRole('button', { name: 'Resolve conflicts' })).toBeNull()
    expect(onMount).not.toHaveBeenCalled()
  })
})
