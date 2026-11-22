import { describe, expect, it, vi } from 'vitest'
import { installStewardToken } from './steward-token'

function fakeTarget() {
  const calls: Array<{ url: string; headers: Headers }> = []
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, headers: new Headers(init?.headers) })
    if (url === '/api/vito/token') return new Response(JSON.stringify({ token: 'abc' }))
    return new Response('{}')
  })
  return { target: { fetch } as unknown as Pick<typeof globalThis, 'fetch'>, calls }
}

describe('installStewardToken', () => {
  it('adds the token to mutations and leaves reads alone', async () => {
    const { target, calls } = fakeTarget()
    installStewardToken(target)
    await target.fetch('/api/v1/x', { method: 'POST' })
    await target.fetch('/api/v1/x', { method: 'DELETE' })
    await target.fetch('/api/v1/y')
    const byUrl = calls.filter((c) => c.url !== '/api/vito/token')
    expect(byUrl[0].headers.get('x-vito-token')).toBe('abc')
    expect(byUrl[1].headers.get('x-vito-token')).toBe('abc')
    expect(byUrl[2].headers.get('x-vito-token')).toBeNull()
  })
})
