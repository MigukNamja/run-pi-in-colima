import { useNodesInitialized, useReactFlow } from '@xyflow/react'
import { useEffect, useMemo } from 'react'

import { validateWorkflowGraph } from '@/api/client'
import { type useWorkflows } from '@/api/queries'
import { toast } from '@/components/ui/toaster'
import { blankGraph, graphForWorkflow } from '@/lib/workflow-graph'

import { type EditorState } from './use-editor-state'

export function useWorkflowLoad(state: EditorState, routeName: string | undefined, workflows: ReturnType<typeof useWorkflows>) {
  const { graph, issues, rfNodes, loadedFor, pendingFit, setGraph, setName, setDescription, setDirty, setSelectedId, setSim, setIssues, setValidating } = state
  const flow = useReactFlow()
  const nodesInitialized = useNodesInitialized()
  useEffect(() => {
    const key = routeName ?? '(new)'
    if (loadedFor.current === key) return
    if (routeName && !workflows.data) return
    loadedFor.current = key
    const def = routeName ? workflows.data?.workflows.find((w) => w.name === routeName) : undefined
    setGraph(def ? graphForWorkflow(def) : blankGraph())
    setName(def ? (def.source === 'built-in' ? `${def.name}-copy` : def.name) : '')
    setDescription(def?.description ?? '')
    setDirty(false)
    setSelectedId(null)
    setSim(null)
    setIssues([])
    setValidating(true)
    if (routeName && !def) toast(`No workflow named “${routeName}” — starting a new one.`, { tone: 'danger' })
    pendingFit.current = true
  }, [routeName, workflows.data])

  useEffect(() => {
    if (!nodesInitialized || !pendingFit.current || rfNodes.length === 0) return
    pendingFit.current = false
    void flow.fitView({ padding: 0.2, maxZoom: 1.2 })
  }, [nodesInitialized, rfNodes, flow])
  const { nodes: graphNodes, edges: graphEdges } = graph
  useEffect(() => {
    setValidating(true)
    const t = setTimeout(() => {
      validateWorkflowGraph({ nodes: graphNodes, edges: graphEdges })
        .then((r) => setIssues(r.issues))
        .catch((err: unknown) => setIssues([err instanceof Error ? err.message : String(err)]))
        .finally(() => setValidating(false))
    }, 350)
    return () => clearTimeout(t)
  }, [graphNodes, graphEdges])

  const issueNodes = useMemo(() => {
    const ids = new Set<string>()
    for (const i of issues) for (const m of i.matchAll(/"([A-Za-z0-9_-]+)"/g)) ids.add(m[1] as string)
    return ids
  }, [issues])

  return issueNodes
}
