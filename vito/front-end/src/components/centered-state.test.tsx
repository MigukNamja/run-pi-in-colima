import { cleanup, render, screen } from '@testing-library/react'
import { SearchXIcon } from 'lucide-react'
import { afterEach, describe, expect, it } from 'vitest'

import { CenteredState, TwinkleBackdrop } from './centered-state'

afterEach(cleanup)

function tileOf(container: HTMLElement): Element {
  const tile = container.querySelector('[data-slot="centered-state-tile"]')
  if (!tile) throw new Error('CenteredState rendered no icon tile')
  return tile
}

describe('CenteredState', () => {
  it.each([
    ['primary', ['border-primary/25', 'bg-primary/15', 'text-primary']],
    ['neutral', ['border-border', 'bg-card', 'shadow-xs']],
    ['danger', ['border-danger/20', 'bg-danger/15', 'text-danger']],
  ] as const)('tints the tile for the %s tone', (tone, classes) => {
    const { container } = render(<CenteredState icon={<SearchXIcon />} tone={tone} title="T" />)

    expect(container.querySelector('[data-slot="centered-state"]')?.getAttribute('data-tone')).toBe(tone)
    for (const cls of classes) expect(tileOf(container).className).toContain(cls)
  })

  it('defaults to the neutral tone', () => {
    const { container } = render(<CenteredState icon={<SearchXIcon />} title="T" />)

    expect(container.querySelector('[data-slot="centered-state"]')?.getAttribute('data-tone')).toBe('neutral')
  })

  it('renders the title, subtitle, children and actions', () => {
    render(
      <CenteredState icon={<SearchXIcon />} title="Nothing here" subtitle="Truly nothing." actions={<button>Go home</button>}>
        <p>extra detail</p>
      </CenteredState>
    )

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Nothing here')
    expect(screen.getByText('Truly nothing.')).not.toBeNull()
    expect(screen.getByText('extra detail')).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Go home' })).not.toBeNull()
  })

  it('omits the subtitle and actions rows when not given', () => {
    const { container } = render(<CenteredState icon={<SearchXIcon />} title="T" />)

    expect(container.querySelector('p')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('demotes the title to h2 on request', () => {
    render(<CenteredState icon={<SearchXIcon />} title="Sub state" heading="h2" />)

    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Sub state')
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull()
  })

  it('has no backdrop unless requested', () => {
    const { container } = render(<CenteredState icon={<SearchXIcon />} title="T" />)

    expect(container.querySelector('[data-slot="twinkle-backdrop"]')).toBeNull()
  })

  it('mounts the twinkle backdrop when requested', () => {
    const { container } = render(<CenteredState icon={<SearchXIcon />} title="T" backdrop />)

    expect(container.querySelector('[data-slot="twinkle-backdrop"]')).not.toBeNull()
  })
})

describe('TwinkleBackdrop', () => {
  it('is decorative: aria-hidden and pointer-transparent', () => {
    const { container } = render(<TwinkleBackdrop />)
    const backdrop = container.querySelector('[data-slot="twinkle-backdrop"]')

    expect(backdrop?.getAttribute('aria-hidden')).toBe('true')
    expect(backdrop?.className).toContain('pointer-events-none')
  })

  it('scatters brand-token squares whose pulse is motion-safe only', () => {
    const { container } = render(<TwinkleBackdrop />)
    const squares = [...container.querySelectorAll('[data-slot="twinkle-backdrop"] > span')]

    expect(squares.length).toBeGreaterThan(5)
    for (const square of squares) {
      expect(square.className).toMatch(/bg-(violet|primary|pending)/)
      expect(square.className).toContain('motion-safe:animate-pulse')
      expect(square.className).not.toMatch(/(?<!motion-safe:)animate-pulse/)
    }
  })
})
