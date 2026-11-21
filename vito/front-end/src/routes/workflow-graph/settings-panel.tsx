import { AlertTriangleIcon, Trash2Icon } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { toast } from '@/components/ui/toaster'
import { writeClipboard } from '@/lib/clipboard'
import { graphYaml, unwiredPorts } from '@/lib/workflow-graph'

import { Field } from './fields'
import { FloatingPanel } from './floating-panel'
import { TONE } from './graph-node'
import { type EditorState } from './use-editor-state'
import { type WorkflowMutations } from './use-workflow-mutations'

export function SettingsPanel({
  state,
  mutations,
  openedName,
}: {
  state: EditorState
  mutations: WorkflowMutations
  openedName: string | undefined
}) {
  const { graph, name, description, issues, importText, planText, setWorkflowPanel, setDescription, setDirty, setImportText, setPlanText, setConfirm } = state
  const { importYaml, autoPlan, del } = mutations
  const unwired = unwiredPorts(graph)
  return (
      <FloatingPanel side="right" label="Workflow settings" title="Workflow" onClose={() => setWorkflowPanel(false)}>
        <div className="space-y-4 p-4 text-label">
          <Field label="description">
            <Textarea
              value={description}
              rows={3}
              onChange={(e) => {
                setDescription(e.target.value)
                setDirty(true)
              }}
            />
          </Field>
          {(issues.length > 0 || unwired.length > 0) && (
            <div className="space-y-1.5">
              {issues.map((i) => (
                <div key={i} className="flex gap-1.5 text-meta" style={{ color: TONE.failure }}>
                  <AlertTriangleIcon className="mt-0.5 size-3 shrink-0" />
                  {i}
                </div>
              ))}
              {unwired.length > 0 && (
                <div className="text-meta text-muted-foreground">Unwired — end the run: {unwired.join(', ')}</div>
              )}
            </div>
          )}
          <div>
            <div className="mb-1 flex items-center justify-between text-meta text-muted-foreground">
              <span>YAML</span>
              <button
                type="button"
                className="hover:text-foreground"
                onClick={() =>
                  void writeClipboard(graphYaml(name, description, graph)).catch(() =>
                    toast('Copy failed — select the YAML to copy it.', { tone: 'danger' }),
                  )
                }
              >
                Copy
              </button>
            </div>
            <pre className="max-h-64 overflow-auto rounded-md bg-muted/40 p-2 text-micro leading-relaxed">
              {graphYaml(name, description, graph)}
            </pre>
          </div>
          <Field label="import YAML (v1 or v2)">
            <Textarea
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              rows={4}
              className="font-mono text-meta"
              placeholder="paste a workflow file…"
            />
          </Field>
          <Button
            size="sm"
            variant="outline"
            disabled={!importText.trim() || importYaml.isPending}
            onClick={() => importYaml.mutate()}
          >
            Import
          </Button>
          <Field label="build from a description — replaces the canvas">
            <Textarea
              value={planText}
              onChange={(e) => setPlanText(e.target.value)}
              rows={3}
              placeholder="implement, run the tests, then review…"
            />
          </Field>
          <Button size="sm" variant="outline" disabled={!planText.trim() || autoPlan.isPending} onClick={() => autoPlan.mutate()}>
            {autoPlan.isPending ? 'Building…' : 'Build workflow'}
          </Button>
          {openedName !== undefined && (
            <div className="border-t border-border pt-3">
              <Button
                size="sm"
                variant="danger-ghost"
                disabled={del.isPending}
                onClick={() => setConfirm({ kind: 'delete', name: openedName })}
              >
                <Trash2Icon /> Delete workflow
              </Button>
            </div>
          )}
        </div>
      </FloatingPanel>
  )
}
