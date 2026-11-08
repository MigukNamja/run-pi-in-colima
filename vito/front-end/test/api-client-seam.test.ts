import { describe, expect, it } from 'vitest'
import { ApiError, unwrap } from '../src/api/client.ts'
import { healthResponseSchema } from '../src/contract/health.ts'
import { projectsResponseSchema } from '../src/contract/projects.ts'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const FIXTURES = join(import.meta.dirname, '..', 'server', 'fixtures')

function response(status: number, body: unknown, statusText = 'OK') {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText,
    url: 'http://stub.local/probe',
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    json: async () => body,
  } as never
}

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(join(FIXTURES, 'api', name), 'utf8'))
}

describe('unwrap — the answer contract every call site relies on', () => {
  it('returns the parsed body of a 2xx', async () => {
    await expect(unwrap(response(200, { ok: true }), '/probe')).resolves.toEqual({ ok: true })
  })

  it('throws an ApiError carrying the status and the server message on a non-2xx', async () => {
    const err = await unwrap(response(409, { error: 'not yet' }, 'Conflict'), '/probe').catch((e) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err.status).toBe(409)
    expect(err.message).toBe('not yet')
  })

  it('falls back to the status line when an error body is not JSON', async () => {
    const err = await unwrap(response(502, '<html>bad gateway</html>', 'Bad Gateway'), '/probe').catch((e) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err.status).toBe(502)
    expect(err.message).toBe('502 Bad Gateway')
  })

  it('throws rather than returning undefined when a 2xx body is not JSON', async () => {
    await expect(unwrap(response(200, 'not json at all'), '/probe')).rejects.toThrow(/non-JSON/)
  })
})

describe('fixtures parse against the vendored contract schemas', () => {
  it('health.json is a health response', () => {
    const parsed = healthResponseSchema.safeParse(fixture('GET_v1_health.json'))
    expect(parsed.success, parsed.success ? '' : JSON.stringify(parsed.error.issues.slice(0, 3))).toBe(true)
  })

  it('projects.json is a projects response', () => {
    const parsed = projectsResponseSchema.safeParse(fixture('GET_v1_projects.json'))
    expect(parsed.success, parsed.success ? '' : JSON.stringify(parsed.error.issues.slice(0, 3))).toBe(true)
  })
})
