import { fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { jsonResponse, stubFetch } from './github-test-harness'
import { baseWith, installGithubHooks, openDetail, promptField, promptValue } from './github-test-ui'

installGithubHooks()

describe('the follow-up prompt template menu (#413)', () => {
  /** The menu is a Popover + cmdk (like the skills picker beside it), so it opens on click. */
  async function openTemplateMenu(): Promise<void> {
    fireEvent.click(document.querySelector('[data-slot="prompt-template-trigger"]')!)
    await waitFor(() =>
      expect(document.querySelector('[data-slot="prompt-template-option"]')).not.toBeNull(),
    )
  }

  const option = (id: string) =>
    document.querySelector<HTMLElement>(`[data-slot="prompt-template-option"][data-template="${id}"]`)

  /**
   * Click a mounted template option until the select provably lands. A re-render (the
   * ui-state query resolving, a queries invalidation) can replace the option node between
   * querying it and clicking it — a click on the detached node is a silent no-op, the race
   * that made this suite flake (#413). Selecting closes the menu (`onSelect` →
   * `setOpen(false)`), so re-query a FRESH node each retry and stop only once the options
   * unmount: the insert has provably happened.
   */
  async function selectOption(id: string): Promise<void> {
    await waitFor(() => {
      const node = option(id)
      if (!node) return
      fireEvent.click(node)
      throw new Error(`template option "${id}" still mounted — select has not landed yet`)
    })
  }

  /**
   * Open the menu and click a specific template. Waits for *that* option to
   * mount before clicking it, so a stale option from the previous (closing)
   * popover can never satisfy the wait while the wanted one is still absent —
   * the race that made this suite flake in CI (#413).
   */
  async function chooseTemplate(id: string): Promise<void> {
    const textarea = () => screen.getByLabelText('Custom prompt') as HTMLTextAreaElement
    const before = textarea().value
    await waitFor(async () => {
      if (textarea().value !== before) return
      if (!option(id)) fireEvent.click(document.querySelector('[data-slot="prompt-template-trigger"]')!)
      await waitFor(() => {
        if (!option(id)) throw new Error(`template option "${id}" not mounted yet`)
      })
      await selectOption(id)
      expect(textarea().value).not.toBe(before)
    }, { timeout: 5_000 })
  }

  it('an untouched ui-state shows the built-in templates, and inserting one fills the custom prompt', async () => {
    stubFetch()
    await openDetail()

    await openTemplateMenu()
    expect(document.querySelectorAll('[data-slot="prompt-template-option"]').length).toBeGreaterThan(1)
    expect(option('add-tests')).not.toBeNull()

    await selectOption('add-tests')
    await waitFor(() =>
      expect(screen.getByLabelText('Custom prompt')).toHaveProperty(
        'value',
        baseWith('Also add or update tests covering this change.'),
      ),
    )
  })

  it('a user-edited ui-state templates list replaces the built-ins in the menu', async () => {
    stubFetch({
      'GET /api/v1/ui-state': () =>
        jsonResponse({ promptTemplates: [{ id: 'custom-1', label: 'My snippet', text: 'Custom instructions.' }] }),
    })
    await openDetail()

    await openTemplateMenu()
    expect(document.querySelectorAll('[data-slot="prompt-template-option"]')).toHaveLength(1)
    expect(option('custom-1')?.textContent).toContain('My snippet')

    await selectOption('custom-1')
    await waitFor(() =>
      expect(screen.getByLabelText('Custom prompt')).toHaveProperty(
        'value',
        baseWith('Custom instructions.'),
      ),
    )
  })

  it('inserting a second template stacks it below the first, separated by a blank line', async () => {
    stubFetch()
    await openDetail()

    await chooseTemplate('add-tests')
    await waitFor(() =>
      expect(screen.getByLabelText('Custom prompt')).toHaveProperty(
        'value',
        baseWith('Also add or update tests covering this change.'),
      ),
    )

    await chooseTemplate('update-docs')

    await waitFor(() =>
      expect(screen.getByLabelText('Custom prompt')).toHaveProperty(
        'value',
        baseWith(
          'Also add or update tests covering this change.\n\nAlso update any relevant documentation or comments.',
        ),
      ),
    )
  })

  it('an EDITED box honours the caret — a template lands mid-text, not appended (#524)', async () => {
    stubFetch()
    await openDetail()

    fireEvent.change(promptField(), { target: { value: 'ALPHA OMEGA' } })
    await waitFor(() => expect(promptValue()).toBe('ALPHA OMEGA'))
    promptField().setSelectionRange(5, 5)

    await chooseTemplate('add-tests')
    await waitFor(() =>
      expect(promptValue()).toBe(
        'ALPHA\n\nAlso add or update tests covering this change.\n\nOMEGA',
      ),
    )
  })

  it('the menu is searchable — typing narrows it to the matching template', async () => {
    stubFetch()
    await openDetail()

    await openTemplateMenu()
    const all = document.querySelectorAll('[data-slot="prompt-template-option"]').length
    expect(all).toBeGreaterThan(1)

    fireEvent.change(screen.getByPlaceholderText('search templates…'), { target: { value: 'docs' } })
    await waitFor(() =>
      expect(document.querySelectorAll('[data-slot="prompt-template-option"]')).toHaveLength(1),
    )
    expect(option('update-docs')).not.toBeNull()
  })

  it('search matches a template by its TEXT, not just the label someone gave it', async () => {
    stubFetch()
    await openDetail()

    await openTemplateMenu()
    fireEvent.change(screen.getByPlaceholderText('search templates…'), {
      target: { value: 'unrelated refactors' },
    })
    await waitFor(() =>
      expect(document.querySelectorAll('[data-slot="prompt-template-option"]')).toHaveLength(1),
    )
    expect(option('keep-minimal')).not.toBeNull()
  })
})
