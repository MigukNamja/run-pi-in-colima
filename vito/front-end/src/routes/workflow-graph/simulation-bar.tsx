import { CheckCircle2Icon, RotateCcwIcon } from 'lucide-react'
import { type Dispatch, type SetStateAction } from 'react'

import { Button } from '@/components/ui/button'
import { portsOf, portTone } from '@/lib/workflow-graph'
import { type WorkflowGraph, type WorkflowGraphNode } from '@open-mercato/cezar-api-client'

import { TONE } from './graph-node'
import { simStep, startSim, type SimState } from './workflow-sim'

export function SimulationBar({
  sim,
  graph,
  cursorNode,
  setSim,
}: {
  sim: SimState
  graph: WorkflowGraph
  cursorNode: WorkflowGraphNode | undefined
  setSim: Dispatch<SetStateAction<SimState | null>>
}) {
  return (
        <div className="absolute bottom-4 left-1/2 z-20 w-[min(520px,90%)] -translate-x-1/2 rounded-xl border border-border bg-card/95 p-3 shadow-xl backdrop-blur">
          {sim.finished || !cursorNode ? (
            <div className="flex items-center gap-2 text-ui">
              <CheckCircle2Icon className="size-4" style={{ color: sim.finished === 'failed' ? TONE.failure : TONE.success }} />
              Run ends <b>{sim.finished}</b> after {sim.taken.length} steps.
              <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setSim(startSim(graph))}>
                <RotateCcwIcon /> Restart
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-label text-muted-foreground">
                <b className="text-foreground">{cursorNode.name ?? cursorNode.id}</b> ends with
              </span>
              {(cursorNode.type === 'fork' ? ['done', 'failed'] : portsOf(cursorNode)).map((p) => (
                <Button
                  key={p}
                  size="sm"
                  variant="outline"
                  style={{ color: TONE[cursorNode.type === 'fork' ? (p === 'failed' ? 'failure' : 'success') : portTone(cursorNode, p)] }}
                  onClick={() => setSim((s) => (s ? simStep(graph, s, cursorNode.id, p) : s))}
                >
                  {cursorNode.type === 'fork' ? (p === 'done' ? 'all branches done' : 'a branch failed') : p}
                </Button>
              ))}
            </div>
          )}
        </div>
  )
}
