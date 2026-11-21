import { type WorkflowGraphNode } from '@open-mercato/cezar-api-client'
import { type GraphNodeType } from '@/lib/workflow-graph'

const OUTPUTS: Record<GraphNodeType, string[]> = {
  start: [],
  end: [],
  loop: ['iteration', 'max'],
  agent: ['summary', 'verdict', 'costUsd'],
  check: ['exitCode', 'output'],
  'gate.human': ['comment'],
  'ask-user': ['answer'],
  dispatch: ['runId', 'status', 'summary'],
  'git.commit': ['sha'],
  'github.draft-pr': ['url', 'number'],
  'github.wait-ci': ['status'],
  'github.pr-comment': [],
  fork: ['runIds'],
  join: ['succeeded', 'failed'],
  workflow: ['runId', 'status', 'summary'],
  if: ['result', 'value'],
  'git.push': [],
  'git.sync-base': ['conflicts'],
  'github.pr-update': [],
  'github.issue-comment': ['issue'],
  'notify.webhook': ['status'],
}

/** A node's template outputs — a fork's agent reports as a subtask (`runId`, `status`, `summary`). */
export function outputsOf(node: WorkflowGraphNode, branches?: ReadonlySet<string>): string[] {
  if (node.type === 'agent' && branches?.has(node.id)) return ['runId', 'status', 'summary']
  return OUTPUTS[node.type]
}
