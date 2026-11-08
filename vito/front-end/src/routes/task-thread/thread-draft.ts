import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'react'

import { deleteRunDraftImage, getRunDraftImage, postRunDraftImage, putRunDraft } from '@/api/client'
import { queryKeys, useRunDrafts } from '@/api/queries'
import {
  isImageMediaType,
  type DraftImage,
  type RunDraftsResponse,
} from '@open-mercato/cezar-api-client'
import {
  fallbackAttachmentName,
  MAX_ATTACHMENTS,
  type AttachmentsChangeReason,
  type PendingAttachment,
} from '@/components/composer/composer-attachments'

/**
 * `useDraft(runId, surface)` — the cockpit's ONE entry point to the in-task draft store (#939,
 * spec `.ai/specs/2026-08-30-thread-composer-draft-persistence.md`).
 *
 * The problem it solves is the product's core loop: this is a parallel-agent cockpit, so checking
 * on another task mid-sentence is not an edge case, and until this existed a route change unmounted
 * the composer and threw away whatever was in it. Every editable input INSIDE a task now keeps its
 * unsent content on the server, keyed by `(runId, surface)`, and gets it back on return.
 *
 * The discipline, in the order it matters:
 *
 * 1. **Local state is authoritative while the input is mounted.** The server answer seeds it once,
 *    and only while the input is still pristine — if the fetch is slow and the user has already
 *    started typing, what they typed wins. Nothing re-reads the server afterwards (`useRunDrafts`
 *    is `staleTime: Infinity` with no focus refetch), because a background refetch landing
 *    mid-sentence would overwrite live text.
 * 2. **Writes are debounced, serialized and optimistic.** One `PUT` per typing pause, chained so
 *    two rapid edits can never land out of order, and the query cache is updated at edit time
 *    rather than on the response — so a remount within the session restores what the user typed
 *    even if the server never accepted it (a read-only repo, a full disk). A failed draft write is
 *    SILENT: it must never be louder than the message being written.
 * 3. **Sending clears; failing to send does not.** `submit()` wraps the host's real action: the
 *    composer's optimistic clear is held back until the send resolves, so a rejected message is
 *    restored into a draft that still has its attachments.
 * 4. **The pending write is flushed on unmount and on `visibilitychange → hidden`** (the latter
 *    with `keepalive`), so closing the tab mid-sentence still persists.
 *
 * Attachments upload when they are ATTACHED, not when the message is sent, so the bytes cross the
 * wire once and the draft record only references them.
 */

/** One typing pause. Long enough that a fast typist writes once per sentence, short enough that
 *  "I closed the tab a moment later" still persisted. */
export const DRAFT_WRITE_DEBOUNCE_MS = 500

export interface Draft {
  /** The seed has settled — the server answered (or failed to). Hosts that decide whether to
   *  OPEN an editor wait for this; hosts that only need a value do not. */
  ready: boolean
  /** There is stored, unsent content for this surface. What re-opens an inline editor on return. */
  hasDraft: boolean
  text: string
  setText: (next: string) => void
  images: PendingAttachment[]
  /** `reason` is the composer's own word for the change — see `AttachmentsChangeReason`. A host that
   *  is not the composer omits it and gets the ordinary "the user edited this" handling. */
  setImages: (next: PendingAttachment[], reason?: AttachmentsChangeReason) => void
  /**
   * Run the host's real send with the draft held open. On success the draft (and its blobs) are
   * dropped; on failure the pending write resumes, so the restore the composer performs is
   * persisted rather than lost.
   */
  submit: <T>(action: () => Promise<T>) => Promise<T>
  /** Drop this surface's draft now — an explicit Cancel, or a host that finished another way. */
  clear: () => void
}

/** Metadata for the query cache: what the server would answer for the images we hold. */
function draftImages(images: readonly PendingAttachment[]): DraftImage[] {
  const out: DraftImage[] = []
  for (const image of images) {
    if (image.id === undefined) continue
    out.push({ id: image.id, mediaType: image.mediaType, name: image.name, bytes: 0 })
  }
  return out
}

export interface DraftOptions {
  /**
   * Off makes the whole hook inert — no read, no write, local state only.
   *
   * For the rows that render one per queued message: hooks cannot be called in a loop that
   * changes length, so the host passes every bubble a surface and the ones with nothing to draft
   * (a historical message, a run that is no longer queued) simply switch theirs off.
   */
  enabled?: boolean
}

export function useDraft(runId: string, surface: string, { enabled = true }: DraftOptions = {}): Draft {
  const queryClient = useQueryClient()
  const live = enabled && runId !== '' && surface !== ''
  const drafts = useRunDrafts(live ? runId : undefined)
  const entry = drafts.data?.surfaces?.[surface]

  const [text, setTextState] = useState('')
  const [images, setImagesState] = useState<PendingAttachment[]>([])

  const key = `${runId} ${surface}`
  const [renderedKey, setRenderedKey] = useState(key)
  const dirty = useRef(false)
  const seeded = useRef<string | undefined>(undefined)
  const sending = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const chain = useRef<Promise<unknown>>(Promise.resolve())
  const latest = useRef({ runId, surface, text, images })
  latest.current.text = text
  latest.current.images = images

  const orphaned = useRef<Array<{ runId: string; surface: string; text: string; images: string[] }>>([])

  if (renderedKey !== key) {
    setRenderedKey(key)
    if (timer.current !== null) {
      clearTimeout(timer.current)
      timer.current = null
      const leaving = latest.current
      orphaned.current = [
        ...orphaned.current.filter((o) => o.runId !== leaving.runId || o.surface !== leaving.surface),
        {
          runId: leaving.runId,
          surface: leaving.surface,
          text: leaving.text,
          images: leaving.images.map((i) => i.id).filter((id): id is string => id !== undefined),
        },
      ]
    }
    setTextState('')
    setImagesState([])
    dirty.current = false
    sending.current = false
    latest.current = { runId, surface, text: '', images: [] }
  }

  /** Patch the cached draft listing so a remount in this session restores what was typed, even
   *  if the server write failed. */
  const cache = useCallback(
    (forRunId: string, forSurface: string, next: { text: string; images: DraftImage[] } | null) => {
      queryClient.setQueryData<RunDraftsResponse>(queryKeys.runs.drafts(forRunId), (current) => {
        const surfaces = { ...(current?.surfaces ?? {}) }
        if (next === null || (next.text === '' && next.images.length === 0)) delete surfaces[forSurface]
        else surfaces[forSurface] = { ...next, updatedAt: new Date().toISOString() }
        return { surfaces }
      })
    },
    [queryClient],
  )
  const cacheRef = useRef(cache)
  cacheRef.current = cache

  /** Send one write, chained behind whatever is already in flight for this surface. Failures are
   *  swallowed on purpose — see the header note. */
  const liveRef = useRef(live)
  liveRef.current = live
  const write = useCallback(
    (forRunId: string, forSurface: string, body: { text: string; images: string[] }, keepalive?: boolean) => {
      if (!liveRef.current) return
      chain.current = chain.current
        .catch(() => {})
        .then(() => putRunDraft(forRunId, forSurface, body, keepalive ? { keepalive: true } : undefined))
        .then((written) => cacheRef.current(forRunId, forSurface, written))
        .catch(() => {})
    },
    [],
  )

  const cancelPending = useCallback(() => {
    if (timer.current !== null) {
      clearTimeout(timer.current)
      timer.current = null
    }
  }, [])

  /** Write what the input holds right now. */
  const flush = useCallback(
    (keepalive?: boolean) => {
      cancelPending()
      const current = latest.current
      write(
        current.runId,
        current.surface,
        {
          text: current.text,
          images: current.images.map((image) => image.id).filter((id): id is string => id !== undefined),
        },
        keepalive,
      )
    },
    [cancelPending, write],
  )

  const schedule = useCallback(() => {
    cancelPending()
    timer.current = setTimeout(() => {
      timer.current = null
      if (sending.current) return
      flush()
    }, DRAFT_WRITE_DEBOUNCE_MS)
  }, [cancelPending, flush])

  /** Local edit → optimistic cache → debounced write. */
  const record = useCallback(
    (nextText: string, nextImages: readonly PendingAttachment[]) => {
      dirty.current = true
      if (!liveRef.current) return
      cache(runId, surface, { text: nextText, images: draftImages(nextImages) })
      schedule()
    },
    [cache, runId, schedule, surface],
  )

  const setText = useCallback(
    (next: string) => {
      setTextState(next)
      latest.current = { ...latest.current, text: next }
      record(next, latest.current.images)
    },
    [record],
  )

  const setImages = useCallback(
    (next: PendingAttachment[], reason: AttachmentsChangeReason = 'edit') => {
      const dropped = latest.current.images
        .map((held) => held.id)
        .filter((id): id is string => id !== undefined && !next.some((kept) => kept.id === id))
      setImagesState(next)
      latest.current = { ...latest.current, images: next }
      record(latest.current.text, next)
      if (reason !== 'submit' && liveRef.current) {
        for (const id of dropped) {
          void deleteRunDraftImage(runId, surface, id).catch(() => {})
        }
      }
      const forRunId = runId
      const forSurface = surface
      for (const image of next) {
        if (image.id !== undefined || !liveRef.current) continue
        void postRunDraftImage(forRunId, forSurface, {
          mediaType: image.mediaType,
          data: image.data,
          name: image.name,
        })
          .then((stored) => {
            if (latest.current.runId !== forRunId || latest.current.surface !== forSurface) return
            setImagesState((current) => {
              const updated = current.map((held) => (held === image ? { ...held, id: stored.id } : held))
              latest.current = { ...latest.current, images: updated }
              return updated
            })
            record(latest.current.text, latest.current.images)
          })
          .catch(() => {})
      }
    },
    [record, runId, surface],
  )

  const clear = useCallback(() => {
    cancelPending()
    sending.current = false
    setTextState('')
    setImagesState([])
    latest.current = { ...latest.current, text: '', images: [] }
    dirty.current = false
    seeded.current = key
    cache(runId, surface, null)
    write(runId, surface, { text: '', images: [] })
  }, [cache, cancelPending, key, runId, surface, write])

  const submit = useCallback(
    async <T,>(action: () => Promise<T>): Promise<T> => {
      sending.current = true
      cancelPending()
      try {
        const result = await action()
        sending.current = false
        clear()
        return result
      } catch (error) {
        sending.current = false
        schedule()
        throw error
      }
    },
    [cancelPending, clear, schedule],
  )

  useEffect(() => {
    if (orphaned.current.length === 0) return
    const queued = orphaned.current
    orphaned.current = []
    for (const item of queued) write(item.runId, item.surface, { text: item.text, images: item.images })
  })


  useEffect(() => {
    if (seeded.current === key || entry === undefined) return
    seeded.current = key
    if (dirty.current) return
    const seedText = typeof entry.text === 'string' ? entry.text : ''
    const seedImages = Array.isArray(entry.images) ? entry.images : []
    setTextState(seedText)
    latest.current = { ...latest.current, text: seedText }
    if (seedImages.length === 0) return
    let live = true
    void Promise.all(
      seedImages.slice(0, MAX_ATTACHMENTS).map(async (image): Promise<PendingAttachment | null> => {
        try {
          const blob = await getRunDraftImage(runId, surface, image.id)
          const isImage = isImageMediaType(blob.mediaType)
          const carried =
            blob.name !== '' && blob.name !== fallbackAttachmentName(blob.mediaType, isImage)
          return {
            id: blob.id,
            mediaType: blob.mediaType,
            data: blob.data,
            name: blob.name || fallbackAttachmentName(blob.mediaType, isImage),
            ...(carried ? { originalName: blob.name } : {}),
            ...(isImage ? { preview: `data:${blob.mediaType};base64,${blob.data}` } : {}),
            isImage,
          }
        } catch {
          return null
        }
      }),
    ).then((restored) => {
      const kept = restored.filter((image): image is PendingAttachment => image !== null)
      if (!live || kept.length === 0 || dirty.current) return
      setImagesState(kept)
      latest.current = { ...latest.current, images: kept }
    })
    return () => {
      live = false
    }
  }, [entry, key, runId, surface])


  useEffect(() => {
    const leaving = () => {
      if (timer.current === null || sending.current) return
      flush(true)
    }
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') leaving()
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', leaving)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', leaving)
    }
  }, [flush])

  useEffect(
    () => () => {
      if (timer.current === null) return
      flush()
    },
    [flush],
  )

  return {
    ready: !live || drafts.isSuccess || drafts.isError,
    hasDraft: text !== '' || images.length > 0,
    text,
    setText,
    images,
    setImages,
    submit,
    clear,
  }
}
