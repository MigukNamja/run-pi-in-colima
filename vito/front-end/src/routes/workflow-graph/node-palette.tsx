import { type useWorkflowNodes } from '@/api/queries'
import { Input } from '@/components/ui/input'
import { type GraphNodeType } from '@/lib/workflow-graph'

import { DRAG_MIME } from './editor-constants'
import { FloatingPanel } from './floating-panel'
import { CATEGORY_ORDER, ICONS, TONE } from './graph-node'
import { type EditorState } from './use-editor-state'

export function NodePalette({
  state,
  nodes,
  addNode,
}: {
  state: EditorState
  nodes: NonNullable<ReturnType<typeof useWorkflowNodes>['data']>['nodes']
  addNode: (type: GraphNodeType, position?: { x: number; y: number }, skill?: string) => void
}) {
  const { attach, skills, skillQuery, setPaletteOpen, setAttach, setSkillQuery } = state
  return (
    <FloatingPanel
      side="left"
      label="Node palette"
      title={
        attach ? (
          <span>
            Add after <span className="text-muted-foreground">{attach.node}</span> →{' '}
            <span style={{ color: TONE.success }}>{attach.port}</span>
          </span>
        ) : (
          'Add a node'
        )
      }
      onClose={() => {
        setPaletteOpen(false)
        setAttach(null)
      }}
    >
      <div className="p-2">
        {CATEGORY_ORDER.map((cat) => {
          const entries = nodes.filter((n) => n.category === cat.id)
          if (!entries.length) return null
          return (
            <section key={cat.id} className="mb-3">
              <h2 className="px-1.5 pb-1 eyebrow text-muted-foreground">
                {cat.label}
              </h2>
              {entries.map((entry) => {
                const Icon = ICONS[entry.type]
                return (
                  <button
                    key={entry.type}
                    type="button"
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData(DRAG_MIME, entry.type)
                      e.dataTransfer.effectAllowed = 'move'
                    }}
                    onClick={() => addNode(entry.type)}
                    className="flex w-full cursor-grab items-center gap-2.5 rounded-lg px-1.5 py-1.5 text-left hover:bg-accent"
                    title={`${entry.description} — drag onto the canvas, or click to add`}
                  >
                    <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border bg-background">
                      <Icon className="size-4" style={{ color: cat.color }} strokeWidth={1.75} />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-label leading-tight font-medium">{entry.label}</span>
                      <span className="block truncate text-micro text-muted-foreground">{entry.description}</span>
                    </span>
                  </button>
                )
              })}
            </section>
          )
        })}
        <section className="mb-1">
          <h2 className="px-1.5 pb-1 eyebrow text-muted-foreground">Skills</h2>
          <Input
            aria-label="Search skills"
            placeholder="search skills…"
            value={skillQuery}
            onChange={(e) => setSkillQuery(e.target.value)}
            className="mb-1 h-7 text-label"
          />
          {skills.isPending ? (
            <p className="px-1.5 text-meta text-muted-foreground">Loading skills…</p>
          ) : (
            (skills.data ?? [])
              .filter((sk) => {
                const q = skillQuery.trim().toLowerCase()
                return !q || sk.name.toLowerCase().includes(q) || (sk.description ?? '').toLowerCase().includes(q)
              })
              .slice(0, 40)
              .map((sk) => (
                <button
                  key={`${sk.source}:${sk.name}`}
                  type="button"
                  onClick={() => addNode('agent', undefined, sk.name)}
                  className="flex w-full items-center gap-2.5 rounded-lg px-1.5 py-1 text-left hover:bg-accent"
                  title={sk.description ?? sk.name}
                >
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border bg-background text-meta text-muted-foreground">
                    /
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-label leading-tight">{sk.name}</span>
                    {sk.description ? (
                      <span className="block truncate text-micro text-muted-foreground">{sk.description}</span>
                    ) : null}
                  </span>
                </button>
              ))
          )}
        </section>
      </div>
    </FloatingPanel>
  )
}
