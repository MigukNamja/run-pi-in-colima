import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { type WorkflowGraph } from '@open-mercato/cezar-api-client'
import { TONE } from './graph-node'

import { RUNNERS } from './editor-constants'
import { BudgetField, Field, NONE, PickField, SkillField } from './fields'
import { type FieldProps } from './field-props'
import { SelectItem } from '@/components/ui/select'

export function AgentFields({ node, set, graph, isBranch }: FieldProps & { graph: WorkflowGraph; isBranch: boolean }) {
  return (
    <>
      {node.type === 'agent' && (
        <>
          <Field label="prompt — {{task}}, {{nodes.<id>.<field>}}">
            <Textarea value={node.prompt ?? ''} rows={5} className="font-mono text-meta" onChange={(e) => set({ prompt: e.target.value })} />
          </Field>
          <SkillField value={node.skill} onChange={(skill) => set({ skill })} />
          <div className="grid grid-cols-2 gap-2">
            <PickField label="runner" value={node.runner} onChange={(runner) => set({ runner })}>
              <SelectItem value={NONE}>task default</SelectItem>
              {RUNNERS.map((r) => (
                <SelectItem key={r} value={r}>
                  {r}
                </SelectItem>
              ))}
            </PickField>
            <Field label="model">
              <Input value={node.model ?? ''} onChange={(e) => set({ model: e.target.value })} className="h-8" />
            </Field>
          </div>
          {isBranch ? (
            <>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  className="size-3.5 accent-primary"
                  checked={node.review ?? false}
                  onChange={(e) => set({ review: e.target.checked || undefined })}
                />
                reviewer — judges the task branch, never implements
              </label>
              <BudgetField label="budget USD — carved from this run" value={node.budgetUsd} onChange={(budgetUsd) => set({ budgetUsd })} />
              <p className="rounded-md bg-accent/50 p-2 text-label text-muted-foreground">
                A fork branch: runs as its own subtask at the same time as the other branches — a fresh session in its
                own worktree, starting from the task's work so far.
              </p>
            </>
          ) : (
            <>
              <Field label="verdicts — comma-separated, each becomes a port">
                <Input
                  defaultValue={node.verdicts?.join(', ') ?? ''}
                  onBlur={(e) => {
                    const list = e.target.value.split(',').map((v) => v.trim()).filter(Boolean)
                    set({ verdicts: list.length ? list : undefined })
                  }}
                  className="h-8"
                  placeholder="approve, changes"
                />
              </Field>
              <PickField label="session" value={node.session?.continue} onChange={(id) => set({ session: id ? { continue: id } : undefined })}>
                <SelectItem value={NONE}>fresh session</SelectItem>
                {graph.nodes
                  .filter((n) => n.type === 'agent' && n.id !== node.id)
                  .map((n) => (
                    <SelectItem key={n.id} value={n.id}>
                      continue {n.name ?? n.id}
                    </SelectItem>
                  ))}
              </PickField>
            </>
          )}
          {node.verdicts?.length ? (
            <p className="rounded-md bg-accent/50 p-2 text-label text-muted-foreground">
              The agent ends its turn with {node.verdicts.map((v) => `CEZ:VERDICT ${v}`).join(' or ')}. No verdict → one
              reminder, then <span className="text-danger">failed</span>.
            </p>
          ) : null}
        </>
      )}
    </>
  )
}
