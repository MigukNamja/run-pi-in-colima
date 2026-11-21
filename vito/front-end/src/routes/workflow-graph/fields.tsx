import { type ReactNode } from 'react'

import { useSkills, useWorkflows } from '@/api/queries'
import { Input } from '@/components/ui/input'

/** The agent's skill: a pick from the repo's skills, keeping any name the list does not know
 *  (a team skill not cached yet, or a file workflow from another repo) instead of erasing it. */
export function SkillField({ value, onChange }: { value: string | undefined; onChange: (skill: string | undefined) => void }) {
  const skills = useSkills()
  const names = (skills.data ?? []).map((s) => s.name)
  const known = value === undefined || names.includes(value)
  return (
    <Field label="skill">
      <select
        className="w-full rounded-md border border-input bg-card px-2 py-1 text-label shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value || undefined)}
      >
        <option value="">no skill</option>
        {!known && <option value={value}>{value} (not in this repo)</option>}
        {names.map((n) => (
          <option key={n} value={n}>
            {n}
          </option>
        ))}
      </select>
    </Field>
  )
}

/** A comma-separated list edited as text, committed on blur. */
export function ListField({ label, value, onChange }: { label: string; value: string[] | undefined; onChange: (v: string[] | undefined) => void }) {
  return (
    <Field label={label}>
      <Input
        defaultValue={value?.join(', ') ?? ''}
        onBlur={(e) => {
          const list = e.target.value.split(',').map((v) => v.trim()).filter(Boolean)
          onChange(list.length ? list : undefined)
        }}
        className="h-8"
      />
    </Field>
  )
}

/** A saved workflow picked by name — the catalog the task composer offers. */
export function WorkflowSelect({
  label,
  value,
  optional,
  onChange,
}: {
  label: string
  value: string | undefined
  optional?: boolean
  onChange: (name: string | undefined) => void
}) {
  const workflows = useWorkflows()
  const names = (workflows.data?.workflows ?? []).map((w) => w.name)
  return (
    <select
      aria-label={label}
      className="w-full rounded-md border border-input bg-card px-2 py-1 text-label shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
      value={value ?? ''}
      onChange={(e) => onChange(e.target.value || undefined)}
    >
      {optional ? <option value="">one agent step</option> : null}
      {value && !names.includes(value) ? <option value={value}>{value} (not found)</option> : null}
      {names.map((n) => (
        <option key={n} value={n}>
          {n}
        </option>
      ))}
    </select>
  )
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-meta text-muted-foreground">{label}</span>
      {children}
    </label>
  )
}

/** A duration edited in minutes, stored in ms (min 1 minute — the server's floor). */
export function MinutesField({
  label,
  value,
  optional,
  onChange,
}: {
  label: string
  value: number | undefined
  optional?: boolean
  onChange: (ms: number | undefined) => void
}) {
  return (
    <Field label={label}>
      <Input
        type="number"
        min={1}
        value={value ? Math.round(value / 60_000) : ''}
        placeholder={optional ? 'no timeout' : undefined}
        onChange={(e) => {
          const minutes = Math.floor(Number(e.target.value))
          onChange(minutes >= 1 ? minutes * 60_000 : undefined)
        }}
        className="h-8"
      />
    </Field>
  )
}
