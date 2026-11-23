import { useQueryClient } from '@tanstack/react-query'
import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { getGithubPrChanges } from '@/api/client'
import { useGithubPrChanges } from '@/api/queries'
import type { GithubItem } from '@open-mercato/cezar-api-client'
import { Diff, type DiffFileChange } from '@/components/diff'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toaster'
import { cn, isHttpUrl } from '@/lib/utils'
import { CheckIcon, ChevronDownIcon } from 'lucide-react'
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { IconTooltip } from '@/components/ui/icon-tooltip'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'

export function GithubPrChanges({ item }: { item: GithubItem }) {
  const queryClient = useQueryClient()
  const query = useGithubPrChanges(item.number)
  const [filter, setFilter] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const data = query.data
  const files = data?.available
    ? data.files.filter((file) => file.path.toLowerCase().includes(filter.toLowerCase()))
    : []
  const current = files.findIndex((file) => file.path === selected)
  useEffect(() => {
    if (files.length > 0 && !files.some((file) => file.path === selected)) setSelected(files[0]!.path)
  }, [data?.available ? data.headSha : '', filter])
  const refresh = async () => {
    const oldHead = data?.available ? data.headSha : null
    const next = await getGithubPrChanges(item.number, { refresh: true })
    queryClient.setQueryData(['github', 'pr-changes', item.number], next)
    if (next.available && oldHead && oldHead !== next.headSha) {
      setSelected(next.files[0]?.path ?? null)
      toast('The reviewed revision changed.')
    }
  }
  if (query.isPending) return <p aria-live="polite" className="mt-6 text-sm text-muted-foreground">Loading changed files…</p>
  if (query.isError || !data) return <p className="mt-6 text-sm text-danger">Changed files could not be loaded.</p>
  if (!data.available) return <p className="mt-6 text-sm text-muted-foreground">{data.reason}</p>
  const diffFiles: DiffFileChange[] = files.map((file) => ({
    path: file.path,
    ...(file.previousPath ? { oldPath: file.previousPath } : {}),
    status: file.status === 'removed' ? 'deleted' : file.status === 'changed' ? 'modified' : file.status,
    adds: file.additions,
    dels: file.deletions,
    binary: file.patchUnavailableReason === 'binary',
    patch: file.patch ?? '',
  }))
  const fallback = isHttpUrl(item.url) ? `${item.url}/files` : null
  const active = files.find((file) => file.path === selected)
  return (
    <section data-slot="gh-pr-changes" className="mt-5 min-w-0">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <strong>{data.files.length} changed files</strong>
        <span className="text-success">+{data.additions}</span>
        <span className="text-danger">−{data.deletions}</span>
        <IconTooltip label={data.headSha}>
          <span className="font-mono text-muted-foreground">head {data.headSha.slice(0, 8)}</span>
        </IconTooltip>
        <Button type="button" variant="outline" size="sm" className="ml-auto min-h-11" onClick={() => void refresh()}>Refresh</Button>
      </div>
      {data.truncated ? <p role="status" className="mt-3 rounded-md border border-warning/40 bg-warning/10 p-3 text-xs">{data.reason ?? 'This response is incomplete.'} {fallback ? <a href={fallback} target="_blank" rel="noopener noreferrer" className="underline">Open all files on GitHub</a> : null}</p> : null}
      <div className="mt-4 grid min-w-0 gap-4 lg:grid-cols-[240px_minmax(0,1fr)]">
        <aside className="min-w-0">
          <input aria-label="Filter changed files" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter files…" className="min-h-11 w-full rounded-md border border-input bg-background px-3 text-sm" />
          {}
          <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant="outline"
                data-slot="gh-file-picker"
                aria-label="Select changed file"
                className="mt-2 min-h-11 w-full justify-between font-normal lg:hidden"
              >
                <span className="min-w-0 truncate font-mono text-ui">{selected ?? 'Choose a file'}</span>
                <ChevronDownIcon aria-hidden="true" className="size-4 shrink-0 opacity-50" />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-[var(--radix-popover-trigger-width)] p-0">
              <Command>
                <CommandInput placeholder="Find a file…" />
                <CommandList className="max-h-[min(16rem,calc(var(--radix-popover-content-available-height)-3rem))]">
                  <CommandEmpty>No files.</CommandEmpty>
                  {files.map((file) => (
                    <CommandItem
                      key={file.path}
                      value={file.path}
                      onSelect={() => {
                        setSelected(file.path)
                        setPickerOpen(false)
                      }}
                      className="font-mono text-ui"
                    >
                      <span className="min-w-0 flex-1 truncate">{file.path}</span>
                      {selected === file.path ? <CheckIcon aria-hidden="true" className="size-3.5 shrink-0 text-violet" /> : null}
                    </CommandItem>
                  ))}
                </CommandList>
              </Command>
            </PopoverContent>
          </Popover>
          <ul className="mt-2 hidden max-h-[60vh] overflow-auto lg:block">
            {files.map((file) => <li key={file.path}><button type="button" onClick={() => setSelected(file.path)} className={cn('min-h-11 w-full truncate rounded px-2 text-left font-mono text-ui', selected === file.path && 'bg-muted font-medium')} title={file.path}>{file.status}
 · {file.path} <span className="text-success">+{file.additions}</span> <span className="text-danger">−{file.deletions}</span></button></li>)}
          </ul>
        </aside>
        <div className="min-w-0">
          <div className="mb-2 flex justify-end gap-1">
            <Button aria-label="Previous file" variant="outline" size="icon" className="min-h-11 min-w-11" disabled={current <= 0} onClick={() => setSelected(files[current - 1]?.path ?? null)}><ChevronLeftIcon /></Button>
            <Button aria-label="Next file" variant="outline" size="icon" className="min-h-11 min-w-11" disabled={current < 0 || current >= files.length - 1} onClick={() => setSelected(files[current + 1]?.path ?? null)}><ChevronRightIcon /></Button>
          </div>
          {files.length === 0 ? <p className="text-sm text-muted-foreground">No changed files match this filter.</p> : <>
            <Diff files={diffFiles.filter((file) => file.path === selected)} wrap className="min-w-0" />
            {active && !active.patch ? <p className="rounded-b border border-border p-3 text-xs text-muted-foreground">Patch unavailable: {active.patchUnavailableReason ?? 'not-provided'}.</p> : null}
          </>}
        </div>
      </div>
    </section>
  )
}
