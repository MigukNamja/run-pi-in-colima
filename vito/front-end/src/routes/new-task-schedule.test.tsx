import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { expect, it } from 'vitest'


import { HEALTH } from './new-task-test-fixtures'
import { installNewTaskHooks, requests, deferredJson, serve, renderNewTask, textarea, pillReady } from './new-task-test-helpers'

installNewTaskHooks()

it.each([['trailing space', 'Later '], ['trailing newline', 'Later\n']])('schedules a checked prompt with a %s', async (_, text) => {
  serve({
    health: { ...HEALTH, capabilities: { ...HEALTH.capabilities, automations: true } },
    deferredPreview: async () => new Response(JSON.stringify({ available: true, notBefore: '2099-01-01T09:00:00Z', timeZone: 'UTC', previewRevision: 'r' }), { status: 200, headers: { 'content-type': 'application/json' } }),
  })
  renderNewTask()
  await pillReady()
  fireEvent.change(textarea(), { target: { value: text } })
  await openScheduleMenu()
  await waitFor(() => expect((screen.getByLabelText('After usage limit resets') as HTMLInputElement).disabled).toBe(false))
  fireEvent.click(screen.getByLabelText('After usage limit resets'))
  const send = () => screen.getByRole('button', { name: 'Schedule task' }) as HTMLButtonElement
  await waitFor(() => expect(send().disabled).toBe(false), { timeout: 3000 })
  fireEvent.click(send())
  await waitFor(() => expect(requests.find(r => r.method === 'POST' && r.url.endsWith('/deferred-start'))).toBeTruthy())
  const created = requests.find(r => r.method === 'POST' && r.url.endsWith('/deferred-start'))!
  expect((created.body as { task: { task: string } }).task.task).toBe('Later')
  const preview = requests.find(r => r.url.endsWith('/deferred-start/preview'))!
  expect((preview.body as { task: { task: string } }).task.task).toBe('Later')
})

it('keeps the start-time menu in Options → Start, one labelled Start button, and summarizes a chosen start beside it', async () => {
  serve({
    health: { ...HEALTH, capabilities: { ...HEALTH.capabilities, automations: true } },
    deferredPreview: async () => new Response(JSON.stringify({ available: true, notBefore: '2099-01-01T09:00:00Z', timeZone: 'UTC', previewRevision: 'r' }), { status: 200, headers: { 'content-type': 'application/json' } }),
  })
  renderNewTask()
  await pillReady()
  expect(screen.queryByRole('button', { name: 'Choose task start time' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Start task' }).textContent).toBe('Start')
  expect(document.querySelector('[data-slot="schedule-summary"]')).toBeNull()
  const panel = await openOptions()
  const menu = screen.getByRole('button', { name: 'Choose task start time' })
  expect(panel.contains(menu)).toBe(true)
  expect(menu.closest('[data-option="start"]')).not.toBeNull()
  expect(menu.textContent).toContain('now')
  fireEvent.change(textarea(), { target: { value: 'Later' } })
  fireEvent.click(menu)
  await waitFor(() => expect((screen.getByLabelText('After usage limit resets') as HTMLInputElement).disabled).toBe(false))
  fireEvent.click(screen.getByLabelText('After usage limit resets'))
  await waitFor(() => expect(document.querySelector('[data-slot="schedule-summary"]')?.textContent).toContain('After reset'), { timeout: 3000 })
  expect(screen.getByRole('button', { name: 'Choose task start time' }).textContent).toContain('After reset')
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
  await waitFor(() => expect(optionsPanel()).toBeNull())
  fireEvent.click(document.querySelector('[data-slot="schedule-summary"]') as HTMLElement)
  await waitFor(() => expect(optionsPanel()).not.toBeNull())
  await screen.findByLabelText('After usage limit resets')
})

it('gates scheduling while unchecked, checking, unavailable and changed, including keyboard submit', async () => {
  const delayed = deferredJson<unknown>()
  serve({ health: { ...HEALTH, capabilities: { ...HEALTH.capabilities, automations: true } }, deferredPreview: delayed.fetch })
  renderNewTask()
  await pillReady()
  fireEvent.change(textarea(), { target: { value: 'Later' } })
  await openScheduleMenu()
  await waitFor(() => expect((screen.getByLabelText('After usage limit resets') as HTMLInputElement).disabled).toBe(false))
  fireEvent.click(screen.getByLabelText('After usage limit resets'))
  const send = () => screen.getByRole('button', { name: 'Schedule task' }) as HTMLButtonElement
  expect(send().disabled).toBe(true)
  expect(textarea().disabled).toBe(false)
  const why = () => document.querySelector('[data-slot="schedule-blocked"]')?.textContent
  expect(why()).toBe('Finding when your usage limit resets…')
  fireEvent.keyDown(textarea(), { key: 'Enter', ctrlKey: true })
  expect(textarea().value).toBe('Later')
  expect(requests.some(r => r.method === 'POST' && !r.url.endsWith('/options'))).toBe(false)
  const previews = () => requests.filter(r => r.url.endsWith('/deferred-start/preview')).length
  await waitFor(() => expect(previews()).toBe(1), { timeout: 3000 })
  expect(send().disabled).toBe(true)
  await act(async () => delayed.release({ available: true, notBefore: '2099-01-01T09:00:00Z', timeZone: 'UTC', previewRevision: 'r' }))
  await waitFor(() => expect(send().disabled).toBe(false))
  expect(why()).toBeUndefined()
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
  expect(send().disabled).toBe(true)
  await act(async () => delayed.release({ available: false, reason: 'account-unverifiable', message: 'No reset available' }))
  await screen.findByRole('alert')
  expect(send().disabled).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  await act(async () => delayed.release({ available: true, notBefore: '2099-01-01T09:00:00Z', timeZone: 'UTC', previewRevision: 'r2' }))
  await waitFor(() => expect(send().disabled).toBe(false))
  fireEvent.change(textarea(), { target: { value: 'Later, reworded' } })
  expect(send().disabled).toBe(false)
  expect(why()).toBeUndefined()
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 700)) })
  expect(previews()).toBe(3)
  fireEvent.change(textarea(), { target: { value: 'Later' } })
  expect(send().disabled).toBe(false)
  await pickPill('mode-pill', 'autonomous')
  expect(send().disabled).toBe(true)
  await pickPill('mode-pill', 'supervised')
  expect(send().disabled).toBe(true)
  fireEvent.keyDown(textarea(), { key: 'Enter', ctrlKey: true })
  expect(textarea().value).toBe('Later')
  expect(requests.some(r => r.method === 'POST' && !r.url.endsWith('/preview') && !r.url.endsWith('/options'))).toBe(false)
  await openScheduleMenu()
  fireEvent.click(screen.getByLabelText('Now', { selector: 'input' }))
  expect((screen.getByRole('button', { name: 'Start task' }) as HTMLButtonElement).disabled).toBe(false)
})
