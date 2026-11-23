import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  DownloadIcon,
  EllipsisIcon,
  LayoutGridIcon,
  PlayIcon,
  PlusIcon,
  SaveIcon,
  Settings2Icon,
  SquareIcon,
} from 'lucide-react'

import { type useWorkflows } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useNavigate } from '@/lib/project-router'
import { autoLayout } from '@/lib/workflow-graph'

import { TONE } from './graph-node'
import { type EditorState } from './use-editor-state'
import { type WorkflowMutations } from './use-workflow-mutations'
import { startSim } from './workflow-sim'

export function EditorHeader({
  state,
  mutations,
  routeName,
  workflows,
  canSave,
  savingOwnFile,
  shadowsBuiltIn,
}: {
  state: EditorState
  mutations: WorkflowMutations
  routeName: string | undefined
  workflows: ReturnType<typeof useWorkflows>
  canSave: boolean
  savingOwnFile: boolean
  shadowsBuiltIn: boolean
}) {
  const { name, dirty, issues, paletteOpen, sim, graph, workflowPanel, pendingFit, edit, setName, setDirty, setSelectedId, setWorkflowPanel, setAttach, setPaletteOpen, setSim, setConfirm } = state
  const { save, exportYaml } = mutations
  const navigate = useNavigate()
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border bg-background px-3">
      <select
        aria-label="Open workflow"
        className="h-8 max-w-44 rounded-md border border-transparent bg-transparent px-1.5 text-ui font-medium outline-none hover:border-border focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
        value={routeName ?? ''}
        onChange={(e) => {
          const to = e.target.value ? `/workflows/${encodeURIComponent(e.target.value)}` : '/workflows'
          if (dirty) setConfirm({ kind: 'discard', to })
          else void navigate(to)
        }}
      >
        <option value="">New workflow</option>
        <optgroup label="This repo">
          {workflows.data?.workflows
            .filter((w) => w.source === 'file')
            .map((w) => (
              <option key={w.name} value={w.name}>
                {w.name}
                {w.graph ? '' : ' (v1)'}
              </option>
            ))}
        </optgroup>
        <optgroup label="Built-in templates">
          {workflows.data?.workflows
            .filter((w) => w.source === 'built-in')
            .map((w) => (
              <option key={w.name} value={w.name}>
                {w.name}
              </option>
            ))}
        </optgroup>
      </select>
      <span className="text-muted-foreground/60">/</span>
      <Input
        aria-label="Workflow name"
        placeholder="name this workflow"
        value={name}
        onChange={(e) => {
          setName(e.target.value)
          setDirty(true)
        }}
        className="h-8 w-52 border-transparent bg-transparent text-ui shadow-none hover:border-border"
      />
      {dirty && <span className="size-1.5 rounded-full bg-primary" title="Unsaved changes" aria-label="Unsaved changes" />}
      <button
        type="button"
        className="flex items-center gap-1 rounded-md px-1.5 py-1 text-label hover:bg-accent"
        style={{ color: issues.length ? TONE.failure : 'var(--muted-foreground)' }}
        title={issues.join('\n') || 'The server validated this workflow'}
        onClick={() => {
          setSelectedId(null)
          setWorkflowPanel(true)
        }}
      >
        {issues.length ? <AlertTriangleIcon className="size-3.5" /> : <CheckCircle2Icon className="size-3.5" />}
        {issues.length ? `${issues.length} issue${issues.length > 1 ? 's' : ''}` : 'valid'}
      </button>
      <div className="ml-auto flex items-center gap-1">
        <Button
          size="sm"
          variant={paletteOpen ? 'primary' : 'ghost'}
          onClick={() => {
            setAttach(null)
            setPaletteOpen((o) => !o)
          }}
        >
          <PlusIcon /> Add node
        </Button>
        <Button
          size="sm"
          variant="ghost"
          title="Tidy up the layout"
          aria-label="Tidy up"
          onClick={() => {
            edit((g) => ({ ...g, layout: autoLayout(g) }))
            pendingFit.current = true
          }}
        >
          <LayoutGridIcon />
        </Button>
        <Button size="sm" variant={sim ? 'primary' : 'ghost'} onClick={() => setSim((s) => (s ? null : startSim(graph)))}>
          {sim ? <SquareIcon /> : <PlayIcon />} {sim ? 'Stop' : 'Simulate'}
        </Button>
        <Button
          size="sm"
          variant={workflowPanel ? 'primary' : 'ghost'}
          title="Workflow settings, YAML and import"
          aria-label="Workflow settings"
          onClick={() => {
            setSelectedId(null)
            setWorkflowPanel((o) => !o)
          }}
        >
          <Settings2Icon />
        </Button>
        <Button size="sm" variant="ghost" title="Export as a .yaml file" aria-label="Export YAML" onClick={exportYaml}>
          <DownloadIcon />
        </Button>
        <Button
          size="sm"
          variant="primary"
          disabled={!canSave}
          onClick={() => (shadowsBuiltIn ? setConfirm({ kind: 'shadow' }) : save.mutate(savingOwnFile))}
        >
          <SaveIcon /> Save
        </Button>
      </div>
    </header>
  )
}
