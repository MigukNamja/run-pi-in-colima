import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSkills, useWorkflows } from '@/api/queries'
import type { GithubItem, UiState } from '@open-mercato/cezar-api-client'
import { useRememberedEnginePick } from '@/components/engine-pills'
import { orderSkillsByUsage } from '@/lib/skills'
import { readFollowupSelection, writeFollowupSelection } from './hand-to-agent-draft'

export function useHandoffState(skillUsage: UiState['skillUsage']) {
  const workflows = useWorkflows()
  const skills = useSkills()
  const [workflow, setWorkflow] = useState<string | null>(() => readFollowupSelection().workflow)
  const [selectedSkills, setSelectedSkills] = useState<readonly string[]>(
    () => readFollowupSelection().skills,
  )
  const [engine, setEngine] = useRememberedEnginePick()
  useEffect(() => {
    writeFollowupSelection({ workflow, skills: [...selectedSkills] })
  }, [workflow, selectedSkills])
  const workflowDefs = workflows.data?.workflows
  useEffect(() => {
    if (!workflowDefs) return
    if (workflow !== null && !workflowDefs.some((def) => def.name === workflow)) setWorkflow(null)
  }, [workflowDefs, workflow])
  const skillsData = skills.data
  const skillList = useMemo(
    () => orderSkillsByUsage(skillsData ?? [], skillUsage),
    [skillsData, skillUsage],
  )
  const [queued, setQueued] = useState<ReadonlyMap<string, string>>(new Map())
  const [swipeItem, setSwipeItem] = useState<GithubItem | null>(null)
  const [swipeOpen, setSwipeOpen] = useState(false)
  const openSwipeLaunch = useCallback((item: GithubItem) => {
    setSwipeItem(item)
    setSwipeOpen(true)
  }, [])
  const markQueued = useCallback(
    (url: string, runId: string) => setQueued((current) => new Map(current).set(url, runId)),
    [],
  )
  return {
    workflows,
    workflow,
    setWorkflow,
    selectedSkills,
    setSelectedSkills,
    engine,
    setEngine,
    skillList,
    queued,
    markQueued,
    swipeItem,
    swipeOpen,
    setSwipeOpen,
    openSwipeLaunch,
  }
}
