import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'

import { RUNNERS } from './editor-constants'
import { BudgetField, Field, MinutesField, NONE, PickField } from './fields'
import { type FieldProps } from './field-props'
import { IntegerStepper } from '@/components/integer-stepper'
import { SelectItem } from '@/components/ui/select'

export function TaskFields({ node, set }: FieldProps) {
  return (
    <>
      {node.type === 'check' && (
        <Field label="command — runs in the worktree; exit 0 passes">
          <Textarea value={node.command} rows={3} className="font-mono text-meta" onChange={(e) => set({ command: e.target.value })} />
        </Field>
      )}

      {node.type === 'loop' && (
        <div className="block">
          <span className="mb-1 block text-label text-muted-foreground">max iterations — repeat while within, then exhausted</span>
          <IntegerStepper aria-label="max iterations" value={node.max} min={1} max={1000} className="w-full" onCommit={(max) => set({ max: max ?? 1 })} />
        </div>
      )}

      {node.type === 'gate.human' && (
        <>
          <Field label="message — shown on the approve / reject card">
            <Textarea value={node.message} rows={3} onChange={(e) => set({ message: e.target.value })} />
          </Field>
          <MinutesField label="timeout (minutes, optional) — adds a timeout port" value={node.timeoutMs} optional onChange={(ms) => set({ timeoutMs: ms })} />
          <p className="rounded-md bg-accent/50 p-2 text-label text-muted-foreground">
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
            <PickField label="runner" value={node.runner} onChange={(runner) => set({ runner })}>
              <SelectItem value={NONE}>task default</SelectItem>
              {RUNNERS.map((r) => (
                <SelectItem key={r} value={r}>
                  {r}
                </SelectItem>
              ))}
            </PickField>
            <BudgetField label="budget USD" value={node.budgetUsd} onChange={(budgetUsd) => set({ budgetUsd })} />
          </div>
        </>
      )}
    </>
  )
}
