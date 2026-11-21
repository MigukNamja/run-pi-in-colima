import { CircleDotIcon, GitPullRequestIcon } from 'lucide-react'
import type { GithubItem } from '@open-mercato/cezar-api-client'
import { CenteredState } from '@/components/centered-state'
import { HandToAgent } from './hand-to-agent'
import { GithubDetail } from './github-detail'
import type { useHandoffState } from './github-handoff-state'
import type { GithubView } from './github-route-hooks'

export function GithubDetailPane({
  selected,
  number,
  view,
  listPath,
  colors,
  changes,
  checksMap,
  handoff,
}: {
  selected: GithubItem | null
  number: number | null
  view: GithubView
  listPath: string
  colors: Record<string, string>
  changes: boolean
  checksMap: Record<string, GithubItem['checks']> | undefined
  handoff: ReturnType<typeof useHandoffState>
}) {
  return (
    <>
    {selected ? (
      <GithubDetail
        item={selected}
        listPath={listPath}
        colors={colors}
        changes={changes}
        checks={selected.kind === 'pr' ? checksMap?.[selected.number] ?? selected.checks : selected.checks}
      >
        <HandToAgent
          key={selected.url}
          item={selected}
          workflows={handoff.workflows.data?.workflows ?? []}
          skills={handoff.skillList}
          workflow={handoff.workflow}
          onWorkflowChange={handoff.setWorkflow}
          selectedSkills={handoff.selectedSkills}
          onSkillsChange={handoff.setSelectedSkills}
          engine={handoff.engine}
          onEngineChange={handoff.setEngine}
          queuedRunId={handoff.queued.get(selected.url) ?? null}
          onQueued={handoff.markQueued}
        />
      </GithubDetail>
    ) : (
      <CenteredState
        icon={view === 'issues' ? <CircleDotIcon /> : <GitPullRequestIcon />}
        tone="neutral"
        heading="h2"
        title={number === null ? 'Nothing selected' : 'Not found'}
        subtitle={
          number === null
            ? `No open ${view === 'issues' ? 'issues' : 'pull requests'} to show.`
            :
              `#${number} is not among the open ${view === 'issues' ? 'issues' : 'pull requests'}. Search for ${number} above to look it up on GitHub, closed and merged included.`
        }
      />
    )}
    </>
  )
}
