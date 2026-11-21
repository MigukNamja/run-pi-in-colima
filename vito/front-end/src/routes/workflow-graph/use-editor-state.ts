import { useCallback, useRef, useState } from 'react'
import { type Node } from '@xyflow/react'

import { useSkills } from '@/api/queries'
import { type WorkflowGraph } from '@open-mercato/cezar-api-client'
import { blankGraph } from '@/lib/workflow-graph'

import { type FlowNodeData } from './editor-node'
import { type SimState } from './workflow-sim'

export type Confirm =
  | { kind: 'overwrite' }
  | { kind: 'shadow' }
  | { kind: 'discard'; to: string }
  | { kind: 'delete'; name: string }
  | null

export function useEditorState() {
  const [graph, setGraph] = useState<WorkflowGraph>(blankGraph)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [dirty, setDirty] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [skillsWanted, setSkillsWanted] = useState(false)
  if (paletteOpen && !skillsWanted) setSkillsWanted(true)
  const skills = useSkills(skillsWanted)
  const [skillQuery, setSkillQuery] = useState('')
  /** The right panel: the selected node, the workflow's own settings, or nothing. */
  const [workflowPanel, setWorkflowPanel] = useState(false)
  const [sim, setSim] = useState<SimState | null>(null)
  const [issues, setIssues] = useState<string[]>([])
  const [validating, setValidating] = useState(false)
  const [importText, setImportText] = useState('')
  const [planText, setPlanText] = useState('')
  const [rfNodes, setRfNodes] = useState<Node<FlowNodeData>[]>([])
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null)
  /** Set by a port's `+`: the next node picked in the palette is placed after it and wired to it. */
  const [attach, setAttach] = useState<{ node: string; port: string } | null>(null)
  const startAttach = useCallback((node: string, port: string) => {
    setAttach({ node, port })
    setPaletteOpen(true)
    setSelectedId(null)
    setWorkflowPanel(false)
  }, [])
  const attachHandlers = useRef(new Map<string, (port: string) => void>())
  const attachFor = useCallback(
    (id: string) => {
      let fn = attachHandlers.current.get(id)
      if (!fn) {
        fn = (port: string) => startAttach(id, port)
        attachHandlers.current.set(id, fn)
      }
      return fn
    },
    [startAttach],
  )
  const loadedFor = useRef<string | null>(null)
  /** Fit the view once React Flow has MEASURED the nodes — fitting before that frames nothing. */
  const pendingFit = useRef(true)
  /** A pending confirmation: replace an existing file on save, or leave unsaved edits. */
  const [confirm, setConfirm] = useState<Confirm>(null)

  const edit = useCallback((fn: (g: WorkflowGraph) => WorkflowGraph) => {
    setGraph((g) => fn(g))
    setDirty(true)
    setSim(null)
  }, [])

  return {
    graph, setGraph, name, setName, description, setDescription, dirty, setDirty, selectedId, setSelectedId,
    paletteOpen, setPaletteOpen, skills, skillQuery, setSkillQuery, workflowPanel, setWorkflowPanel, sim, setSim,
    issues, setIssues, validating, setValidating, importText, setImportText, planText, setPlanText, rfNodes, setRfNodes,
    selectedEdge, setSelectedEdge, attach, setAttach, startAttach, attachFor, loadedFor, pendingFit, confirm, setConfirm, edit,
  }
}

export type EditorState = ReturnType<typeof useEditorState>
