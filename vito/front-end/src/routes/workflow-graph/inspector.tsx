import { Trash2Icon } from 'lucide-react'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { toast } from '@/components/ui/toaster'
import { type WorkflowGraph, type WorkflowGraphNode } from '@open-mercato/cezar-api-client'
import { forkBranchIds, portsOf, portTone, targetOf } from '@/lib/workflow-graph'

import { AgentFields } from './agent-fields'
import { Field } from './fields'
import { FlowFields } from './flow-fields'
import { TONE } from './graph-node'
import { GitFields } from './git-fields'
import { outputsOf } from './node-outputs'
import { TaskFields } from './task-fields'

export function Inspector({
  node,
  graph,
  onChange,
  onGraphEdit,
  onDelete,
}: {
  node: WorkflowGraphNode
  graph: WorkflowGraph
  onChange: (next: WorkflowGraphNode) => void
  /** Edits that reach past this node (a fork's branch count adds or drops agents). */
  onGraphEdit: (fn: (g: WorkflowGraph) => WorkflowGraph) => void
  onDelete: () => void
}) {
  const branches = forkBranchIds(graph)
  const isBranch = node.type === 'agent' && branches.has(node.id)
  const [draftId, setDraftId] = useState(node.id)
  const set = (patch: Record<string, unknown>) => {
    const next: Record<string, unknown> = { ...node, ...patch }
    for (const [k, v] of Object.entries(patch)) if (v === undefined || v === '') delete next[k]
    onChange(next as WorkflowGraphNode)
  }

  return (
    <div className="space-y-3 p-4 text-label">
      <div className="flex items-center justify-between">
        <span className="eyebrow text-muted-foreground">{node.type} node</span>
        <Button size="sm" variant="danger-ghost" onClick={onDelete} aria-label="Delete node">
          <Trash2Icon />
        </Button>
      </div>
      <Field label="id">
        <Input
          value={draftId}
          onChange={(e) => setDraftId(e.target.value)}
          onBlur={() => {
            const id = draftId.trim()
            if (!id || id === node.id) return setDraftId(node.id)
            if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id) || graph.nodes.some((n) => n.id === id)) {
              toast(`“${id}” is taken or not a valid id (letters, digits, - and _).`, { tone: 'danger' })
              return setDraftId(node.id)
            }
            onChange({ ...node, id })
          }}
          className="h-8"
        />
      </Field>
      <Field label="name">
        <Input value={node.name ?? ''} onChange={(e) => set({ name: e.target.value })} className="h-8" />
      </Field>

      <AgentFields node={node} set={set} graph={graph} isBranch={isBranch} />
      <TaskFields node={node} set={set} />
      <GitFields node={node} set={set} />
      <FlowFields node={node} set={set} onGraphEdit={onGraphEdit} />

      <div>
        <div className="mb-1 eyebrow text-muted-foreground">Output ports</div>
        {portsOf(node).map((p) => (
          <div key={p} className="flex justify-between py-0.5">
            <span style={{ color: TONE[portTone(node, p)] }}>{p}</span>
            <span className="text-muted-foreground">{targetOf(graph, node.id, p) ?? 'ends run'}</span>
          </div>
        ))}
      </div>
      {outputsOf(node, branches).length > 0 && (
        <div>
          <div className="mb-1 eyebrow text-muted-foreground">Outputs for templates</div>
          {outputsOf(node, branches).map((o) => (
            <code key={o} className="block text-meta">{`{{nodes.${node.id}.${o}}}`}</code>
          ))}
        </div>
      )}
    </div>
  )
}
