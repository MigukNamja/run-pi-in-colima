import { describe, expect, it } from 'vitest'

import type { ToolStatus, UiToolItem } from '@open-mercato/cezar-api-client'

import {
  activeSubagent,
  collectSkills,
  collectSubagents,
  findSubagent,
  subagentActivityText,
  subagentChildren,
  subagentCounts,
} from './subagent-dock'
import type { ThreadEntry, ThreadTurn } from './thread-state'

/** A `Task` spawn in the shape the claude mapper emits (title precomputed by `toolDisplay`). */
const task = (id: string, status: ToolStatus, extra: Partial<UiToolItem> = {}): UiToolItem => ({
  kind: 'tool',
  id,
  name: 'Task',
  toolKind: 'task',
  title: `Task: review ${id}`,
  status,
  ...extra,
})

const childTool = (id: string, parentItemId: string, title: string): UiToolItem => ({
  kind: 'tool',
  id,
  name: 'Bash',
  toolKind: 'execute',
  title,
  status: 'completed',
  parentItemId,
})

const childText = (id: string, parentItemId: string, text: string): ThreadEntry => ({
  kind: 'message',
  id,
  role: 'assistant',
  text,
  parentItemId,
})

const turn = (id: string, items: ThreadEntry[]): ThreadTurn => ({ id, items })

describe('collectSubagents — which items become rows', () => {
  it('collects parent-less task items in stream order', () => {
    const agents = collectSubagents([turn('turn-1', [task('a', 'running'), task('b', 'running')])])
    expect(agents.map((agent) => agent.id)).toEqual(['a', 'b'])
    expect(agents[0]!.title).toBe('review a')
  })

  it('excludes nested task items — a sub-agent spawning its own sub-agent is not a dock row', () => {
    const agents = collectSubagents([
      turn('turn-1', [task('a', 'running'), task('nested', 'running', { parentItemId: 'a' })]),
    ])
    expect(agents.map((agent) => agent.id)).toEqual(['a'])
    expect(agents[0]!.toolCalls).toBe(1)
  })

  it('returns [] for a turn with no task items', () => {
    const read: UiToolItem = {
      kind: 'tool',
      id: 'r',
      name: 'Read',
      toolKind: 'read',
      title: 'Read /repo/a.ts',
      status: 'completed',
    }
    expect(collectSubagents([turn('turn-1', [read])])).toEqual([])
  })

  it('returns [] for no turns at all', () => {
    expect(collectSubagents([])).toEqual([])
  })

  it('anchors on the MOST RECENT turn holding task items', () => {
    const agents = collectSubagents([
      turn('turn-1', [task('old', 'completed')]),
      turn('turn-2', [task('new', 'running')]),
    ])
    expect(agents.map((agent) => agent.id)).toEqual(['new'])
  })
})

describe('collectSubagents — Q6 visibility', () => {
  it('hides a settled fan-out once a newer turn exists', () => {
    const agents = collectSubagents([
      turn('turn-1', [task('a', 'completed'), task('b', 'failed')]),
      turn('turn-2', [childText('m', 'nobody', 'a later assistant message')]),
    ])
    expect(agents).toEqual([])
  })

  it('keeps the dock through mid-run steering while any agent is unsettled', () => {
    const agents = collectSubagents([
      turn('turn-1', [task('a', 'completed'), task('b', 'running')]),
      turn('turn-2', []),
    ])
    expect(agents.map((agent) => agent.id)).toEqual(['a', 'b'])
  })

  it('keeps still-running agents from an earlier turn when a later turn spawns another', () => {
    const agents = collectSubagents([
      turn('turn-1', [task('a', 'running'), task('b', 'running')]),
      turn('turn-2', [task('c', 'running')]),
    ])
    expect(agents.map((agent) => agent.id)).toEqual(['a', 'b', 'c'])
    expect(subagentCounts(agents)).toEqual({ done: 0, total: 3 })
  })

  it('drops a fully SETTLED earlier fan-out once a later turn owns the dock', () => {
    const agents = collectSubagents([
      turn('turn-1', [task('a', 'completed')]),
      turn('turn-2', [task('c', 'running')]),
    ])
    expect(agents.map((agent) => agent.id)).toEqual(['c'])
  })

  it('keeps a carried-over agent visible AFTER it settles, so the odometer only grows', () => {
    const running = collectSubagents([
      turn('turn-1', [task('a', 'running'), task('b', 'running')]),
      turn('turn-2', [task('c', 'running')]),
    ])
    expect(subagentCounts(running)).toEqual({ done: 0, total: 3 })

    const oneDone = collectSubagents([
      turn('turn-1', [task('a', 'completed'), task('b', 'running')]),
      turn('turn-2', [task('c', 'running')]),
    ])
    expect(oneDone.map((agent) => agent.id)).toEqual(['a', 'b', 'c'])
    expect(subagentCounts(oneDone)).toEqual({ done: 1, total: 3 })
  })

  it('keeps a FAILED carried-over agent on the board rather than hiding the failure', () => {
    const agents = collectSubagents([
      turn('turn-1', [task('a', 'failed'), task('b', 'running')]),
      turn('turn-2', [task('c', 'running')]),
    ])
    expect(agents.map((agent) => agent.id)).toEqual(['a', 'b', 'c'])
    expect(subagentCounts(agents)).toEqual({ done: 0, total: 3 })
  })

  it('re-scopes to the current fan-out once the carried turn settles in full', () => {
    const partway = collectSubagents([
      turn('turn-1', [task('a', 'completed'), task('b', 'running')]),
      turn('turn-2', [task('c', 'running')]),
    ])
    expect(subagentCounts(partway)).toEqual({ done: 1, total: 3 })

    const settled = collectSubagents([
      turn('turn-1', [task('a', 'completed'), task('b', 'completed')]),
      turn('turn-2', [task('c', 'running')]),
    ])
    expect(settled.map((agent) => agent.id)).toEqual(['c'])
    expect(subagentCounts(settled)).toEqual({ done: 0, total: 1 })
  })

  it('does not resurrect a zombie from before the last finished fan-out', () => {
    const agents = collectSubagents([
      turn('turn-1', [task('zombie', 'running')]),
      turn('turn-2', [task('old', 'completed')]),
      turn('turn-3', [task('now', 'running')]),
    ])
    expect(agents.map((agent) => agent.id)).toEqual(['now'])
  })

  it('looks past a steering turn that carries no agents at all', () => {
    const agents = collectSubagents([
      turn('turn-1', [task('a', 'running')]),
      turn('turn-2', []),
      turn('turn-3', [task('b', 'running')]),
    ])
    expect(agents.map((agent) => agent.id)).toEqual(['a', 'b'])
  })

  it('still counts a carried-over agent’s children recorded in its ORIGINAL turn', () => {
    const agents = collectSubagents([
      turn('turn-1', [task('a', 'running'), childTool('c1', 'a', 'Ran npm test')]),
      turn('turn-2', [task('b', 'running')]),
    ])
    expect(agents.find((agent) => agent.id === 'a')!.toolCalls).toBe(1)
  })

  it('shows a fully settled fan-out while it is still the latest turn', () => {
    const agents = collectSubagents([turn('turn-1', [task('a', 'completed')])])
    expect(agents).toHaveLength(1)
  })
})

describe('collectSubagents — a terminal run', () => {
  it('marks agents left in flight as stalled instead of pretending they are live', () => {
    const turns = [turn('turn-1', [task('a', 'running'), task('b', 'completed')])]
    const [stalled, done] = collectSubagents(turns, true)
    expect(stalled!.stalled).toBe(true)
    expect(stalled!.status).toBe('running')
    expect(done!.stalled).toBeUndefined()
  })

  it('lets a stalled fan-out yield to the transcript once a newer turn exists', () => {
    const turns = [
      turn('turn-1', [task('a', 'running')]),
      turn('turn-2', [childText('m', 'nobody', 'later')]),
    ]
    expect(collectSubagents(turns)).toHaveLength(1)
    expect(collectSubagents(turns, true)).toEqual([])
  })

  it('never carries a stalled agent forward into a later fan-out', () => {
    const turns = [
      turn('turn-1', [task('a', 'running')]),
      turn('turn-2', [task('b', 'running')]),
    ]
    expect(collectSubagents(turns, true).map((agent) => agent.id)).toEqual(['b'])
  })

  it('reports the same stalled flag through findSubagent, so the sheet agrees with the row', () => {
    const turns = [turn('turn-1', [task('a', 'running')])]
    expect(findSubagent(turns, 'a', true)!.stalled).toBe(true)
    expect(findSubagent(turns, 'a', false)!.stalled).toBeUndefined()
  })
})

describe('collectSubagents — children', () => {
  it('counts tool children across LATER turns (the steering scenario)', () => {
    const agents = collectSubagents([
      turn('turn-1', [task('a', 'running'), childTool('c1', 'a', 'Ran npm test')]),
      turn('turn-2', [childTool('c2', 'a', 'Ran npm run build')]),
    ])
    expect(agents[0]!.toolCalls).toBe(2)
    expect(agents[0]!.activity).toBe('Ran npm run build')
  })

  it('ignores an orphaned parentItemId, exactly as the thread renders it top-level', () => {
    const agents = collectSubagents([
      turn('turn-1', [task('a', 'running'), childTool('c1', 'ghost', 'Ran npm test')]),
    ])
    expect(agents[0]!.toolCalls).toBe(0)
    expect(agents[0]!.activity).toBeUndefined()
  })

  it('never treats a self-referential parentItemId as its own child', () => {
    const selfRef: UiToolItem = {
      kind: 'tool',
      id: 'a',
      name: 'Task',
      toolKind: 'task',
      title: 'Task: review a',
      status: 'running',
    }
    const turns = [turn('turn-1', [selfRef, { ...selfRef, id: 'a', parentItemId: 'a' } as UiToolItem])]
    expect(subagentChildren(turns, 'a')).toEqual([])
  })

  it('excludes a sub-agent’s plan (TodoWrite) tool, matching what its Task card shows', () => {
    const plan: UiToolItem = {
      kind: 'tool',
      id: 'p1',
      name: 'TodoWrite',
      toolKind: 'plan',
      title: 'Task list',
      status: 'completed',
      parentItemId: 'a',
    }
    const turns = [turn('turn-1', [task('a', 'running'), childTool('c1', 'a', 'Ran npm test'), plan])]
    expect(collectSubagents(turns)[0]!.toolCalls).toBe(1)
    expect(collectSubagents(turns)[0]!.activity).toBe('Ran npm test')
    expect(subagentChildren(turns, 'a').map((c) => c.id)).toEqual(['c1'])
  })

  it('leaves activity undefined when the agent has no children yet', () => {
    const agents = collectSubagents([turn('turn-1', [task('a', 'running')])])
    expect(agents[0]!.activity).toBeUndefined()
  })
})

describe('collectSubagents — activity line', () => {
  it('uses a tool child title verbatim', () => {
    const agents = collectSubagents([
      turn('turn-1', [task('a', 'running'), childTool('c1', 'a', 'Ran npm test')]),
    ])
    expect(agents[0]!.activity).toBe('Ran npm test')
  })

  it('uses the LAST non-empty line of a text child', () => {
    const agents = collectSubagents([
      turn('turn-1', [task('a', 'running'), childText('c1', 'a', 'first line\nsecond line\n\n')]),
    ])
    expect(agents[0]!.activity).toBe('second line')
  })

  it('truncates a long line to a single ellipsised readout', () => {
    const long = 'x'.repeat(400)
    const agents = collectSubagents([
      turn('turn-1', [task('a', 'running'), childText('c1', 'a', long)]),
    ])
    expect(agents[0]!.activity).toHaveLength(120)
    expect(agents[0]!.activity!.endsWith('…')).toBe(true)
  })

  it('falls back to an older child when the newest one carries no line', () => {
    const agents = collectSubagents([
      turn('turn-1', [task('a', 'running'), childTool('c1', 'a', 'Ran npm test'), childText('c2', 'a', '   ')]),
    ])
    expect(agents[0]!.activity).toBe('Ran npm test')
  })
})

describe('collectSubagents — agentType', () => {
  it.each([
    ['subagent_type', 'code-reviewer'],
    ['subagentType', 'explorer'],
    ['agent', 'build'],
  ])('reads %s from the spawn input', (key, value) => {
    const agents = collectSubagents([
      turn('turn-1', [task('a', 'running', { input: { [key]: value } })]),
    ])
    expect(agents[0]!.agentType).toBe(value)
  })

  it('is undefined when the input carries no type (codex) or a non-string one', () => {
    expect(collectSubagents([turn('turn-1', [task('a', 'running')])])[0]!.agentType).toBeUndefined()
    expect(
      collectSubagents([turn('turn-1', [task('a', 'running', { input: { subagent_type: 42 } })])])[0]!.agentType,
    ).toBeUndefined()
    expect(
      collectSubagents([turn('turn-1', [task('a', 'running', { input: 'not-an-object' })])])[0]!.agentType,
    ).toBeUndefined()
  })
})

describe('subagentCounts', () => {
  it('counts completed over all agents', () => {
    const agents = collectSubagents([
      turn('turn-1', [task('a', 'completed'), task('b', 'running'), task('c', 'completed')]),
    ])
    expect(subagentCounts(agents)).toEqual({ done: 2, total: 3 })
  })

  it('keeps a failed agent in the denominator but never in the numerator', () => {
    const agents = collectSubagents([turn('turn-1', [task('a', 'completed'), task('b', 'failed')])])
    expect(subagentCounts(agents)).toEqual({ done: 1, total: 2 })
  })

  it('is 0/0 for no agents', () => {
    expect(subagentCounts([])).toEqual({ done: 0, total: 0 })
  })
})

describe('activeSubagent', () => {
  it('names the first still-working agent', () => {
    const agents = collectSubagents([
      turn('turn-1', [task('a', 'completed'), task('b', 'running'), task('c', 'pending')]),
    ])
    expect(activeSubagent(agents)!.id).toBe('b')
  })

  it('falls back to the first row when every agent settled', () => {
    const agents = collectSubagents([turn('turn-1', [task('a', 'completed'), task('b', 'completed')])])
    expect(activeSubagent(agents)!.id).toBe('a')
  })

  it('is undefined with no agents', () => {
    expect(activeSubagent([])).toBeUndefined()
  })

  it('reads a stalled agent the same way its own row does', () => {
    const agents = collectSubagents([turn('turn-1', [task('a', 'running')])], true)
    const active = activeSubagent(agents)!
    expect(active.id).toBe('a')
    expect(active.stalled).toBe(true)
    expect(subagentActivityText(active)).toBe('never finished')
  })

  it('prefers a real activity line over either placeholder', () => {
    expect(subagentActivityText({ id: 'a', title: 't', status: 'running', toolCalls: 1, activity: 'Ran npm test' })).toBe(
      'Ran npm test',
    )
    expect(subagentActivityText({ id: 'a', title: 't', status: 'running', toolCalls: 0 })).toBe('starting…')
  })
})

describe('findSubagent — the sheet outlives the dock', () => {
  it('still resolves an agent after the dock has yielded to the transcript', () => {
    const turns = [
      turn('turn-1', [task('a', 'completed'), childTool('c1', 'a', 'Ran npm test')]),
      turn('turn-2', [childText('m', 'nobody', 'a later assistant message')]),
    ]
    expect(collectSubagents(turns)).toEqual([])
    expect(findSubagent(turns, 'a')).toMatchObject({ id: 'a', status: 'completed', toolCalls: 1 })
  })

  it('reports the same summary the dock row shows while both are visible', () => {
    const turns = [
      turn('turn-1', [
        task('a', 'running', { input: { subagent_type: 'reviewer' } }),
        childTool('c1', 'a', 'Ran npm test'),
      ]),
    ]
    const [row] = collectSubagents(turns)
    const found = findSubagent(turns, 'a')!
    expect(found.id).toBe(row!.id)
    expect(found.title).toBe(row!.title)
    expect(found.status).toBe(row!.status)
    expect(found.toolCalls).toBe(row!.toolCalls)
    expect(found.agentType).toBe(row!.agentType)
    expect(found.activity).toBe(row!.activity)
    expect(found.activity).toBe('Ran npm test')
  })

  it('is undefined for an unknown id and for a NESTED task item', () => {
    const turns = [turn('turn-1', [task('a', 'running'), task('nested', 'running', { parentItemId: 'a' })])]
    expect(findSubagent(turns, 'ghost')).toBeUndefined()
    expect(findSubagent(turns, 'nested')).toBeUndefined()
  })
})

describe('subagentChildren', () => {
  it('returns one agent’s children in stream order, across later turns', () => {
    const turns = [
      turn('turn-1', [task('a', 'running'), task('b', 'running'), childTool('c1', 'a', 'Ran one')]),
      turn('turn-2', [childTool('c2', 'b', 'Ran other'), childTool('c3', 'a', 'Ran two')]),
    ]
    expect(subagentChildren(turns, 'a').map((child) => child.id)).toEqual(['c1', 'c3'])
    expect(subagentChildren(turns, 'b').map((child) => child.id)).toEqual(['c2'])
  })

  it('is empty for an unknown or childless parent', () => {
    const turns = [turn('turn-1', [task('a', 'running')])]
    expect(subagentChildren(turns, 'a')).toEqual([])
    expect(subagentChildren(turns, 'ghost')).toEqual([])
  })
})

/**
 * #1202 — a skill is not a sub-agent.
 *
 * `Skill` used to be mapped to `toolKind: 'task'` (#529, for the bot icon), so every skill
 * invocation became a dock row. Because a `Skill` call settles at once and adopts no children,
 * the dock read `Agents · 1/1 — starting…`: an agent simultaneously finished and not started,
 * pinned above the composer for a fan-out that never happened.
 */
describe('skills are not agents (#1202)', () => {
  const skill = (id: string, name: string, extra: Partial<UiToolItem> = {}): UiToolItem => ({
    kind: 'tool',
    id,
    name: 'Skill',
    toolKind: 'skill',
    title: `Skill: ${name}`,
    status: 'completed',
    ...extra,
  })

  it('collectSubagents ignores a skill — a skill-only turn docks nothing', () => {
    expect(collectSubagents([turn('turn-1', [skill('s', 'om-auto-create-pr')])])).toEqual([])
  })

  it('collectSubagents counts only the real agent when a turn has both', () => {
    const agents = collectSubagents([turn('turn-1', [skill('s', 'om-auto-create-pr'), task('a', 'running')])])
    expect(agents.map((agent) => agent.id)).toEqual(['a'])
    expect(subagentCounts(agents)).toEqual({ done: 0, total: 1 })
  })

  it('collectSkills names the run’s skills in stream order', () => {
    const skills = collectSkills([
      turn('turn-1', [skill('s1', 'om-auto-create-pr'), task('a', 'running')]),
      turn('turn-2', [skill('s2', 'om-code-review')]),
    ])
    expect(skills).toEqual([
      { id: 's1', name: 'om-auto-create-pr' },
      { id: 's2', name: 'om-code-review' },
    ])
  })

  it('collectSkills survives a turn-less thread and a skill-less run', () => {
    expect(collectSkills([])).toEqual([])
    expect(collectSkills([turn('turn-1', [task('a', 'running')])])).toEqual([])
  })

  it('collectSkills lists a re-invoked skill once, keeping its first position', () => {
    const skills = collectSkills([
      turn('turn-1', [skill('s1', 'om-auto-create-pr')]),
      turn('turn-2', [skill('s2', 'om-code-review'), skill('s3', 'om-auto-create-pr')]),
    ])
    expect(skills.map((entry) => entry.name)).toEqual(['om-auto-create-pr', 'om-code-review'])
    expect(skills[0]!.id).toBe('s1')
  })

  it('collectSkills drops a failed or declined invocation — it loaded no instructions', () => {
    const skills = collectSkills([
      turn('turn-1', [
        skill('s1', 'om-code-review', { status: 'failed' }),
        skill('s2', 'om-auto-qa-pr', { status: 'declined' }),
        skill('s3', 'om-auto-create-pr', { status: 'running' }),
      ]),
    ])
    expect(skills.map((entry) => entry.name)).toEqual(['om-auto-create-pr'])
  })

  it('collectSkills ignores a sub-agent’s own skill — that one is not governing the run', () => {
    const skills = collectSkills([
      turn('turn-1', [task('a', 'running'), skill('s', 'om-code-review', { parentItemId: 'a' })]),
    ])
    expect(skills).toEqual([])
  })

  it('collectSkills falls back to the whole title when it carries no skill name', () => {
    const bare: UiToolItem = { kind: 'tool', id: 's', name: 'Skill', toolKind: 'skill', title: 'Skill', status: 'completed' }
    expect(collectSkills([turn('turn-1', [bare])])).toEqual([{ id: 's', name: 'Skill' }])
  })
})
