import { type Node, type NodeProps } from '@xyflow/react'

import { useWorkflows } from '@/api/queries'
import { type WorkflowGraphNode } from '@open-mercato/cezar-api-client'
import { type NodeRunState } from '@/lib/workflow-graph'

import { GraphNodeView, type InnerStep } from './graph-node'

export type FlowNodeData = {
  node: WorkflowGraphNode
  wired: string[]
  issue: boolean
  status?: NodeRunState['status']
  loopCount?: number
  onAddFromPort?: (port: string) => void
}

export function EditorNode({ data, selected }: NodeProps<Node<FlowNodeData>>) {
  const inner = useSubflowSteps(data.node)
  return (
    <GraphNodeView
      inner={inner}
      node={data.node}
      wired={data.wired}
      selected={selected}
      issue={data.issue}
      status={data.status}
      loopCount={data.loopCount}
      onAddFromPort={data.onAddFromPort}
    />
  )
}

export const nodeTypes = { graph: EditorNode }

/** A sub-workflow node's steps, read from the catalog, so the card says what it will run. */
function useSubflowSteps(node: WorkflowGraphNode): InnerStep[] | undefined {
  const workflows = useWorkflows({ enabled: node.type === 'workflow' })
  if (node.type !== 'workflow') return undefined
  const def = workflows.data?.workflows.find((w) => w.name === node.workflow)
  if (!def) return undefined
  const steps = def.graph
    ? def.graph.nodes
        .filter((n) => n.type !== 'start' && n.type !== 'end' && n.type !== 'loop' && n.type !== 'join')
        .map((n) => ({ id: n.id, name: n.name ?? n.id }))
    : def.steps.map((st) => ({ id: st.id, name: st.name ?? st.id }))
  return steps.length ? steps : undefined
}
