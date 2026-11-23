import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { IntegerStepper } from '@/components/integer-stepper'
import { useNavigate } from '@/lib/project-router'

import { type EditorState } from './use-editor-state'
import { type WorkflowMutations } from './use-workflow-mutations'

export function ConfirmDialog({ state, mutations }: { state: EditorState; mutations: WorkflowMutations }) {
  const { confirm, name, setConfirm, setDirty } = state
  const { save, del } = mutations
  const navigate = useNavigate()
  return (
    <AlertDialog open={confirm !== null} onOpenChange={(open) => !open && setConfirm(null)}>
      <AlertDialogContent data-slot="wg-confirm-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>
            {confirm?.kind === 'overwrite'
              ? `“${name.trim()}” already exists`
              : confirm?.kind === 'shadow'
                ? `Replace the built-in “${name.trim()}”?`
                : confirm?.kind === 'delete'
                  ? `Delete “${confirm.name}”?`
                  : 'Discard unsaved changes?'}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {confirm?.kind === 'overwrite'
              ? 'Saving replaces the existing workflow file — including a v1 file of the same name. There is no undo.'
              : confirm?.kind === 'shadow'
                ? 'A saved file with a built-in name takes its place for every task in this repository, including tasks that use the default. Rename it to keep the built-in; delete the file to bring it back.'
                : confirm?.kind === 'delete'
                  ? 'This removes the workflow file from the repository. Tasks already started with it keep running; there is no undo.'
                  : 'The edits on this canvas have not been saved.'}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep editing</AlertDialogCancel>
          <AlertDialogAction
            data-slot="wg-confirm-action"
            onClick={() => {
              if (confirm?.kind === 'overwrite') save.mutate(true)
              else if (confirm?.kind === 'shadow') save.mutate(false)
              else if (confirm?.kind === 'delete') del.mutate(confirm.name)
              else if (confirm?.kind === 'discard') {
                setDirty(false)
                void navigate(confirm.to)
              }
              setConfirm(null)
            }}
          >
            {confirm?.kind === 'overwrite'
              ? 'Overwrite'
              : confirm?.kind === 'shadow'
                ? 'Replace built-in'
                : confirm?.kind === 'delete'
                  ? 'Delete'
                  : 'Discard'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
