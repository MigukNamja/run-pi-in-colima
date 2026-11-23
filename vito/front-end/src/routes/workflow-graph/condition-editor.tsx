import { Input } from '@/components/ui/input'
import { type WorkflowGraphNode } from '@open-mercato/cezar-api-client'

import { Field, PickField } from './fields'
import { IntegerStepper } from '@/components/integer-stepper'
import { SelectItem } from '@/components/ui/select'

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
      <PickField label="look at" value={condition.kind} onChange={(kind) => kind && switchKind(kind as ConditionValue['kind'])}>
        <SelectItem value="diff-lines">the task's diff — changed lines</SelectItem>
        <SelectItem value="diff-files">the task's diff — changed files</SelectItem>
        <SelectItem value="paths-changed">which paths changed (glob)</SelectItem>
        <SelectItem value="output">another node's output</SelectItem>
        <SelectItem value="branch">the base branch</SelectItem>
      </PickField>
      {(condition.kind === 'diff-lines' || condition.kind === 'diff-files') && (
        <div className="grid grid-cols-[5rem_1fr] gap-2">
          <PickField label="operator" hideLabel value={condition.op} onChange={(op) => op && onChange({ ...condition, op: op as (typeof numericOps)[number] })}>
            {numericOps.map((o) => (
              <SelectItem key={o} value={o}>
                {o}
              </SelectItem>
            ))}
          </PickField>
          <IntegerStepper aria-label="threshold" value={condition.value} min={0} max={1_000_000} className="w-full" onCommit={(value) => onChange({ ...condition, value: value ?? 0 })} />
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
            <PickField label="operator" hideLabel value={condition.op} onChange={(op) => op && onChange({ ...condition, op: op as (typeof outputOps)[number] })}>
              {outputOps.map((o) => (
                <SelectItem key={o} value={o}>
                  {o}
                </SelectItem>
              ))}
            </PickField>
            <Input aria-label="value" value={String(condition.value)} onChange={(e) => onChange({ ...condition, value: e.target.value })} className="h-8" />
          </div>
        </>
      )}
      {condition.kind === 'branch' && (
        <div className="grid grid-cols-[7rem_1fr] gap-2">
          <PickField label="operator" hideLabel value={condition.op} onChange={(op) => op && onChange({ ...condition, op: op as 'equals' | 'matches' })}>
            <SelectItem value="equals">equals</SelectItem>
            <SelectItem value="matches">matches glob</SelectItem>
          </PickField>
          <Input aria-label="branch" value={condition.value} onChange={(e) => onChange({ ...condition, value: e.target.value })} className="h-8 font-mono text-meta" />
        </div>
      )}
      <p className="text-label text-muted-foreground">Leaves by true or false. Diff and paths are this task's own changes vs its base.</p>
    </>
  )
}
