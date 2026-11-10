/** @vitest-environment jsdom */
/**
 * #518 — the cockpit's pi model offer is the host store, not a hand-maintained preset list.
 *
 * The pill's options are `modelsForRunner('pi', catalog)` mapped exactly the way new-task.tsx
 * maps them; this suite executes that wiring against catalogs shaped like the steward's
 * `/api/v1/models?runner=pi` answer: `auto` first, the store's ids verbatim behind it (slashes
 * and colons intact, never re-split), and no resurrected preset when the store answers nothing.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { PickerPill } from '@/components/picker-pill'
import { MODELS_BY_RUNNER, modelsForRunner } from '@/routes/new-task-form'
import type { RunnerModelCatalogResponse } from '@open-mercato/cezar-api-client'

const STORE_CATALOG: RunnerModelCatalogResponse = {
  runner: 'pi',
  source: 'live',
  stale: false,
  models: [
    { id: 'greenpt/glm-5.3-flash', label: 'GLMv5.3f', description: '128k ctx · $0.11 in, $0.44 out per M · reasoning' },
    { id: 'greenpt/kimi-k3', label: 'kimi-k3', description: '128k ctx · $3.30 in, $16.50 out per M · reasoning' },
    { id: 'splash/unsloth/Qwen3.8-27B-GGUF:UD-Q4_K_M', label: 'local Qwen3.8-27B-Q4', description: '128k ctx' },
    { id: 'tensorx/qwen/qwen3.8-2.4t-a95b', label: 'qwen/qwen3.8-2.4t-a95b', description: '256k ctx · $2.50 in, $6.00 out per M · reasoning' },
  ],
}

const UNAVAILABLE: RunnerModelCatalogResponse = { runner: 'pi', models: [], source: 'unavailable', stale: false }

const REMOVED_PRESETS = ['anthropic/claude-opus-4-8', 'anthropic/claude-sonnet-5', 'openai/gpt-5.1']

function pillOffer(catalog?: RunnerModelCatalogResponse) {
  const models = modelsForRunner('pi', catalog)
  const picked: string[] = []
  render(
    <PickerPill
      slot="model-pill"
      ariaLabel="Model"
      label={models.find((m) => m.id === '')?.label ?? 'auto'}
      value=""
      onPick={(next) => picked.push(next)}
      options={models.map((m) => ({ value: m.id, label: m.label, desc: m.desc }))}
    />,
  )
  return picked
}

async function openMenu() {
  fireEvent.pointerDown(screen.getByRole('button', { name: 'Model' }))
  return screen.findAllByRole('menuitemradio')
}

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('the pi model pill (#518)', () => {
  it('renders auto first, then the store ids verbatim — and picking one emits the exact id', async () => {
    const picked = pillOffer(STORE_CATALOG)

    let options = await openMenu()
    expect(options).toHaveLength(5)
    expect(options[0].textContent).toContain('auto')
    expect(options[0].textContent).toContain('Use your pi default model')
    const names = options.map((o) => o.textContent)
    expect(names[1]).toContain('GLMv5.3f')
    expect(names.some((n) => n?.includes('qwen/qwen3.8-2.4t-a95b'))).toBe(true)
    for (const gone of REMOVED_PRESETS) {
      expect(names.some((n) => n?.includes(gone))).toBe(false)
    }

    fireEvent.click(options.find((o) => o.textContent?.includes('qwen3.8-2.4t-a95b')) as HTMLElement)
    await waitFor(() => expect(picked).toEqual(['tensorx/qwen/qwen3.8-2.4t-a95b']))
    options = await openMenu()
    fireEvent.click(options.find((o) => o.textContent?.includes('local Qwen3.8-27B-Q4')) as HTMLElement)
    await waitFor(() => expect(picked).toEqual(['tensorx/qwen/qwen3.8-2.4t-a95b', 'splash/unsloth/Qwen3.8-27B-GGUF:UD-Q4_K_M']))
  })

  it('offers auto alone when the store answers nothing — the removed presets stay gone', async () => {
    expect(MODELS_BY_RUNNER.pi.map((m) => m.id)).toEqual([''])
    pillOffer(UNAVAILABLE)

    const options = await openMenu()
    expect(options).toHaveLength(1)
    expect(options[0].textContent).toContain('auto')
    for (const gone of REMOVED_PRESETS) {
      expect(screen.queryByText(new RegExp(gone.replace(/[/.-]/g, '\\$&')))).toBeNull()
    }
  })
})
