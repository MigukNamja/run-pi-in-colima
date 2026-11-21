import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { type WorkflowGraph } from '@open-mercato/cezar-api-client'
import { TONE } from './graph-node'

import { RUNNERS } from './editor-constants'
import { Field, SkillField } from './fields'
import { type FieldProps } from './field-props'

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
            <Field label="runner">
              <select className="w-full rounded-md border border-input bg-card px-2 py-1 text-label shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50" value={node.runner ?? ''} onChange={(e) => set({ runner: e.target.value || undefined })}>
                <option value="">task default</option>
                {RUNNERS.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </Field>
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
              <Field label="budget USD — carved from this run">
                <Input
                  type="number"
                  min={0}
                  step={0.5}
                  value={node.budgetUsd ?? ''}
                  onChange={(e) => set({ budgetUsd: Number(e.target.value) > 0 ? Number(e.target.value) : undefined })}
                  className="h-8"
                />
              </Field>
              <p className="rounded-md bg-accent/50 p-2 text-meta text-muted-foreground">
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
              <Field label="session">
                <select
                  className="w-full rounded-md border border-input bg-card px-2 py-1 text-label shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
                  value={node.session?.continue ?? ''}
                  onChange={(e) => set({ session: e.target.value ? { continue: e.target.value } : undefined })}
                >
                  <option value="">fresh session</option>
                  {graph.nodes
                    .filter((n) => n.type === 'agent' && n.id !== node.id)
                    .map((n) => (
                      <option key={n.id} value={n.id}>
                        continue {n.name ?? n.id}
                      </option>
                    ))}
                </select>
              </Field>
            </>
          )}
          {node.verdicts?.length ? (
            <p className="rounded-md bg-accent/50 p-2 text-meta text-muted-foreground">
              The agent ends its turn with {node.verdicts.map((v) => `CEZ:VERDICT ${v}`).join(' or ')}. No verdict → one
              reminder, then <span style={{ color: TONE.failure }}>failed</span>.
            </p>
          ) : null}
        </>
      )}
    </>
  )
}
