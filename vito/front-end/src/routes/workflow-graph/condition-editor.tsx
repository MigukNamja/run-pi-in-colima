import { Input } from '@/components/ui/input'
import { type WorkflowGraphNode } from '@open-mercato/cezar-api-client'

import { Field } from './fields'

type ConditionValue = Extract<WorkflowGraphNode, { type: 'if' }>['condition']

/** An `if` node's condition: pick what to look at, then the fields that kind needs. */
export function ConditionEditor({ condition, onChange }: { condition: ConditionValue; onChange: (c: ConditionValue) => void }) {
  const numericOps = ['>', '>=', '<', '<=', '=='] as const
  const outputOps = ['equals', 'not-equals', 'contains', '>', '>=', '<', '<='] as const
  const switchKind = (kind: ConditionValue['kind']) => {
    switch (kind) {
      case 'diff-lines':
      case 'diff-files':
        return onChange({ kind, op: '>', value: kind === 'diff-lines' ? 500 : 20 })
      case 'paths-changed':
        return onChange({ kind, glob: 'packages/web/**' })
      case 'output':
        return onChange({ kind, ref: 'review.verdict', op: 'equals', value: 'approve' })
      case 'branch':
        return onChange({ kind, op: 'equals', value: 'main' })
    }
  }
  return (
    <>
      <Field label="look at">
        <select className="w-full rounded-md border border-input bg-card px-2 py-1 text-label shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50" value={condition.kind} onChange={(e) => switchKind(e.target.value as ConditionValue['kind'])}>
          <option value="diff-lines">the task's diff — changed lines</option>
          <option value="diff-files">the task's diff — changed files</option>
          <option value="paths-changed">which paths changed (glob)</option>
          <option value="output">another node's output</option>
          <option value="branch">the base branch</option>
        </select>
      </Field>
      {(condition.kind === 'diff-lines' || condition.kind === 'diff-files') && (
        <div className="grid grid-cols-[5rem_1fr] gap-2">
          <select className="w-full rounded-md border border-input bg-card px-2 py-1 text-label shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50" aria-label="operator" value={condition.op} onChange={(e) => onChange({ ...condition, op: e.target.value as (typeof numericOps)[number] })}>
            {numericOps.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
          <Input type="number" min={0} aria-label="threshold" value={condition.value} onChange={(e) => onChange({ ...condition, value: Math.max(0, Number(e.target.value) || 0) })} className="h-8" />
        </div>
      )}
      {condition.kind === 'paths-changed' && (
        <Field label="glob — * within a folder, ** across folders">
          <Input value={condition.glob} onChange={(e) => onChange({ ...condition, glob: e.target.value })} className="h-8 font-mono text-meta" />
        </Field>
      )}
      {condition.kind === 'output' && (
        <>
          <Field label="output — <node>.<field>">
            <Input value={condition.ref} onChange={(e) => onChange({ ...condition, ref: e.target.value.trim() })} className="h-8 font-mono text-meta" />
          </Field>
          <div className="grid grid-cols-[7rem_1fr] gap-2">
            <select className="w-full rounded-md border border-input bg-card px-2 py-1 text-label shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50" aria-label="operator" value={condition.op} onChange={(e) => onChange({ ...condition, op: e.target.value as (typeof outputOps)[number] })}>
              {outputOps.map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </select>
            <Input aria-label="value" value={String(condition.value)} onChange={(e) => onChange({ ...condition, value: e.target.value })} className="h-8" />
          </div>
        </>
      )}
      {condition.kind === 'branch' && (
        <div className="grid grid-cols-[7rem_1fr] gap-2">
          <select className="w-full rounded-md border border-input bg-card px-2 py-1 text-label shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50" aria-label="operator" value={condition.op} onChange={(e) => onChange({ ...condition, op: e.target.value as 'equals' | 'matches' })}>
            <option value="equals">equals</option>
            <option value="matches">matches glob</option>
          </select>
          <Input aria-label="branch" value={condition.value} onChange={(e) => onChange({ ...condition, value: e.target.value })} className="h-8 font-mono text-meta" />
        </div>
      )}
      <p className="text-meta text-muted-foreground">Leaves by true or false. Diff and paths are this task's own changes vs its base.</p>
    </>
  )
}
