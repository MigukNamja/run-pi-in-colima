import { useReactFlow } from '@xyflow/react'
import { useCallback, type DragEvent } from 'react'

import { type WorkflowGraphNode } from '@open-mercato/cezar-api-client'
import { addFork, connect, freeSpot, LAYOUT_DY, newNode, portsOf, uniqueId, type GraphNodeType } from '@/lib/workflow-graph'

import { DRAG_MIME } from './editor-constants'
import { TILE, WIDE_WIDTH } from './graph-node'
import { type EditorState } from './use-editor-state'

export function useAddNode(state: EditorState) {
  const { graph, attach, edit, setAttach, setPaletteOpen, setWorkflowPanel, setSelectedId } = state
  const flow = useReactFlow()

  const addNode = useCallback(
    (type: GraphNodeType, position?: { x: number; y: number }, skill?: string) => {
      if (type === 'fork') {
        const source = attach ? graph.layout?.[attach.node] : undefined
        const spots = Object.values(graph.layout ?? {})
        const at =
          position ??
          (source
            ? { x: source.x + WIDE_WIDTH + 170, y: source.y }
            : { x: spots.length ? Math.min(...spots.map((p) => p.x)) : 0, y: spots.length ? Math.max(...spots.map((p) => p.y)) + LAYOUT_DY * 2 : 0 })
        const target = attach
        edit((g) => {
          const added = addFork(g, at)
          return target ? connect(added.graph, target.node, target.port, added.forkId) : added.graph
        })
        setAttach(null)
        setPaletteOpen(false)
        setWorkflowPanel(false)
        void flow.setCenter(at.x + 300, at.y + TILE / 2, { zoom: flow.getZoom(), duration: 250 })
        return
      }
      const base = newNode(type, graph.nodes.map((n) => n.id))
      const node: WorkflowGraphNode =
        skill && base.type === 'agent'
          ? { ...base, id: uniqueId(skill.replace(/[^A-Za-z0-9_-]/g, '-'), graph.nodes.map((n) => n.id)), name: skill, skill }
          : base
      if (attach && !position) {
        const source = graph.nodes.find((n) => n.id === attach.node)
        const from = graph.layout?.[attach.node]
        if (source && from) {
          const ports = portsOf(source)
          const index = Math.max(0, ports.indexOf(attach.port))
          const width = source.type === 'agent' || source.type === 'dispatch' ? WIDE_WIDTH : TILE
          const at = freeSpot(graph.layout, { x: from.x + width + 170, y: from.y + (index - (ports.length - 1) / 2) * 110 })
          const { node: sourceId, port } = attach
          edit((g) => connect({ ...g, nodes: [...g.nodes, node], layout: { ...g.layout, [node.id]: at } }, sourceId, port, node.id))
          setAttach(null)
          setPaletteOpen(false)
          setSelectedId(node.id)
          void flow.setCenter(at.x + TILE, at.y + TILE / 2, { zoom: flow.getZoom(), duration: 250 })
          return
        }
      }
      const spots = Object.values(graph.layout ?? {})
      const at = position ?? {
        x: spots.length ? Math.min(...spots.map((p) => p.x)) : 0,
        y: spots.length ? Math.max(...spots.map((p) => p.y)) + LAYOUT_DY : 0,
      }
      edit((g) => ({ ...g, nodes: [...g.nodes, node], layout: { ...g.layout, [node.id]: at } }))
      setSelectedId(node.id)
      setWorkflowPanel(false)
      if (!position) void flow.setCenter(at.x + TILE, at.y + TILE / 2, { zoom: flow.getZoom(), duration: 250 })
    },
    [attach, edit, flow, graph.nodes, graph.layout],
  )

  const onDrop = (event: DragEvent) => {
    const type = event.dataTransfer.getData(DRAG_MIME) as GraphNodeType
    if (!type) return
    event.preventDefault()
    const p = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY })
    const half = (type === 'agent' || type === 'dispatch' ? WIDE_WIDTH : TILE) / 2
    addNode(type, { x: p.x - half, y: p.y - TILE / 2 })
  }

  return { addNode, onDrop }
}
