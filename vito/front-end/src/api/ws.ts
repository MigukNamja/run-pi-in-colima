/**
 * The cockpit's one WebSocket to `/api/v1/ws` — the subscription bus that replaced polling.
 * Design + the subscribe/unsubscribe discipline: spec
 * `.ai/specs/2026-07-23-websocket-subscriptions.md`.
 *
 * The server hub (src/server/ws.ts) does work per TOPIC only while someone holds it, so the
 * client's whole job is honest bookkeeping: `subscribeTopic(topic, listener)` ref-counts
 * listeners per topic, opens the socket lazily on the first subscription anywhere, sends one
 * `subscribe` frame per topic (not per listener), sends `unsubscribe` when a topic's last
 * listener leaves, and closes the socket once NO topic is held — so an idle cockpit costs the
 * server nothing, which is the point of moving off `refetchInterval` (#369).
 *
 * One socket per app, same argument as the SSE stream in global-events.tsx: the per-origin
 * connection budget is shared with every fetch, and duplicate sockets would carry duplicate
 * copies of the same frames.
 *
 * Wire protocol (both directions JSON, one frame per message):
 *   → {type: 'subscribe' | 'unsubscribe', topic}
 *   ← {type: 'event', topic, data}          — a payload for a held topic
 *   ← {type: 'error', topic?, error}        — optional per-topic recovery callback (e.g. expired dynamic handles)
 */

export type TopicListener = (data: unknown) => void

const WS_PATH = '/api/v1/ws'

/** Same reasoning (and value) as the SSE REOPEN_DELAY_MS: long enough not to hammer a server
 *  that is restarting, short enough that the chips are live again before the reader notices. */
const RECONNECT_DELAY_MS = 3_000

/** Grace before closing a socket that lost its last subscription. Not an optimization —
 *  StrictMode runs every effect's cleanup and re-run back to back, and a 0-delay close would
 *  tear down and rebuild the socket on every dev-mode remount and every route hop between two
 *  views that both hold a topic. */
const IDLE_CLOSE_DELAY_MS = 1_000

/** How long the socket may hear NOTHING — not even the server's heartbeat beat (ws.ts sends one
 *  every 30 s) — before we treat it as silently dead and reconnect. A browser only fires `close`
 *  when a FIN/RST actually arrives; a sleep or network partition delivers neither, so the socket
 *  would otherwise sit OPEN forever, hearing nothing, never reconnecting. Must exceed the
 *  server's beat by enough to ride out one dropped beat without a false positive — 70 s tolerates
 *  two missed 30 s beats. */
const HEARTBEAT_TIMEOUT_MS = 70_000

/** `WebSocket.CONNECTING`/`OPEN`, spelled as literals so nothing depends on the global's
 *  statics — the constructor is read off `globalThis` (tests stub it; jsdom has none). */
const CONNECTING = 0
const OPEN = 1

export interface TopicSocket {
  /** Deliver every `event` frame for `topic` to `listener`. Returns the unsubscribe. */
  subscribe(topic: string, listener: TopicListener, onUnavailable?: () => void): () => void
  /** Skip the reconnect backoff while a topic is held and the socket is down. */
  reconnectNow(): void
}

export function createTopicSocket(url?: string): TopicSocket {
  const listeners = new Map<string, Set<TopicListener>>()
  const errors = new Map<string, Set<() => void>>()
  let socket: WebSocket | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  let watchdogTimer: ReturnType<typeof setTimeout> | undefined

  const petWatchdog = (): void => {
    clearTimeout(watchdogTimer)
    watchdogTimer = setTimeout(() => {
      watchdogTimer = undefined
      socket?.close()
    }, HEARTBEAT_TIMEOUT_MS)
  }

  const socketUrl = (): string =>
    url ?? `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}${WS_PATH}`

  const send = (frame: { type: 'subscribe' | 'unsubscribe'; topic: string }): void => {
    if (socket?.readyState === OPEN) socket.send(JSON.stringify(frame))
  }

  const connect = (): void => {
    const Ctor = globalThis.WebSocket
    if (typeof Ctor !== 'function') return
    if (socket && (socket.readyState === CONNECTING || socket.readyState === OPEN)) return

    const ws = new Ctor(socketUrl())
    socket = ws

    ws.addEventListener('open', () => {
      if (ws !== socket) return
      petWatchdog()
      for (const topic of listeners.keys()) send({ type: 'subscribe', topic })
    })

    ws.addEventListener('message', (event) => {
      if (ws !== socket) return
      petWatchdog()
      let frame: unknown
      try {
        frame = JSON.parse((event as MessageEvent<string>).data)
      } catch {
        return
      }
      if (typeof frame !== 'object' || frame === null) return
      const { type, topic, data } = frame as { type?: unknown; topic?: unknown; data?: unknown }
      if (typeof topic !== 'string') return
      if (type === 'error') { for (const callback of [...(errors.get(topic) ?? [])]) callback(); return }
      if (type !== 'event') return
      const held = listeners.get(topic)
      if (!held) return
      for (const listener of [...held]) listener(data)
    })

    ws.addEventListener('close', () => {
      if (ws !== socket) return
      socket = null
      clearTimeout(watchdogTimer)
      watchdogTimer = undefined
      if (listeners.size > 0 && reconnectTimer === undefined) {
        reconnectTimer = setTimeout(() => {
          reconnectTimer = undefined
          if (listeners.size > 0) connect()
        }, RECONNECT_DELAY_MS)
      }
    })

    ws.addEventListener('error', () => undefined)
  }

  return {
    reconnectNow() {
      if (listeners.size === 0 || socket) return
      clearTimeout(reconnectTimer)
      reconnectTimer = undefined
      connect()
    },
    subscribe(topic, listener, onUnavailable) {
      const onError = () => onUnavailable?.()
      if (onUnavailable) {
        if (!errors.has(topic)) errors.set(topic, new Set())
        errors.get(topic)!.add(onError)
      }
      let held = listeners.get(topic)
      if (!held) {
        held = new Set()
        listeners.set(topic, held)
      }
      const firstForTopic = held.size === 0
      held.add(listener)

      clearTimeout(idleTimer)
      idleTimer = undefined

      if (!socket) {
        clearTimeout(reconnectTimer)
        reconnectTimer = undefined
        connect()
      } else if (firstForTopic) {
        send({ type: 'subscribe', topic })
      }

      let active = true
      return () => {
        if (!active) return
        active = false
        errors.get(topic)?.delete(onError)
        if (!errors.get(topic)?.size) errors.delete(topic)
        held.delete(listener)
        if (held.size > 0) return
        listeners.delete(topic)
        send({ type: 'unsubscribe', topic })
        if (listeners.size === 0 && idleTimer === undefined) {
          idleTimer = setTimeout(() => {
            idleTimer = undefined
            if (listeners.size > 0) return
            clearTimeout(reconnectTimer)
            reconnectTimer = undefined
            clearTimeout(watchdogTimer)
            watchdogTimer = undefined
            socket?.close()
            socket = null
          }, IDLE_CLOSE_DELAY_MS)
        }
      }
    },
  }
}

/** The app-wide socket every hook shares. Lazy so importing this module (tests, storybooks)
 *  never opens a connection — the first real `subscribeTopic` does. */
let shared: TopicSocket | null = null

export function subscribeTopic(topic: string, listener: TopicListener, onUnavailable?: () => void): () => void {
  shared ??= createTopicSocket()
  return shared.subscribe(topic, listener, onUnavailable)
}

/** The connection banner's Retry now: no socket is opened that nothing holds. */
export function reconnectTopics(): void {
  shared?.reconnectNow()
}
