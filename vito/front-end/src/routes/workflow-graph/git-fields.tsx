import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'

import { Field, ListField, MinutesField } from './fields'
import { type FieldProps } from './field-props'
import { TONE } from './graph-node'
import { IntegerStepper } from '@/components/integer-stepper'

export function GitFields({ node, set }: FieldProps) {
  return (
    <>
      {node.type === 'git.commit' && (
        <Field label="commit message — commits everything in the worktree">
          <Input value={node.message} onChange={(e) => set({ message: e.target.value })} className="h-8" />
        </Field>
      )}

      {node.type === 'github.draft-pr' && (
        <Field label="title — optional, defaults to the task title">
          <Input value={node.title ?? ''} onChange={(e) => set({ title: e.target.value })} className="h-8" />
        </Field>
      )}

      {node.type === 'github.pr-comment' && (
        <Field label="comment body">
          <Textarea value={node.body} rows={3} onChange={(e) => set({ body: e.target.value })} />
        </Field>
      )}

      {node.type === 'github.wait-ci' && (
        <>
          <MinutesField label="timeout (minutes) — required" value={node.timeoutMs} onChange={(ms) => set({ timeoutMs: ms ?? 60 * 60_000 })} />
          <div className="block">
            <span className="mb-1 block text-label text-muted-foreground">poll every (seconds)</span>
            <IntegerStepper aria-label="poll every (seconds)" value={Math.round(node.pollMs / 1000)} min={10} max={86_400} className="w-full" onCommit={(seconds) => set({ pollMs: (seconds ?? 60) * 1000 })} />
          </div>
        </>
      )}

      {node.type === 'git.push' && (
        <p className="text-label text-muted-foreground">Commits anything pending, then pushes the task branch to origin.</p>
      )}

      {node.type === 'git.sync-base' && (
        <p className="text-label text-muted-foreground">
          Merges the latest base branch into the task. On a conflict the merge is left in progress and the node leaves by{' '}
          <span className="text-conflict">conflict</span> — wire it to an agent to resolve it;{' '}
          <code>{`{{nodes.${node.id}.conflicts}}`}</code> lists the files.
        </p>
      )}

      {node.type === 'github.pr-update' && (
        <>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={node.ready ?? false} onChange={(e) => set({ ready: e.target.checked || undefined })} />
            <span>mark ready for review</span>
          </label>
          <ListField label="add labels — comma-separated" value={node.addLabels} onChange={(addLabels) => set({ addLabels })} />
          <ListField label="request reviewers — comma-separated logins" value={node.reviewers} onChange={(reviewers) => set({ reviewers })} />
        </>
      )}

      {node.type === 'github.issue-comment' && (
        <>
          <div className="block">
            <span className="mb-1 block text-label text-muted-foreground">issue number — empty = the task's own issue</span>
            <IntegerStepper aria-label="issue number" value={node.issue ?? null} min={1} max={1_000_000_000} allowEmpty placeholder="task's issue" className="w-full" onCommit={(issue) => set({ issue: issue ?? undefined })} />
          </div>
          <Field label="comment">
            <Textarea value={node.body} rows={3} onChange={(e) => set({ body: e.target.value })} />
          </Field>
        </>
      )}

      {node.type === 'notify.webhook' && (
        <>
          <Field label="URL (http/https)">
            <Input value={node.url} onChange={(e) => set({ url: e.target.value })} className="h-8 font-mono text-meta" />
          </Field>
          <Field label="message — sent as JSON text">
            <Textarea value={node.body ?? ''} rows={3} onChange={(e) => set({ body: e.target.value })} />
          </Field>
          <p className="text-label text-muted-foreground">
            Only runs when the server has <code>CEZ_WORKFLOW_WEBHOOKS=1</code>; otherwise it leaves by failed.
          </p>
        </>
      )}
    </>
  )
}
