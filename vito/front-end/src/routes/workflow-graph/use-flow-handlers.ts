import { applyNodeChanges, type Connection, type EdgeChange, type Node, type NodeChange } from '@xyflow/react'
import { useCallback } from 'react'

import { connect, disconnect, parseFrom, removeNode } from '@/lib/workflow-graph'

import { type FlowNodeData } from './editor-node'
import { type EditorState } from './use-editor-state'

export function useFlowHandlers(state: EditorState) {
  const { edit, setRfNodes, setGraph, setDirty, setSelectedId, setWorkflowPanel, setSelectedEdge } = state
  const applyNodeChange = useCallback(
    (c: NodeChange<Node<FlowNodeData>>) => {
      if (c.type === 'position' && c.position && !c.dragging) {
        const { id, position } = c
        setGraph((g) => ({ ...g, layout: { ...g.layout, [id]: position } }))
        setDirty(true)
      } else if (c.type === 'remove') {
        edit((g) => removeNode(g, c.id))
        setSelectedId((s) => (s === c.id ? null : s))
      } else if (c.type === 'select' && c.selected) {
        setSelectedId(c.id)
        setWorkflowPanel(false)
      } else if (c.type === 'select') setSelectedId((s) => (s === c.id ? null : s))
    },
    [edit],
  )

  const onNodesChange = useCallback(
    (changes: NodeChange<Node<FlowNodeData>>[]) => {
      setRfNodes((nds) => applyNodeChanges(changes, nds))
      for (const c of changes) applyNodeChange(c)
    },
    [applyNodeChange],
  )

  const onEdgesChange = useCallback(
    (changes: EdgeChange[]) => {
      for (const c of changes) {
        if (c.type === 'select') setSelectedEdge(c.selected ? c.id : null)
        if (c.type !== 'remove') continue
        const from = c.id.split('->')[0] ?? ''
        edit((g) => {
          const parsed = parseFrom(from, g.nodes)
          return parsed ? disconnect(g, parsed.node, parsed.port) : g
        })
        setSelectedEdge(null)
      }
    },
    [edit],
  )

  const onConnect = useCallback(
    (c: Connection) => {
      const { source, target, sourceHandle } = c
      if (!source || !target || !sourceHandle) return
      edit((g) => connect(g, source, sourceHandle, target))
    },
    [edit],
  )

  return { onNodesChange, onEdgesChange, onConnect }
}
