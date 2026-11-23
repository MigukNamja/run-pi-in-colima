import { Textarea } from '@/components/ui/textarea'
import { setForkBranches } from '@/lib/workflow-graph'
import { type WorkflowGraph } from '@open-mercato/cezar-api-client'

import { ConditionEditor } from './condition-editor'
import { Field, PickField, WorkflowSelect } from './fields'
import { type FieldProps } from './field-props'
import { SelectItem } from '@/components/ui/select'

export function FlowFields({ node, set, onGraphEdit }: FieldProps & { onGraphEdit: (fn: (g: WorkflowGraph) => WorkflowGraph) => void }) {
  return (
    <>
      {node.type === 'fork' && (
        <>
          <PickField label="branches — one agent each, all at once" value={String(node.branches)} onChange={(count) => count && onGraphEdit((g) => setForkBranches(g, node.id, Number(count)))}>
            {[2, 3, 4].map((n) => (
              <SelectItem key={n} value={String(n)}>
                {n} agents
              </SelectItem>
            ))}
          </PickField>
          <p className="text-label text-muted-foreground">
            Each branch is the agent it is wired to: set its prompt, runner and budget there. They run as subtasks in
            their own worktrees (at most 4 at once) and meet at the join.
          </p>
        </>
      )}

      {node.type === 'join' && (
        <PickField label="wait for" value={node.wait} onChange={(wait) => wait && set({ wait })}>
          <SelectItem value="all">every branch (done only if all succeed)</SelectItem>
          <SelectItem value="any">the first to succeed (the rest are cancelled)</SelectItem>
        </PickField>
      )}

      {node.type === 'workflow' && (
        <>
          <WorkflowSelect label="workflow to run" value={node.workflow} onChange={(workflow) => set({ workflow: workflow ?? 'quick-task' })} />
          <Field label="task for it — {{task}}, {{nodes.<id>.<field>}}">
            <Textarea value={node.prompt ?? ''} placeholder="{{task}}" rows={3} className="font-mono text-meta" onChange={(e) => set({ prompt: e.target.value })} />
          </Field>
          <p className="text-label text-muted-foreground">Runs as a subtask in its own worktree; this node waits for it.</p>
        </>
      )}

      {node.type === 'if' && <ConditionEditor condition={node.condition} onChange={(condition) => set({ condition })} />}

      {node.type === 'end' && (
        <PickField label="run status" value={node.status} onChange={(status) => status && set({ status })}>
          <SelectItem value="success">success</SelectItem>
          <SelectItem value="failed">failed</SelectItem>
        </PickField>
      )}
    </>
  )
}
