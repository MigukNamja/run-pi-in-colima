import * as React from 'react'
import { useHealth, useInitProjectGit, useProjects } from '@/api/queries'
import { useProjectScope } from '@/api/project-scope-context'
import { OnboardingDialog } from '@/components/onboarding-kit'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toaster'
import { Page, folderName } from '@/components/first-run-shared'
import { ProjectChoices } from '@/components/first-run-choices'

/**
 * The root of the project on screen. Health is workspace-level and always names the folder cezar
 * booted in, so a second registered folder has to be looked up in the registry by its scope id;
 * health is only the fallback for the boot project while the registry loads.
 */
function useScopedProjectRoot(): string | undefined {
  const { projectId } = useProjectScope()
  const projects = useProjects()
  const health = useHealth()
  const id = projectId ?? projects.data?.bootProject
  const entry = projects.data?.projects.find((project) => project.id === id)
  if (entry) return entry.root
  return projectId === null || projectId === health.data?.bootProject ? health.data?.repoRoot : undefined
}

export function PickProject() {
  const health = useHealth()
  const singleProject = health.data?.capabilities.singleProject === true
  const root = useScopedProjectRoot()
  const folder = root ? folderName(root) : 'This folder'
  const [initOpen, setInitOpen] = React.useState(false)
  return (
    <Page
      title="Pick a project"
      slot="pick-project"
      step="project"
      why="Tasks run inside a git repository, each in its own worktree."
      subtitle={
        <>
          <span className="font-mono">{folder}</span> isn’t a git repository.
          {}
          {singleProject ? null : (
            <>
              {' '}
              <button type="button" onClick={() => setInitOpen(true)} className="text-violet hover:underline">
                Initialize git here
              </button>
            </>
          )}
        </>
      }
    >
      {singleProject ? null : <ProjectChoices />}
      {initOpen ? <InitGitDialog folder={folder} onOpenChange={setInitOpen} /> : null}
    </Page>
  )
}

/** cezar runs the commands itself; the dialog only says which. */
function InitGitDialog({ folder, onOpenChange }: { folder: string; onOpenChange: (open: boolean) => void }) {
  const { projectId } = useProjectScope()
  const init = useInitProjectGit()
  const initialize = () => {
    if (init.isPending) return
    init.mutate(projectId ?? 'default', {
      onSuccess: () => {
        onOpenChange(false)
        toast(`Initialized git in ${folder}`)
      },
    })
  }
  return (
    <OnboardingDialog
      title={`Initialize git in ${folder}`}
      description="Git keeps a history of your files. cezar runs this for you and uploads nothing. node_modules and .env files stay out."
      onOpenChange={onOpenChange}
      onSubmit={initialize}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)} className="font-normal">
            Cancel
          </Button>
          <Button onClick={initialize} disabled={init.isPending} className="font-normal">
            {init.isPending ? 'Initializing…' : 'Initialize'}
          </Button>
        </>
      }
    >
      <pre className="rounded-lg border border-border bg-background px-3 py-2.5 font-mono text-xs leading-relaxed text-foreground">
        {'$ git init -b main\n$ git add -A\n$ git commit -m "Initial commit"'}
      </pre>
      {init.error ? (
        <p role="alert" className="mt-3 text-xs whitespace-pre-line text-danger">
          {init.error.message}
        </p>
      ) : null}
    </OnboardingDialog>
  )
}
