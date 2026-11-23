import { type ReactNode } from 'react'

import { useSkills, useWorkflows } from '@/api/queries'
import { Input } from '@/components/ui/input'
import { IntegerStepper } from '@/components/integer-stepper'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

/** The agent's skill: a pick from the repo's skills, keeping any name the list does not know
 *  (a team skill not cached yet, or a file workflow from another repo) instead of erasing it. */
export function SkillField({ value, onChange }: { value: string | undefined; onChange: (skill: string | undefined) => void }) {
  const skills = useSkills()
  const names = (skills.data ?? []).map((s) => s.name)
  const known = value === undefined || names.includes(value)
  return (
    <PickField label="skill" value={value} onChange={onChange}>
      <SelectItem value={NONE}>no skill</SelectItem>
      {!known && value !== undefined ? <SelectItem value={value}>{value} (not in this repo)</SelectItem> : null}
      {names.map((n) => (
        <SelectItem key={n} value={n}>
          {n}
        </SelectItem>
      ))}
    </PickField>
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
    <PickField label={label} value={value} onChange={onChange}>
      {optional ? <SelectItem value={NONE}>one agent step</SelectItem> : null}
      {value && !names.includes(value) ? <SelectItem value={value}>{value} (not found)</SelectItem> : null}
      {names.map((n) => (
        <SelectItem key={n} value={n}>
          {n}
        </SelectItem>
      ))}
    </PickField>
  )
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-label text-muted-foreground">{label}</span>
      {children}
    </label>
  )
}

/** Radix refuses `''` as an item value, so "nothing picked" rides this sentinel. */
export const NONE = '__none__'

/**
 * The inspector's one select (Radix, never native — redesign 2026-11). `onChange` gets
 * `undefined` for the NONE row. The label is a span, not a `<label>`: the trigger carries its
 * own `aria-label`, so tests and readers address it by the same name.
 */
export function PickField({
  label,
  hideLabel = false,
  value,
  onChange,
  children,
}: {
  label: string
  hideLabel?: boolean
  value: string | undefined
  onChange: (value: string | undefined) => void
  children: ReactNode
}) {
  return (
    <div className="block">
      {hideLabel ? null : <span className="mb-1 block text-label text-muted-foreground">{label}</span>}
      <Select value={value ?? NONE} onValueChange={(next) => onChange(next === NONE ? undefined : next)}>
        <SelectTrigger size="sm" aria-label={label} className="w-full text-label">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>{children}</SelectContent>
      </Select>
    </div>
  )
}

/** A dollar budget: a decimal, so not the whole-number stepper — committed on blur, `0` clears it. */
export function BudgetField({ label, value, onChange }: { label: string; value: number | undefined; onChange: (usd: number | undefined) => void }) {
  return (
    <Field label={label}>
      <Input
        inputMode="decimal"
        defaultValue={value ?? ''}
        placeholder="none"
        onBlur={(e) => {
          const usd = Number(e.target.value)
          onChange(Number.isFinite(usd) && usd > 0 ? usd : undefined)
        }}
        className="h-8 tabular-nums"
      />
    </Field>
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
    <div className="block">
      <span className="mb-1 block text-label text-muted-foreground">{label}</span>
      <IntegerStepper
        aria-label={label}
        value={value ? Math.round(value / 60_000) : null}
        min={1}
        max={10_080}
        allowEmpty={optional}
        emptyStepFrom={optional ? 10 : undefined}
        placeholder={optional ? 'no timeout' : undefined}
        className="w-full"
        onCommit={(minutes) => onChange(minutes === null ? undefined : minutes * 60_000)}
      />
    </div>
  )
}
