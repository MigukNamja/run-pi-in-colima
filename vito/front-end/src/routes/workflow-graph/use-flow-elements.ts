import { MarkerType, type Edge } from '@xyflow/react'
import { useEffect, useMemo } from 'react'

import {
  loopEdges,
  portsOf,
  portTone,
  targetOf,
} from '@/lib/workflow-graph'

import { backLanes, edgeStyle } from './graph-node'
import { type EditorState } from './use-editor-state'
import { type FlowNodeData } from './editor-node'
import { simStatus } from './workflow-sim'

export function useFlowElements(state: EditorState, issueNodes: ReadonlySet<string>) {
  const { graph, sim, selectedId, selectedEdge, attachFor, setRfNodes } = state
  const { nodes: graphNodes, edges: graphEdges } = graph
  useEffect(() => {
    setRfNodes((prev) =>
      graph.nodes.map((n) => {
        const old = prev.find((p) => p.id === n.id)
        const data: FlowNodeData = {
          node: n,
          wired: portsOf(n).filter((p) => targetOf(graph, n.id, p) !== undefined),
          issue: issueNodes.has(n.id),
          status: simStatus(sim, n.id),
          loopCount: sim?.loops.get(n.id),
          ...(sim ? {} : { onAddFromPort: attachFor(n.id) }),
        }
        const position = graph.layout?.[n.id] ?? old?.position ?? { x: 0, y: 0 }
        return old
          ? { ...old, position, data, selected: n.id === selectedId }
          : { id: n.id, type: 'graph', position, data, selected: n.id === selectedId }
      }),
    )
  }, [graph, issueNodes, sim, selectedId, attachFor])

  const loops = useMemo(() => loopEdges({ nodes: graphNodes, edges: graphEdges }), [graphNodes, graphEdges])
  const lanes = useMemo(() => backLanes(graph, loops), [graph, loops])
  const rfEdges: Edge[] = useMemo(
    () =>
      graph.nodes.flatMap((n) =>
        portsOf(n).flatMap((port) => {
          const to = targetOf(graph, n.id, port)
          if (!to) return []
          const tone = portTone(n, port)
          const back = loops.has(`${n.id}.${port}->${to}`)
          const leftward = (graph.layout?.[to]?.x ?? 0) <= (graph.layout?.[n.id]?.x ?? 0)
          const key = `${n.id}.${port}->${to}`
          const style = edgeStyle({
            tone,
            back,
            ...(sim ? { emphasis: sim.taken.includes(key) ? ('taken' as const) : ('dim' as const) } : {}),
          })
          return [
            {
              id: key,
              source: n.id,
              sourceHandle: port,
              target: to,
              type: back || leftward || lanes.has(key) ? 'lane' : 'default',
              ...(lanes.has(key) ? { data: { lane: lanes.get(key) } } : {}),
              selected: key === selectedEdge,
              style: key === selectedEdge ? { ...style, stroke: 'var(--primary)', strokeWidth: 2.5 } : style,
              markerEnd: { type: MarkerType.ArrowClosed, color: style.stroke, width: 14, height: 14 },
            },
          ]
        }),
      ),
    [graph, sim, selectedEdge, loops, lanes],
  )

  return rfEdges
}
