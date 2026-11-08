import { useQueryClient } from '@tanstack/react-query'
import { ArrowUpIcon, CheckIcon, MicIcon, PaperclipIcon, SquareIcon, XIcon } from 'lucide-react'
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from 'react'

import { putUiState } from '@/api/client'
import { queryKeys, useSkills, useUiState } from '@/api/queries'
import type { AttachmentEntry } from '@open-mercato/cezar-api-client'
import { Button } from '@/components/ui/button'
import { IconTooltip } from '@/components/ui/icon-tooltip'
import { Command, CommandItem, CommandList } from '@/components/ui/command'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { toast } from '@/components/ui/toaster'
import { insertTemplate } from '@/lib/prompt-templates'
import { isEditableTarget } from '@/lib/use-command-shortcut'
import { bumpSkillUsage, filterSkills, fuzzyMatch, isProjectSkill } from '@/lib/skills'
import { useNow } from '@/lib/use-now'
import { isSubmitShortcut } from '@/lib/use-submit-shortcut'
import { reportDictationFailed, trackAttachmentsSent } from '@/lib/telemetry'
import { cn } from '@/lib/utils'

import {
  appendAttachment,
  attachedImageBytes,
  fileToPendingAttachment,
  screenFiles,
  toAttachmentInput,
  type AttachmentsChangeReason,
  type PendingAttachment,
} from './composer-attachments'
import { releaseStaged, sendWithStaged, stageAttachment } from './attachment-staging'
import { applyCompletion, detectTrigger, type TriggerState } from './composer-text'
import { formatElapsed, useDictation } from './dictation'

/**
 * The SHARED composer (spec §"Task thread" composer + §"New task" composer intelligence —
 * one component, two hosts): auto-growing textarea, Enter-sends / Shift+Enter-newline /
 * ⌘↵+Ctrl+↵ (`isSubmitShortcut`), attachment attach/paste/drag-drop with the legacy 4×5MB caps
 * and thumbnail row (images) or named chips (PDF/TXT/MD, #950), `/` skills autocomplete (#380),
 * `@` file mentions behind a provider seam,
 * the Dictation mic (paseo pattern), and the Alt+A / Alt+C quick replies.
 *
 * Visual contract: docs/mockups/thread.html `.composer` — card, borderless textarea, footer
 * bar with paperclip · spacer · labeled Dictation · lime send.
 */
export interface ComposerProps {
  /** Deliver the message. Rejection = the message did NOT land: the composer toasts the error
   *  and restores the draft (nothing the user typed is ever lost). */
  onSubmit: (text: string, attachments: AttachmentEntry[], meta?: ComposerSubmitMeta) => Promise<unknown>
  /**
   * Controlled text (pass BOTH or neither): the /new host owns the draft so it survives
   * navigation (spec: "Queued form state survives navigation"). Every internal edit — typing,
   * completions, the optimistic clear, the on-error restore — flows through `onValueChange`.
   */
  value?: string
  onValueChange?: (text: string) => void
  /**
   * Controlled attachments (pass BOTH or neither) — the exact mirror of the text seam above, and
   * it must stay that way: both hosts need the images to survive navigation with the text — the
   * thread host since #939, `/new` since #1018, where swapping the project pill remounts the route
   * and used to drop the pasted screenshot with the prompt. What `/new` still does NOT do is
   * persist them: its store is per-project and in-memory, because multi-MB base64 has no business
   * in localStorage. Every internal change — paste, drop, the paperclip, a thumbnail click, the
   * optimistic clear, the on-error restore — flows through `onImagesChange`.
   */
  images?: PendingAttachment[]
  onImagesChange?: (images: PendingAttachment[], reason: AttachmentsChangeReason) => void
  /** Focus the textarea on mount — the /new hero, where typing is the whole point of arriving. */
  autoFocus?: boolean
  /**
   * Draft items the host holds beside the message, rendered in the attachment row ahead of the
   * thumbnails — the thread's diff-comment chips. The composer knows nothing about them: the host
   * owns their content, folds them into what it sends, and decides via `allowEmptySubmit` whether
   * they alone make the message sendable.
   */
  draftItems?: ReactNode
  /** Rendered in the footer bar after the paperclip — the /new picker pill row. */
  footerStart?: ReactNode
  /** Rendered between Dictation and the send button — the /new schedule summary and status. */
  footerEnd?: ReactNode
  /** The send button's accessible name. */
  sendAriaLabel?: string
  sendLabel?: string
  /** Joined to the send button's right edge as a split button — the /new start-time menu. */
  sendMenu?: ReactNode
  /** The key that sends (plain Enter, `isSubmitShortcut`), shown in the send button's tooltip. */
  sendShortcut?: string
  /**
   * While the host's work is running, a Stop button sits where send does. With an empty box it is
   * the only button (an empty box over a working agent offers to stop it); once there is something
   * to send, Send appears beside it — a message to a busy agent still queues.
   */
  stop?: { label: string; onStop: () => void; pending?: boolean }
  disabled?: boolean
  /** Disable submission only, keeping the draft and footer controls interactive. */
  submitDisabled?: boolean
  /** Shown as the placeholder while disabled — e.g. the legacy "Session closed — Continue to
   *  reopen." */
  disabledReason?: string
  /**
   * Let the send button fire on an empty draft. Off by default (an empty message is not a
   * message); ON for the thread's closed-but-resumable state, where submitting IS "Continue"
   * and continuing with no prompt is the legacy one-click behavior.
   */
  allowEmptySubmit?: boolean
  placeholder?: string
  ariaLabel?: string
  /** `/` opens the project-first skills autocomplete (#380). */
  autocompleteSkills?: boolean
  /** Alt+A → "Yes, approved." / Alt+C → "Continue." — the legacy quick replies, window-global
   *  while the composer is enabled. */
  quickReplies?: boolean
  /**
   * The `@` mention source seam. TODAY the thread feeds it the file paths its tool items
   * touched (real data — edit/read locations and diffs); R5's `/files` API upgrades this same
   * prop to a worktree-wide fuzzy search without touching the composer. Absent ⇒ `@` stays
   * plain text.
   */
  getMentionCandidates?: () => string[]
  /** Exposes `ComposerHandle` — see there for why this exists. */
  ref?: Ref<ComposerHandle>
}

/** How a message was sent. `quickReply` marks the Alt+A / Alt+C canned replies: they are fired
 *  from anywhere on the page, so a host must not fold its own draft items (the thread's diff
 *  comments) into them — the user never saw those leave. */
export interface ComposerSubmitMeta {
  quickReply?: boolean
}

/** The imperative seam a host needs when it wants to write INTO the draft the composer owns —
 *  today only the /new prompt-template menu (#413 follow-up), which must land a snippet at the
 *  caret the same way the GitHub/Inbox composers do with their own textarea refs. */
export interface ComposerHandle {
  /** Insert `snippet` at the caret, blank-line separated (`insertTemplate`), then refocus with
   *  the caret parked right after it. */
  insertAtCaret: (snippet: string) => void
}

const QUICK_REPLIES: Record<string, string> = { KeyA: 'Yes, approved.', KeyC: 'Continue.' }

/** Every scrolled ancestor with its scrollTop, so the autosize pass can put them back. */
function scrollAncestors(el: HTMLElement): Array<[Element, number]> {
  const out: Array<[Element, number]> = []
  for (let node = el.parentElement; node; node = node.parentElement) {
    if (node.scrollTop > 0) out.push([node, node.scrollTop])
  }
  return out
}

export function Composer({
  onSubmit,
  value,
  onValueChange,
  images: controlledImages,
  onImagesChange,
  autoFocus = false,
  draftItems,
  footerStart,
  footerEnd,
  sendAriaLabel = 'Send',
  sendLabel,
  sendMenu,
  sendShortcut,
  stop,
  disabled = false,
  submitDisabled = false,
  disabledReason = 'Session closed — Continue to reopen.',
  allowEmptySubmit = false,
  placeholder = 'Reply — / for skills, @ for files…',
  ariaLabel = 'Reply to the agent',
  autocompleteSkills = true,
  quickReplies = false,
  getMentionCandidates,
  ref,
}: ComposerProps) {
  const [internalText, setInternalText] = useState('')
  const text = value ?? internalText
  const textRef = useRef(text)
  textRef.current = text
  const onValueChangeRef = useRef(onValueChange)
  onValueChangeRef.current = onValueChange
  const setText = useCallback((next: string | ((current: string) => string)) => {
    const resolved = typeof next === 'function' ? next(textRef.current) : next
    setInternalText(resolved)
    onValueChangeRef.current?.(resolved)
  }, [])
  const [internalImages, setInternalImages] = useState<PendingAttachment[]>([])
  const images = controlledImages ?? internalImages
  const imagesRef = useRef(images)
  imagesRef.current = images
  const onImagesChangeRef = useRef(onImagesChange)
  onImagesChangeRef.current = onImagesChange
  const setImages = useCallback(
    (
      next: PendingAttachment[] | ((current: PendingAttachment[]) => PendingAttachment[]),
      reason: AttachmentsChangeReason = 'edit',
    ) => {
      const resolved = typeof next === 'function' ? next(imagesRef.current) : next
      imagesRef.current = resolved
      setInternalImages(resolved)
      onImagesChangeRef.current?.(resolved, reason)
    },
    [],
  )
  const [busy, setBusy] = useState(false)
  const [trigger, setTrigger] = useState<TriggerState | null>(null)
  const [menuValue, setMenuValue] = useState('')
  const [skillsWanted, setSkillsWanted] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const pendingCaretRef = useRef<number | null>(null)
  const menuItemRefs = useRef<Map<string, HTMLElement>>(new Map())

  const skills = useSkills(autocompleteSkills && skillsWanted)
  const uiState = useUiState()
  const queryClient = useQueryClient()
  const dictation = useDictation(({ message, failure }) => {
    if (failure) reportDictationFailed(failure)
    toast(message, failure ? { tone: 'danger', reported: true } : {})
  })

  useEffect(() => {
    if (autoFocus) textareaRef.current?.focus()
  }, [])

  useImperativeHandle(
    ref,
    () => ({
      insertAtCaret: (snippet: string) => {
        const el = textareaRef.current
        const result = insertTemplate(textRef.current, el?.selectionStart ?? textRef.current.length, snippet)
        setText(result.text)
        pendingCaretRef.current = result.caret
        el?.focus()
      },
    }),
    [setText],
  )


  /** Re-read the trigger from the real textarea (value + caret) — the one source of truth. */
  const syncTrigger = useCallback(() => {
    const el = textareaRef.current
    if (!el || disabled) {
      setTrigger(null)
      return
    }
    const next = detectTrigger(el.value, el.selectionStart ?? el.value.length)
    if (next?.trigger === '/' && !autocompleteSkills) return setTrigger(null)
    if (next?.trigger === '@' && getMentionCandidates === undefined) return setTrigger(null)
    if (next?.trigger === '/') setSkillsWanted(true)
    setTrigger(next)
  }, [autocompleteSkills, disabled, getMentionCandidates])

  interface MenuCandidate {
    value: string
    insert: string
    label: string
    description?: string
    emphasized: boolean
  }

  const candidates = useMemo((): MenuCandidate[] => {
    if (trigger === null) return []
    if (trigger.trigger === '/') {
      return filterSkills(skills.data ?? [], trigger.query, uiState.data?.skillUsage).map((skill) => ({
        value: `${skill.name} ${skill.path}`,
        insert: skill.name,
        label: skill.name,
        description: skill.description,
        emphasized: isProjectSkill(skill),
      }))
    }
    const paths = getMentionCandidates?.() ?? []
    return paths
      .filter((path) => fuzzyMatch(path, trigger.query))
      .map((path) => ({ value: path, insert: path, label: path, emphasized: false }))
  }, [getMentionCandidates, skills.data, trigger, uiState.data?.skillUsage])

  const activeValue = candidates.some((c) => c.value === menuValue)
    ? menuValue
    : candidates[0]?.value
  const menuOpen = trigger !== null

  const closeMenu = useCallback(() => setTrigger(null), [])

  const pick = (candidate: MenuCandidate) => {
    const el = textareaRef.current
    if (!el || trigger === null) return
    const caret = el.selectionStart ?? el.value.length
    const next = applyCompletion(el.value, trigger, caret, candidate.insert)
    if (trigger.trigger === '/' && uiState.data !== undefined) {
      putUiState({ skillUsage: bumpSkillUsage(uiState.data.skillUsage, candidate.insert) })
        .then(() => queryClient.invalidateQueries({ queryKey: queryKeys.uiState }))
        .catch(() => {})
    }
    setText(next.text)
    pendingCaretRef.current = next.caret
    setTrigger(null)
    el.focus()
  }

  useEffect(() => {
    if (!menuOpen || activeValue == null) return
    menuItemRefs.current.get(activeValue)?.scrollIntoView({ block: 'nearest' })
  }, [activeValue, menuOpen])

  useLayoutEffect(() => {
    const caret = pendingCaretRef.current
    const el = textareaRef.current
    if (caret !== null && el) {
      el.setSelectionRange(caret, caret)
      pendingCaretRef.current = null
    }
  }, [text])


  useLayoutEffect(() => {
    const el = textareaRef.current
    if (!el) return
    const scrolled = scrollAncestors(el)
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`
    for (const [node, top] of scrolled) if (node.scrollTop !== top) node.scrollTop = top
  }, [text])


  const addFiles = useCallback(
    (files: readonly File[], source: 'file' | 'clipboard' = 'file') => {
      if (disabled) return
      const intake = screenFiles(files, imagesRef.current.length, attachedImageBytes(imagesRef.current))
      for (const reason of intake.rejected) toast(reason, { tone: 'danger', expected: true })
      for (const file of intake.accepted) {
        void fileToPendingAttachment(file, source).then((attachment) => {
          const next = appendAttachment(imagesRef.current, attachment)
          if (!next) return
          void stageAttachment(attachment)
          setImages(next)
        }, (error: unknown) => {
          const gone = error instanceof DOMException && error.name === 'NotFoundError'
          toast(`“${file.name}” could not be read${gone ? ' — a folder, or a file that no longer exists' : ''}`, {
            tone: 'danger',
            expected: gone,
          })
        })
      }
    },
    [disabled],
  )

  const onPaste = (event: ClipboardEvent) => {
    const files = [...(event.clipboardData?.items ?? [])]
      .filter((item) => item.kind === 'file')
      .map((item) => item.getAsFile())
      .filter((file): file is File => file !== null)
    if (files.length === 0) return
    event.preventDefault()
    addFiles(files, 'clipboard')
  }

  const onDrop = (event: DragEvent) => {
    const files = [...(event.dataTransfer?.files ?? [])]
    if (files.length === 0) return
    event.preventDefault()
    addFiles(files)
  }


  const send = useCallback(
    async (
      messageText: string,
      messageImages: PendingAttachment[],
      restoreOnError: boolean,
      meta?: ComposerSubmitMeta,
    ) => {
      const body = messageText.trim()
      if (disabled || submitDisabled || busy) return
      if (body === '' && messageImages.length === 0 && !allowEmptySubmit) return
      setBusy(true)
      try {
        await sendWithStaged(messageImages, (attachments) =>
          meta ? onSubmit(body, attachments, meta) : onSubmit(body, attachments),
        )
        releaseStaged(messageImages)
        trackAttachmentsSent(messageImages.length)
      } catch (error) {
        toast(error instanceof Error ? error.message : String(error), { tone: 'danger' })
        if (restoreOnError) {
          setText((current) => (current === '' ? messageText : `${messageText}\n${current}`))
          const dropped: PendingAttachment[] = []
          const restored = imagesRef.current.reduce((list, a) => {
            const next = appendAttachment(list, a)
            if (!next) dropped.push(a)
            return next ?? list
          }, messageImages)
          for (const a of dropped) toast(`“${a.name}” removed — the restored message fills the attachment limit`, { tone: 'danger' })
          setImages(restored)
        }
      } finally {
        setBusy(false)
      }
    },
    [allowEmptySubmit, busy, disabled, submitDisabled, onSubmit],
  )

  const submitDraft = useCallback(() => {
    if (disabled || submitDisabled || busy) return
    if (text.trim() === '' && images.length === 0 && !allowEmptySubmit) return
    const draftText = text
    const draftImages = images
    setText('')
    setImages([], 'submit')
    setTrigger(null)
    void send(draftText, draftImages, true)
  }, [allowEmptySubmit, busy, disabled, submitDisabled, images, send, text])

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (menuOpen) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        if (candidates.length === 0) return
        const at = candidates.findIndex((c) => c.value === activeValue)
        const delta = event.key === 'ArrowDown' ? 1 : -1
        const next = candidates[(at + delta + candidates.length) % candidates.length]!
        setMenuValue(next.value)
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        closeMenu()
        return
      }
      if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey) {
        const active = candidates.find((c) => c.value === activeValue)
        if (active) {
          event.preventDefault()
          pick(active)
          return
        }
        closeMenu()
      }
    }
    if (event.key === 'Escape' && !event.nativeEvent.isComposing && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.currentTarget.blur()
      return
    }
    const shouldSend = isSubmitShortcut({
      key: event.key,
      shiftKey: event.shiftKey,
      metaKey: event.metaKey,
      ctrlKey: event.ctrlKey,
      altKey: event.altKey,
      repeat: event.repeat,
      isComposing: event.nativeEvent.isComposing,
    })
    if (shouldSend) {
      event.preventDefault()
      submitDraft()
    }
  }


  useEffect(() => {
    if (!quickReplies || disabled) return
    const onWindowKeyDown = (event: globalThis.KeyboardEvent) => {
      if (!event.altKey || event.metaKey || event.ctrlKey || event.repeat) return
      if (isEditableTarget(event.target)) return
      const reply = QUICK_REPLIES[event.code]
      if (reply === undefined) return
      event.preventDefault()
      void send(reply, [], false, { quickReply: true })
    }
    window.addEventListener('keydown', onWindowKeyDown)
    return () => window.removeEventListener('keydown', onWindowKeyDown)
  }, [disabled, quickReplies, send])


  const insertTranscript = (alsoSend: boolean) => {
    const transcript = dictation.finish()
    if (transcript === '') return
    const merged = text.trim() === '' ? transcript : `${text.replace(/\s*$/, '')} ${transcript}`
    if (alsoSend) {
      setText('')
      setImages([], 'submit')
      void send(merged, images, true)
      return
    }
    setText(merged)
    pendingCaretRef.current = merged.length
    textareaRef.current?.focus()
  }

  const recording = dictation.recording
  const sendDisabled =
    disabled || submitDisabled || busy || (text.trim() === '' && images.length === 0 && !allowEmptySubmit)
  const sendButtonElement = (
    <Button
      type="button"
      size={sendLabel ? "sm" : "icon-sm"}
      aria-label={sendAriaLabel}
      disabled={sendDisabled}
      className={cn(sendLabel ? "h-8" : "size-8", sendMenu && "rounded-r-none")}
      onClick={submitDraft}
    >
      <ArrowUpIcon aria-hidden="true" />{sendLabel}
    </Button>
  )
  const sendButton = sendShortcut ? (
    <IconTooltip
      side="top"
      label={
        <span data-slot="composer-send-shortcut" className="flex items-center gap-2">
          {sendLabel ?? sendAriaLabel}
          <kbd className="font-sans opacity-70">{sendShortcut}</kbd>
        </span>
      }
    >
      {sendButtonElement}
    </IconTooltip>
  ) : sendButtonElement

  return (
    <Popover open={menuOpen} onOpenChange={(open) => (open ? undefined : closeMenu())}>
      <PopoverAnchor asChild>
        <div
          ref={rootRef}
          data-slot="composer"
          data-disabled={disabled || undefined}
          onDrop={onDrop}
          onDragOver={(event) => event.preventDefault()}
          className={cn(
            'rounded-xl border border-border bg-card shadow-xs transition-[border-color,box-shadow]',
            'focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/15',
            disabled && 'opacity-80',
          )}
        >
          {images.length > 0 || draftItems ? (
            <div data-slot="composer-thumbs" className="flex flex-wrap items-center gap-2 px-4 pt-3">
              {draftItems}
              {images.map((attachment, index) => (
                <button
                  key={`${attachment.name}-${index}`}
                  type="button"
                  aria-label={`Remove ${attachment.name}`}
                  title="Click to remove"
                  className={cn(
                    'group relative overflow-hidden rounded-md border border-border',
                    attachment.isImage
                      ? 'size-12'
                      : 'flex h-12 max-w-[200px] items-center gap-1.5 bg-muted/40 px-2.5 text-xs text-muted-foreground',
                  )}
                  onClick={() => {
                    releaseStaged([attachment])
                    setImages((current) => current.filter((_, i) => i !== index))
                  }}
                >
                  {}
                  {attachment.isImage ? (
                    <img src={attachment.preview} alt="" className="size-full object-cover" />
                  ) : (
                    <>
                      <PaperclipIcon aria-hidden="true" className="size-3.5 shrink-0" />
                      <span className="truncate">{attachment.name}</span>
                    </>
                  )}
                  <span className="absolute inset-0 hidden items-center justify-center bg-background/70 group-hover:flex group-focus-visible:flex">
                    <XIcon aria-hidden="true" className="size-4" />
                  </span>
                </button>
              ))}
            </div>
          ) : null}

          <textarea
            ref={textareaRef}
            rows={1}
            value={text}
            disabled={disabled}
            aria-label={ariaLabel}
            placeholder={disabled ? disabledReason : placeholder}
            className="block max-h-[220px] min-h-11 w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-base leading-normal outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed md:min-h-[54px] md:px-4 md:pt-3 md:text-sm"
            onChange={(event) => {
              setText(event.target.value)
              syncTrigger()
            }}
            onKeyDown={onKeyDown}
            onSelect={syncTrigger}
            onPaste={onPaste}
          />

          {recording ? (
            <DictationBar
              transcript={recording.transcript}
              startedAt={recording.startedAt}
              onCancel={dictation.cancel}
              onInsert={() => insertTranscript(false)}
              onInsertAndSend={() => insertTranscript(true)}
            />
          ) : (
            <div className="flex flex-wrap items-center gap-1 gap-y-1 px-1.5 pt-1 pb-1.5 md:gap-y-1.5 md:px-2 md:pt-1.5 md:pb-2">
              {}
              <div data-slot="composer-footer-start" className="flex min-w-0 flex-wrap items-center gap-1">
                <AttachButton disabled={disabled} onFiles={addFiles} />
                {footerStart}
              </div>
              <div className="ml-auto flex items-center gap-1">
                {dictation.supported && dictation.unavailable ? (
                  <IconTooltip label={dictation.unavailable} side="top">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-disabled="true"
                      aria-label="Start dictation"
                      className="h-8 cursor-not-allowed gap-1.5 px-2.5 text-xs font-medium text-muted-foreground opacity-50 hover:bg-transparent"
                    >
                      <MicIcon aria-hidden="true" className="size-3.5" />
                      Dictation
                    </Button>
                  </IconTooltip>
                ) : dictation.supported ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={disabled}
                    aria-label="Start dictation"
                    title="Dictation"
                    className="h-8 gap-1.5 px-2.5 text-xs font-medium text-muted-foreground"
                    onClick={dictation.start}
                  >
                    <MicIcon aria-hidden="true" className="size-3.5" />
                    Dictation
                  </Button>
                ) : null}
                {footerEnd ? (
                  <div data-slot="composer-footer-end" className="flex items-center gap-1.5">
                    {footerEnd}
                  </div>
                ) : null}
                {stop ? (
                  <IconTooltip label={stop.label} side="top">
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="contrast"
                      data-slot="composer-stop"
                      aria-label={stop.label}
                      disabled={stop.pending}
                      className="size-8"
                      onClick={stop.onStop}
                    >
                      <SquareIcon aria-hidden="true" className="size-3 fill-current" />
                    </Button>
                  </IconTooltip>
                ) : null}
                {}
                {!stop || text.trim() !== '' || images.length > 0 || allowEmptySubmit ? (
                  sendMenu ? (
                    <div data-slot="composer-send" className="flex transform-gpu items-center">
                      {sendButton}
                      {}
                      <div data-slot="composer-send-menu" className={cn("flex", sendDisabled && "opacity-50 hover:opacity-100 focus-within:opacity-100")}>
                        {sendMenu}
                      </div>
                    </div>
                  ) : sendButton
                ) : null}
              </div>
            </div>
          )}
        </div>
      </PopoverAnchor>

      <PopoverContent
        side="top"
        align="start"
        sideOffset={8}
        className="w-80 max-w-[calc(100vw-2rem)] p-0"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onInteractOutside={(event) => {
          if (rootRef.current?.contains(event.target as Node)) event.preventDefault()
        }}
      >
        <Command shouldFilter={false} value={activeValue ?? ''} onValueChange={setMenuValue}>
          <CommandList
            data-slot="composer-menu"
            data-trigger={trigger?.trigger}
            className="max-h-[min(16rem,var(--radix-popover-content-available-height))] p-1"
          >
            {candidates.length === 0 ? (
              <p className="px-3 py-4 text-center text-xs text-muted-foreground">
                {trigger?.trigger === '@'
                  ? 'No files seen in this session yet — full file search arrives with the Files tab.'
                  : skills.isPending
                    ? 'Loading skills…'
                    : 'No matching skills.'}
              </p>
            ) : (
              candidates.map((candidate) => (
                <CommandItem
                  key={candidate.value}
                  ref={(el) => {
                    if (el) menuItemRefs.current.set(candidate.value, el)
                    else menuItemRefs.current.delete(candidate.value)
                  }}
                  value={candidate.value}
                  data-slot="composer-menu-item"
                  data-emphasized={candidate.emphasized || undefined}
                  onSelect={() => pick(candidate)}
                >
                  <span
                    className={cn(
                      'shrink-0 truncate',
                      candidate.emphasized && 'font-semibold',
                      trigger?.trigger === '@' && 'font-mono text-xs',
                    )}
                  >
                    {candidate.label}
                  </span>
                  {candidate.description ? (
                    <span className="min-w-0 flex-1 truncate text-xs text-soft-foreground">
                      {candidate.description}
                    </span>
                  ) : null}
                </CommandItem>
              ))
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

/** The paperclip + its hidden multi-file input (legacy `#msg-attach`). */
function AttachButton({
  disabled,
  onFiles,
}: {
  disabled: boolean
  onFiles: (files: readonly File[]) => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label="Attach files"
        title="Attach images or files (or paste a screenshot)"
        disabled={disabled}
        className="size-8 text-muted-foreground"
        onClick={() => inputRef.current?.click()}
      >
        <PaperclipIcon aria-hidden="true" className="size-[15px]" />
      </Button>
      {}
      <input
        ref={inputRef}
        type="file"
        multiple
        className="hidden"
        aria-hidden="true"
        tabIndex={-1}
        onChange={(event) => {
          onFiles([...(event.target.files ?? [])])
          event.target.value = ''
        }}
      />
    </>
  )
}

/**
 * The recording overlay (paseo `DictationOverlay`): swaps in for the footer bar — pulsing
 * indicator, mm:ss, the growing partial transcript, then ✕ cancel / ✓ insert / ↑ insert-and-send.
 */
function DictationBar({
  transcript,
  startedAt,
  onCancel,
  onInsert,
  onInsertAndSend,
}: {
  transcript: string
  startedAt: number
  onCancel: () => void
  onInsert: () => void
  onInsertAndSend: () => void
}) {
  const now = useNow(1000)
  return (
    <div
      data-slot="dictation-overlay"
      role="status"
      aria-label="Dictation in progress"
      className="flex items-center gap-2.5 rounded-b-xl border-t border-border bg-muted/60 px-3 py-2"
    >
      <span
        aria-hidden="true"
        className="size-2 flex-none animate-pulse rounded-full bg-danger motion-reduce:animate-none"
      />
      <span data-slot="dictation-timer" className="text-xs font-medium text-muted-foreground tabular-nums">
        {formatElapsed(startedAt, now)}
      </span>
      <span
        data-slot="dictation-transcript"
        aria-live="polite"
        className="min-w-0 flex-1 truncate text-sm text-foreground"
      >
        {transcript === '' ? (
          <span className="text-muted-foreground">Listening…</span>
        ) : (
          transcript
        )}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label="Cancel dictation"
        className="size-8 text-muted-foreground"
        onClick={onCancel}
      >
        <XIcon aria-hidden="true" />
      </Button>
      <Button
        type="button"
        variant="outline"
        size="icon-sm"
        aria-label="Insert transcription"
        className="size-8"
        onClick={onInsert}
      >
        <CheckIcon aria-hidden="true" />
      </Button>
      <Button
        type="button"
        size="icon-sm"
        aria-label="Insert transcription and send"
        className="size-8"
        onClick={onInsertAndSend}
      >
        <ArrowUpIcon aria-hidden="true" />
      </Button>
    </div>
  )
}
