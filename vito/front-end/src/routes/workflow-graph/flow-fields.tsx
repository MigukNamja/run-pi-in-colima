import { Textarea } from '@/components/ui/textarea'
import { setForkBranches } from '@/lib/workflow-graph'
import { type WorkflowGraph } from '@open-mercato/cezar-api-client'

import { ConditionEditor } from './condition-editor'
import { Field, WorkflowSelect } from './fields'
import { type FieldProps } from './field-props'

export function FlowFields({ node, set, onGraphEdit }: FieldProps & { onGraphEdit: (fn: (g: WorkflowGraph) => WorkflowGraph) => void }) {
  return (
    <>
      {node.type === 'fork' && (
        <>
          <Field label="branches — one agent each, all at once">
            <select
              className="w-full rounded-md border border-input bg-card px-2 py-1 text-label shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
              value={node.branches}
              onChange={(e) => onGraphEdit((g) => setForkBranches(g, node.id, Number(e.target.value)))}
            >
              {[2, 3, 4].map((n) => (
                <option key={n} value={n}>
                  {n} agents
                </option>
              ))}
            </select>
          </Field>
          <p className="text-meta text-muted-foreground">
            Each branch is the agent it is wired to: set its prompt, runner and budget there. They run as subtasks in
            their own worktrees (at most 4 at once) and meet at the join.
          </p>
        </>
      )}

      {node.type === 'join' && (
        <Field label="wait for">
          <select
            className="w-full rounded-md border border-input bg-card px-2 py-1 text-label shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
            value={node.wait}
            onChange={(e) => set({ wait: e.target.value })}
          >
            <option value="all">every branch (done only if all succeed)</option>
            <option value="any">the first to succeed (the rest are cancelled)</option>
          </select>
        </Field>
      )}

      {node.type === 'workflow' && (
        <>
          <WorkflowSelect label="workflow to run" value={node.workflow} onChange={(workflow) => set({ workflow: workflow ?? 'quick-task' })} />
          <Field label="task for it — {{task}}, {{nodes.<id>.<field>}}">
            <Textarea value={node.prompt ?? ''} placeholder="{{task}}" rows={3} className="font-mono text-meta" onChange={(e) => set({ prompt: e.target.value })} />
          </Field>
          <p className="text-meta text-muted-foreground">Runs as a subtask in its own worktree; this node waits for it.</p>
        </>
      )}

      {node.type === 'if' && <ConditionEditor condition={node.condition} onChange={(condition) => set({ condition })} />}

      {node.type === 'end' && (
        <Field label="run status">
          <select className="w-full rounded-md border border-input bg-card px-2 py-1 text-label shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50" value={node.status} onChange={(e) => set({ status: e.target.value })}>
            <option value="success">success</option>
            <option value="failed">failed</option>
          </select>
        </Field>
      )}
    </>
  )
}
