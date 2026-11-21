import { useEffect } from 'react'

import { type EditorState } from './use-editor-state'

export function useEscapeKey(state: EditorState) {
  const { confirm, selectedId, workflowPanel, setSelectedId, setWorkflowPanel, setPaletteOpen, setAttach } = state
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || confirm) return
      if (e.target instanceof Element && e.target.closest('input, textarea, select')) return
      if (selectedId || workflowPanel) {
        setSelectedId(null)
        setWorkflowPanel(false)
      } else {
        setPaletteOpen(false)
        setAttach(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [confirm, selectedId, workflowPanel])
}
