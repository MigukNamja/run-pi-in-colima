import type { MessageInput, EditQueuedMessageResponse, MessageResponse, RemoveQueuedMessageResponse } from '@open-mercato/cezar-api-client'
import { queryScope } from '@open-mercato/cezar-api-client'
import { uuidv7 } from '@/lib/sid'
import { ApiError } from './errors'
import { runPath } from './helpers'
import { cez, unwrap } from './transport'

/** Waits between re-posts of a message that got no answer at all (status 0). */
export const MESSAGE_RETRY_DELAYS_MS = [250, 750, 1_500] as const

const delayMessageRetry = (delayMs: number) => new Promise<void>((resolve) => setTimeout(resolve, delayMs))

/**
 * Post one message, re-posting it while the server gives no answer (telemetry 1a212342, 29c3ba11:
 * a remote cockpit's POST failing in ~2 ms on a socket its reverse proxy had already closed —
 * browsers never retry a POST, and each failure retires only one of the pool's stale sockets).
 * Every attempt carries the same `idempotencyKey`, so one that did land is never delivered twice.
 */
export async function postMessageWithRetry(
  post: (json: MessageInput & { idempotencyKey: string }) => Promise<MessageResponse>,
  message: MessageInput,
  wait: (delayMs: number) => Promise<void> = delayMessageRetry,
): Promise<MessageResponse> {
  const json = {
    text: message.text ?? '',
    images: message.images ?? [],
    idempotencyKey: message.idempotencyKey ?? uuidv7(),
    ...(message.askRequestId ? { askRequestId: message.askRequestId } : {}),
  }
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await post(json)
    } catch (error) {
      const delayMs = MESSAGE_RETRY_DELAYS_MS[attempt]
      if (!(error instanceof ApiError) || error.status !== 0 || delayMs === undefined) throw error
      await wait(delayMs)
    }
  }
}

/** Deliver text and/or pasted screenshots into a run's live session. 409 once it has closed. */
export async function sendMessage(id: string, message: MessageInput): Promise<MessageResponse> {
  return postMessageWithRetry(async (json) =>
    unwrap(
      await cez.api.v1.p[':projectId'].runs[':id'].messages.$post({
        param: { projectId: queryScope(), id: encodeURIComponent(id) },
        json,
      }),
      runPath(id, '/messages'),
    ),
    message,
  )
}

/** The same delivery by EXPLICIT project — see `archiveProjectRun`. What lets a chip on the
 *  global Tasks page speak to a run in a project this page is not standing in. */
export async function sendProjectRunMessage(
  projectId: string,
  id: string,
  message: MessageInput,
): Promise<MessageResponse> {
  return postMessageWithRetry(async (json) =>
    unwrap(
      await cez.api.v1.p[':projectId'].runs[':id'].messages.$post({
        param: { projectId, id: encodeURIComponent(id) },
        json,
      }),
      runPath(id, '/messages'),
    ),
    message,
  )
}

/** Replace a stacked message on a still-queued run (#472). 404 unknown run/message,
 *  409 once the run has started. */
export async function editQueuedMessage(
  id: string,
  msgId: string,
  message: MessageInput,
): Promise<EditQueuedMessageResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id']['queued-messages'][':msgId'].$patch({
      param: { projectId: queryScope(), id: encodeURIComponent(id), msgId: encodeURIComponent(msgId) },
      json: message,
    }),
    runPath(id, `/queued-messages/${encodeURIComponent(msgId)}`),
  )
}

/** Drop a stacked message from a still-queued run (#472). */
export async function removeQueuedMessage(
  id: string,
  msgId: string,
): Promise<RemoveQueuedMessageResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id']['queued-messages'][':msgId'].$delete({
      param: { projectId: queryScope(), id: encodeURIComponent(id), msgId: encodeURIComponent(msgId) },
    }),
    runPath(id, `/queued-messages/${encodeURIComponent(msgId)}`),
  )
}
