import { AgentProviderGate } from '@/components/agent-provider-gate'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  CheckIcon,
  PlayIcon,
  XIcon,
  ZapIcon,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Link } from '@/lib/project-router'

import { createRun, putUiState } from '@/api/client'
import { queryKeys, useHealth, useUiState } from '@/api/queries'
import type { GithubItem, Skill, WorkflowDef } from '@open-mercato/cezar-api-client'
import { EnginePills, engineRunBody, useResolvedEngine, type EnginePick } from '@/components/engine-pills'
import { WorkflowPicker, SkillsPicker } from '@/components/agent-task-pickers'
import { Button } from '@/components/ui/button'
import { IconTooltip } from '@/components/ui/icon-tooltip'
import { Textarea } from '@/components/ui/textarea'
import { toast } from '@/components/ui/toaster'
import { PromptTemplateMenu } from '@/components/prompt-template-menu'
import { githubRunBody, githubTaskRef } from '@/lib/github-task'
import {
  autoApplyText,
  availablePromptTemplates,
  insertTemplate,
  normalizePromptTemplates,
  resolveAutoApply,
} from '@/lib/prompt-templates'
import { bumpSkillUsage } from '@/lib/skills'
import { isSubmitShortcut, submitShortcutHint } from '@/lib/use-submit-shortcut'

import { readFollowupPrompt, writeFollowupPrompt } from './hand-to-agent-draft'
import { trackMessageSent } from '@/lib/telemetry'

/**
 * The detail pane's "Hand this to the agent" panel: the legacy chip walls replaced by
 * searchable cmdk dropdowns (#385) — one single-select for the workflow, one multi-select for
 * skills, project skills first and bold (#377), the same grammar as the /new composer's
 * source picker. The run body is `githubRunBody`'s three-way rule (lib/github-task.ts), so
 * the POST is exactly the legacy tab's.
 *
 * Picker state lives in the ROUTE, not here (legacy parity: your workflow/skill selection
 * survives switching between issues — it is a way of working, not a property of one item) —
 * `github.tsx` also persists it to localStorage (#408) so it survives a reload and pre-fills a
 * hand-off you have never touched (`hand-to-agent-draft.ts`). `skills` arrives already ordered
 * most-used → project → global (`orderSkillsByUsage`, #519) — this component just renders it.
 * The runner/model pills (#401) are route state for the same reason.
 *
 * The selected skills render as an always-visible chip row OUTSIDE the dropdown — the legacy
 * invariant "the filter can't hide your selection", carried over: cmdk may filter the list,
 * never the selection.
 *
 * The custom prompt persists per-item to localStorage as you type (#408 — keyed by `item.url`
 * so distinct hand-off targets never collide) and submits on ⌘/Ctrl+Enter — deliberately NOT
 * on a bare Enter, unlike the thread composer's `isSubmitShortcut`: this is a multi-line
 * instructions box, so Enter alone inserts a newline (the textarea's own default).
 */
export function HandToAgent({
  item,
  workflows,
  skills,
  workflow,
  onWorkflowChange,
  selectedSkills,
  onSkillsChange,
  engine,
  onEngineChange,
  queuedRunId,
  onQueued,
}: {
  item: GithubItem
  workflows: readonly WorkflowDef[]
  skills: readonly Skill[]
  workflow: string | null
  onWorkflowChange: (workflow: string | null) => void
  selectedSkills: readonly string[]
  onSkillsChange: (skills: readonly string[]) => void
  /** Which backend runs it (#401) — route state, like the pickers above. */
  engine: EnginePick
  onEngineChange: (engine: EnginePick) => void
  /** The run already queued from this item, if any — renders the "✓ queued" affordance. */
  queuedRunId: string | null
  onQueued: (url: string, runId: string) => void
}) {
  const queryClient = useQueryClient()
  const uiState = useUiState()
  const kindLabel = item.kind === 'pr' ? 'PR' : 'issue'
  const validSkills = selectedSkills.filter((name) => skills.some((skill) => skill.name === name))
  const [base] = useState(() => githubTaskRef(item))
  const [prompt, setPrompt] = useState(() => readFollowupPrompt(item.url) || base)
  const resolved = useResolvedEngine(engine)
  const promptRef = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    writeFollowupPrompt(item.url, prompt === base ? '' : prompt)
  }, [item.url, prompt, base])

  const health = useHealth()
  const templates = useMemo(
    () =>
      availablePromptTemplates(
        normalizePromptTemplates(uiState.data?.promptTemplates),
        health.data?.capabilities,
      ),
    [uiState.data?.promptTemplates, health.data?.capabilities],
  )
  const insertPromptTemplate = (snippet: string) => {
    const el = promptRef.current
    const caret = prompt === base ? prompt.length : (el?.selectionStart ?? prompt.length)
    const result = insertTemplate(prompt, caret, snippet)
    setPrompt(result.text)
    requestAnimationFrame(() => {
      promptRef.current?.focus()
      promptRef.current?.setSelectionRange(result.caret, result.caret)
    })
  }

  const autoText = autoApplyText(templates, validSkills)
  const promptRefValue = useRef(prompt)
  promptRefValue.current = prompt
  const autoAppliedRef = useRef('')
  useEffect(() => {
    const autoApplied = resolveAutoApply(
      promptRefValue.current,
      autoAppliedRef.current,
      autoText,
      base,
    )
    autoAppliedRef.current = autoApplied.applied
    if (autoApplied.text !== promptRefValue.current) setPrompt(autoApplied.text)
  }, [autoText, base])

  const start = useMutation({
    mutationFn: async () => {
      if (!resolved.canRun) return null
      return createRun(githubRunBody(item, workflow, validSkills, prompt, engineRunBody(resolved)))
    },
    onSuccess: (created) => {
      if (created === null) return
      trackMessageSent('github')
      const run = 'runs' in created ? created.runs[0] : created
      if (run) onQueued(item.url, run.id)
      toast(`Added to the queue — ${kindLabel} #${item.number}`)
      if (validSkills.length > 0 && uiState.data !== undefined) {
        const nextUsage = validSkills.reduce(
          (usage, name) => bumpSkillUsage(usage, name),
          uiState.data.skillUsage,
        )
        void putUiState({ skillUsage: nextUsage })
          .then(() => queryClient.invalidateQueries({ queryKey: queryKeys.uiState }))
          .catch(() => {})
      }
      writeFollowupPrompt(item.url, '')
      setPrompt(base)
      autoAppliedRef.current = ''
      void queryClient.invalidateQueries({ queryKey: queryKeys.runs.all })
    },
    onError: (error) => toast(error.message, { tone: 'danger' }),
  })

  const submitShortcut = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const shouldSubmit =
      isSubmitShortcut({
        key: event.key,
        shiftKey: event.shiftKey,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        repeat: event.repeat,
        isComposing: event.nativeEvent.isComposing,
      }) && (event.metaKey || event.ctrlKey)
    if (!shouldSubmit) return
    event.preventDefault()
    if (!start.isPending && resolved.canRun) start.mutate()
  }

  const toggleSkill = (name: string) =>
    onSkillsChange(
      selectedSkills.includes(name)
        ? selectedSkills.filter((existing) => existing !== name)
        : [...selectedSkills, name],
    )

  return (
    <section data-slot="gh-hand" className="mt-7 rounded-lg border border-border bg-card p-4">
      <h3 className="flex items-center gap-1.5 eyebrow text-soft-foreground">
        <ZapIcon aria-hidden="true" className="size-3.5 text-violet" />
        Hand this to the agent
      </h3>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <WorkflowPicker workflows={workflows} value={workflow} onChange={onWorkflowChange} />
        <SkillsPicker
          skills={skills}
          skillUsage={uiState.data?.skillUsage}
          selected={validSkills}
          onToggle={toggleSkill}
        />
        {}
        <EnginePills
          pick={engine}
          onChange={onEngineChange}
          disabled={start.isPending || !resolved.canRun}
          accounts
        />
        <AgentProviderGate resolved={resolved} dataSlot="gh-provider-gate" />
        <PromptTemplateMenu templates={templates} onInsert={insertPromptTemplate} />
      </div>

      {}
      {validSkills.length > 0 ? (
        <div data-slot="gh-skill-chips" className="mt-2.5 flex flex-wrap gap-1.5">
          {validSkills.map((name) => (
            <IconTooltip key={name} label="Remove this skill">
              <button
                type="button"
                data-slot="gh-skill-chip"
                data-skill={name}
                aria-label={`Remove skill ${name}`}
                onClick={() => toggleSkill(name)}
                className="inline-flex h-[26px] items-center gap-1 rounded-full border border-border bg-muted px-2 font-mono text-meta font-medium text-foreground transition-colors hover:bg-danger/10 hover:text-danger"
              >
                {name}
                <XIcon aria-hidden="true" className="size-3" />
              </button>
            </IconTooltip>
          ))}
        </div>
      ) : null}

      <Textarea
        ref={promptRef}
        data-slot="gh-custom-prompt"
        aria-label="Custom prompt"
        aria-keyshortcuts="Control+Enter Meta+Enter"
        value={prompt}
        onChange={(event) => setPrompt(event.target.value)}
        onKeyDown={submitShortcut}
        placeholder={`Instructions for the agent… (#${item.number} and its link are always sent)`}
        className="mt-3 min-h-20 text-ui"
      />

      <div className="mt-4 flex flex-wrap items-center gap-2.5">
        <Button
          variant="contrast"
          data-action="gh-run"
          disabled={start.isPending || !resolved.canRun}
          onClick={() => start.mutate()}
        >
          <PlayIcon aria-hidden="true" className="size-3.5" />
          Run agent on this {kindLabel}
        </Button>
        <kbd
          aria-hidden="true"
          className="rounded-[5px] border border-b-2 border-border bg-card px-[5px] py-px font-mono text-micro font-medium text-muted-foreground"
        >
          {submitShortcutHint()}
        </kbd>
        {queuedRunId ? (
          <>
            {}
            <span data-slot="gh-queued" className="flex items-center gap-1 text-label font-medium text-muted-foreground">
              <CheckIcon aria-hidden="true" className="size-3.5" />
              queued
            </span>
            <Link
              to={`/tasks/${queuedRunId}`}
              data-slot="gh-view-run"
              className="text-label font-semibold text-violet hover:underline"
            >
              View task →
            </Link>
          </>
        ) : null}
      </div>
    </section>
  )
}
