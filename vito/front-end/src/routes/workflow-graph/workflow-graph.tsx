import '@xyflow/react/dist/style.css'

import { AlertTriangleIcon } from 'lucide-react'
import { Background, BackgroundVariant, Controls, ReactFlow, ReactFlowProvider, } from '@xyflow/react'
import { useParams } from 'react-router'

import { useWorkflowNodes, useWorkflows } from '@/api/queries'
import { CenteredState } from '@/components/centered-state'
import { updateNode, removeNode } from '@/lib/workflow-graph'

import { WorkflowsLoading } from '../workflows/workflows-loading'
import { ConfirmDialog } from './confirm-dialog'
import { nodeTypes } from './editor-node'
import { EditorHeader } from './editor-header'
import { FloatingPanel } from './floating-panel'
import { edgeTypes } from './graph-node'
import { Inspector } from './inspector'
import { NodePalette } from './node-palette'
import { SettingsPanel } from './settings-panel'
import { SimulationBar } from './simulation-bar'
import { useAddNode } from './use-add-node'
import { useEditorState } from './use-editor-state'
import { useEscapeKey } from './use-escape-key'
import { useFlowElements } from './use-flow-elements'
import { useFlowHandlers } from './use-flow-handlers'
import { useWorkflowLoad } from './use-workflow-load'
import { useWorkflowMutations } from './use-workflow-mutations'

export { FloatingPanel }
export { simStep, startSim, type SimState } from './workflow-sim'

/**
 * The workflow node editor (spec 2026-09-30-workflow-node-editor), at
 * /p/:projectId/workflows[/:name].
 *
 * Minimal by design: the top bar and the canvas are all that is always on screen. The node
 * palette and the inspector are floating panels that open when you add or edit something and
 * close again (✕, Escape, or a click on the empty canvas).
 *
 * State: one `WorkflowGraph` is the source of truth for the WORKFLOW. React Flow owns its own
 * node objects (positions, measured sizes, selection) through `applyNodeChanges`; the graph is
 * folded into them without dropping what React Flow measured, and a drag writes the layout back
 * only when it ends. Rebuilding every node object per drag frame is what made the canvas flicker —
 * a node without its `measured` size is hidden until React Flow measures it again.
 */

export function WorkflowGraphRoute() {
  return (
    <ReactFlowProvider>
      <WorkflowGraphEditor />
    </ReactFlowProvider>
  )
}

function WorkflowGraphEditor() {
  const { name: routeName } = useParams()
  const workflows = useWorkflows()
  const catalog = useWorkflowNodes()
  const state = useEditorState()
  const { graph, name, issues, validating, sim, selectedId, workflowPanel, paletteOpen, rfNodes, edit, setSelectedId, setWorkflowPanel, setPaletteOpen, setAttach, setSelectedEdge, setSim } = state

  const issueNodes = useWorkflowLoad(state, routeName, workflows)
  const rfEdges = useFlowElements(state, issueNodes)
  const { onNodesChange, onEdgesChange, onConnect } = useFlowHandlers(state)
  const { addNode, onDrop } = useAddNode(state)
  useEscapeKey(state)
  const mutations = useWorkflowMutations(state, routeName)

  if (catalog.isPending || (routeName && workflows.isPending)) return <WorkflowsLoading />
  if (catalog.isError) {
    return (
      <CenteredState
        icon={<AlertTriangleIcon />}
        tone="neutral"
        title="The node catalog did not load"
        subtitle={catalog.error instanceof Error ? catalog.error.message : 'Try again in a moment.'}
      />
    )
  }

  const selected = graph.nodes.find((n) => n.id === selectedId) ?? null
  const cursorNode = sim?.cursor ? graph.nodes.find((n) => n.id === sim.cursor) : undefined
  const canSave = name.trim().length > 0 && issues.length === 0 && !validating && !mutations.save.isPending
  const opened = routeName ? workflows.data?.workflows.find((w) => w.name === routeName) : undefined
  const savingOwnFile = opened?.source === 'file' && name.trim() === routeName
  const shadowsBuiltIn = Boolean(workflows.data?.workflows.some((w) => w.name === name.trim() && w.source === 'built-in'))

  return (
    <div data-route="workflows" className="flex h-full min-h-0 flex-col">
      <EditorHeader
        state={state}
        mutations={mutations}
        routeName={routeName}
        workflows={workflows}
        canSave={canSave}
        savingOwnFile={savingOwnFile}
        shadowsBuiltIn={shadowsBuiltIn}
      />

      <div className="relative min-h-0 flex-1" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
        <ReactFlow
          nodes={rfNodes}
          edges={rfEdges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onPaneClick={() => {
            setSelectedId(null)
            setSelectedEdge(null)
            setWorkflowPanel(false)
          }}
          nodesDraggable={!sim}
          nodesConnectable={!sim}
          deleteKeyCode={['Backspace', 'Delete']}
          fitView
          fitViewOptions={{ padding: 0.2, maxZoom: 1.2 }}
          minZoom={0.2}
          colorMode="system"
          proOptions={{ hideAttribution: true }}
        >
          <Background variant={BackgroundVariant.Dots} gap={20} size={1} />
          <Controls showInteractive={false} position="bottom-left" />
        </ReactFlow>
        {paletteOpen && <NodePalette state={state} nodes={catalog.data.nodes} addNode={addNode} />}

        {selected ? (
          <FloatingPanel
            side="right"
            label="Inspector"
            title={selected.name ?? selected.id}
            onClose={() => setSelectedId(null)}
          >
            <Inspector
              key={selected.id}
              node={selected}
              graph={graph}
              onGraphEdit={edit}
              onChange={(next) => {
                edit((g) => updateNode(g, selected.id, next))
                if (next.id !== selected.id) setSelectedId(next.id)
              }}
              onDelete={() => {
                edit((g) => removeNode(g, selected.id))
                setSelectedId(null)
              }}
            />
          </FloatingPanel>
        ) : workflowPanel ? (
          <SettingsPanel
            state={state}
            mutations={mutations}
            openedName={opened?.source === 'file' ? opened.name : undefined}
          />
        ) : null}

        {sim && <SimulationBar sim={sim} graph={graph} cursorNode={cursorNode} setSim={setSim} />}
      </div>

      <ConfirmDialog state={state} mutations={mutations} />
    </div>
  )
}
