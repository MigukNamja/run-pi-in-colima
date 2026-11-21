import { useMutation, useQueryClient } from '@tanstack/react-query'

import { ApiError, createWorkflow, deleteWorkflow, parseWorkflow, postPlan, saveWorkflowGraph } from '@/api/client'
import { queryKeys } from '@/api/queries'
import { toast } from '@/components/ui/toaster'
import { useNavigate } from '@/lib/project-router'
import { graphForWorkflow, graphYaml, graphYamlFilename, skillStackOfGraph, stepsFromPlan } from '@/lib/workflow-graph'

import { type EditorState } from './use-editor-state'

export function useWorkflowMutations(state: EditorState, routeName: string | undefined) {
  const { graph, name, description, importText, planText, loadedFor, pendingFit, edit, setDirty, setName, setDescription, setImportText, setPlanText, setConfirm } = state
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const save = useMutation({
    mutationFn: (overwrite: boolean) => {
      const head = { name: name.trim(), ...(description.trim() ? { description: description.trim() } : {}) }
      const stack = skillStackOfGraph(graph)
      return stack
        ? createWorkflow({ ...head, skills: stack, ...(overwrite ? { overwrite: true } : {}) })
        : saveWorkflowGraph({ ...head, graph, overwrite })
    },
    onSuccess: (res) => {
      setDirty(false)
      toast(`Saved ${res.path.split('/').pop() ?? res.path}`)
      void queryClient.invalidateQueries({ queryKey: queryKeys.workflows })
      if (res.name !== routeName) {
        loadedFor.current = res.name
        void navigate(`/workflows/${encodeURIComponent(res.name)}`)
      }
    },
    onError: (err, overwrite) => {
      if (!overwrite && err instanceof ApiError && err.exists) {
        setConfirm({ kind: 'overwrite' })
        return
      }
      toast(err instanceof Error ? err.message : String(err), { tone: 'danger' })
    },
  })

  const importYaml = useMutation({
    mutationFn: () => parseWorkflow(importText),
    onSuccess: (parsed) => {
      edit(() => graphForWorkflow(parsed))
      setName(parsed.name)
      setDescription(parsed.description ?? '')
      setImportText('')
      pendingFit.current = true
    },
    onError: (err) => toast(err instanceof Error ? err.message : String(err), { tone: 'danger' }),
  })

  const autoPlan = useMutation({
    mutationFn: () => postPlan(planText.trim()),
    onSuccess: (plan) => {
      edit(() => graphForWorkflow({ steps: stepsFromPlan(plan.steps) }))
      if (plan.name?.trim()) setName(plan.name.trim())
      setPlanText('')
      pendingFit.current = true
      toast(
        plan.fallback ? 'Planner unavailable — added a single step. Edit, then Save.' : 'Built a workflow — review, tweak, then Save.',
        plan.fallback ? { tone: 'danger' } : undefined,
      )
    },
    onError: (err) => toast(err instanceof Error ? err.message : String(err), { tone: 'danger' }),
  })

  const del = useMutation({
    mutationFn: (workflowName: string) => deleteWorkflow(workflowName),
    onSuccess: (_, workflowName) => {
      toast(`Deleted “${workflowName}”.`)
      setDirty(false)
      void queryClient.invalidateQueries({ queryKey: queryKeys.workflows })
      void navigate('/workflows')
    },
    onError: (err) => toast(err instanceof Error ? err.message : String(err), { tone: 'danger' }),
  })

  const exportYaml = () => {
    const url = URL.createObjectURL(new Blob([graphYaml(name, description, graph)], { type: 'application/yaml;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = graphYamlFilename(name)
    document.body.append(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return { save, importYaml, autoPlan, del, exportYaml }
}

export type WorkflowMutations = ReturnType<typeof useWorkflowMutations>
