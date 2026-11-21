import { create } from 'zustand'
import type { EditView } from '@shared/sftp'
import { api } from '@renderer/lib/api'

/** Files open in a local editor, as main reports them. */
interface EditsState {
  edits: EditView[]
  apply: (view: EditView) => void
  load: () => Promise<void>
}

export const useEditsStore = create<EditsState>()((set) => ({
  edits: [],
  apply: (view) => {
    set((state) => {
      if (view.state === 'closed')
        return { edits: state.edits.filter((item) => item.id !== view.id) }
      const index = state.edits.findIndex((item) => item.id === view.id)
      if (index < 0) return { edits: [...state.edits, view] }
      const edits = [...state.edits]
      edits[index] = view
      return { edits }
    })
  },
  load: async () => {
    const result = await api.invoke('edit:list')
    if (result.ok) set({ edits: result.data })
  },
}))

/** Call once at startup. */
export function subscribeToEdits(): () => void {
  void useEditsStore.getState().load()
  return api.on('edit:update', (view) => {
    useEditsStore.getState().apply(view)
  })
}
