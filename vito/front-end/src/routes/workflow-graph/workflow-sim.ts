import { advance, advanceFork, type NodeRunState } from '@/lib/workflow-graph'
import { type WorkflowGraph } from '@open-mercato/cezar-api-client'

export interface SimState {
  cursor: string | null
  visited: string[]
  taken: string[]
  loops: Map<string, number>
  log: string[]
  finished?: 'success' | 'failed'
}

function applySim(s: SimState, r: ReturnType<typeof advance>): SimState {
  const taken = [...s.taken, ...r.transitions.filter((t) => t.to).map((t) => `${t.from}.${t.port}->${t.to}`)]
  const log = [...s.log, ...r.transitions.map((t) => `${t.from}.${t.port} → ${t.to ?? '(ends run)'}`)]
  const visited = [...s.visited, ...r.transitions.flatMap((t) => (t.to ? [t.to] : []))]
  if (r.kind === 'end') return { ...s, cursor: null, taken, log, visited, finished: r.status }
  return { ...s, cursor: r.node, taken, log, visited }
}

/** One simulated outcome. Pure — `advance` bumps loop counters in place, so it gets a copy:
 *  React may run a state updater twice (StrictMode), and a shared map would count twice. */
export function simStep(graph: WorkflowGraph, s: SimState, node: string, port: string): SimState {
  const loops = new Map(s.loops)
  const forked = graph.nodes.find((n) => n.id === node)?.type === 'fork'
  return applySim({ ...s, loops }, forked ? advanceFork(graph, node, port, loops) : advance(graph, node, port, loops))
}

export function startSim(graph: WorkflowGraph): SimState {
  const loops = new Map<string, number>()
  const start = graph.nodes.find((n) => n.type === 'start')
  const base: SimState = { cursor: null, visited: [], taken: [], loops, log: [] }
  if (!start) return { ...base, finished: 'failed', log: ['no start node'] }
  return applySim({ ...base, visited: [start.id] }, advance(graph, start.id, 'next', loops))
}

/** Simulation state of one node, in the live view's vocabulary. */
export function simStatus(sim: SimState | null, id: string): NodeRunState['status'] | undefined {
  if (!sim) return undefined
  if (sim.cursor === id) return 'running'
  return sim.visited.includes(id) ? 'reached' : 'pending'
}
