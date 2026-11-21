import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'

import { RUNNERS } from './editor-constants'
import { Field, MinutesField } from './fields'
import { type FieldProps } from './field-props'

export function TaskFields({ node, set }: FieldProps) {
  return (
    <>
      {node.type === 'check' && (
        <Field label="command — runs in the worktree; exit 0 passes">
          <Textarea value={node.command} rows={3} className="font-mono text-meta" onChange={(e) => set({ command: e.target.value })} />
        </Field>
      )}

      {node.type === 'loop' && (
        <Field label="max iterations — repeat while within, then exhausted">
          <Input
            type="number"
            min={1}
            value={node.max}
            onChange={(e) => set({ max: Math.max(1, Math.floor(Number(e.target.value) || 1)) })}
            className="h-8"
          />
        </Field>
      )}

      {node.type === 'gate.human' && (
        <>
          <Field label="message — shown on the approve / reject card">
            <Textarea value={node.message} rows={3} onChange={(e) => set({ message: e.target.value })} />
          </Field>
          <MinutesField label="timeout (minutes, optional) — adds a timeout port" value={node.timeoutMs} optional onChange={(ms) => set({ timeoutMs: ms })} />
          <p className="rounded-md bg-accent/50 p-2 text-meta text-muted-foreground">
            The run waits without holding a slot. A reply starting with “approve” takes approve; anything else takes
            reject and becomes <code>{`{{nodes.${node.id}.comment}}`}</code>.
          </p>
        </>
      )}

      {node.type === 'ask-user' && (
        <>
          <Field label="question">
            <Textarea value={node.question} rows={3} onChange={(e) => set({ question: e.target.value })} />
          </Field>
          <Field label="options — comma-separated, optional (free text always works)">
            <Input
              defaultValue={node.options?.join(', ') ?? ''}
              onBlur={(e) => {
                const list = e.target.value.split(',').map((v) => v.trim()).filter(Boolean)
                set({ options: list.length ? list : undefined })
              }}
              className="h-8"
            />
          </Field>
          <MinutesField label="timeout (minutes, optional) — adds a timeout port" value={node.timeoutMs} optional onChange={(ms) => set({ timeoutMs: ms })} />
        </>
      )}

      {node.type === 'dispatch' && (
        <>
          <Field label="objective — {{task}}, {{nodes.<id>.<field>}}">
            <Textarea value={node.prompt} rows={4} className="font-mono text-meta" onChange={(e) => set({ prompt: e.target.value })} />
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="runner">
              <select
                className="w-full rounded-md border border-input bg-card px-2 py-1 text-label shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
                value={node.runner ?? ''}
                onChange={(e) => set({ runner: e.target.value || undefined })}
              >
                <option value="">task default</option>
                {RUNNERS.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="budget USD">
              <Input
                type="number"
                min={0}
                step={0.5}
                value={node.budgetUsd ?? ''}
                onChange={(e) => set({ budgetUsd: Number(e.target.value) > 0 ? Number(e.target.value) : undefined })}
                className="h-8"
              />
            </Field>
          </div>
        </>
      )}
    </>
  )
}
