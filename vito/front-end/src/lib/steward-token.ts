const TOKEN_ROUTE = '/api/vito/token'
const TOKEN_HEADER = 'x-vito-token'
const READ_ONLY = new Set(['GET', 'HEAD', 'OPTIONS'])

export function installStewardToken(target: Pick<typeof globalThis, 'fetch'> = globalThis): void {
  const rawFetch = target.fetch.bind(target)
  let token: Promise<string | null> | null = null
  const load = (): Promise<string | null> => {
    token ??= rawFetch(TOKEN_ROUTE, { credentials: 'same-origin' })
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { token?: unknown } | null) => (typeof body?.token === 'string' ? body.token : null))
      .catch(() => null)
    return token
  }
  void load()
  target.fetch = async (input, init) => {
    const request = input instanceof Request ? input : null
    const method = (init?.method ?? request?.method ?? 'GET').toUpperCase()
    if (READ_ONLY.has(method)) return rawFetch(input, init)
    const value = await load()
    if (!value) return rawFetch(input, init)
    const headers = new Headers(init?.headers ?? request?.headers)
    headers.set(TOKEN_HEADER, value)
    return rawFetch(input, { ...init, headers })
  }
}
