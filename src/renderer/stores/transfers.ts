import { create } from 'zustand'
import { FINISHED_TRANSFER_STATES, type TransferView } from '@shared/sftp'
import { api } from '@renderer/lib/api'

/** A transfer that took at least this long gets a Windows notification when it ends. */
export const LONG_TRANSFER_MS = 10_000

interface TransfersState {
  transfers: TransferView[]
  /** The transfers list in the files panel is open. */
  expanded: boolean
  load: () => Promise<void>
  apply: (view: TransferView) => void
  setExpanded: (expanded: boolean) => void
  cancel: (id: string) => void
  retry: (id: string) => void
  reveal: (id: string) => void
  clearFinished: () => void
}

export const useTransfersStore = create<TransfersState>()((set) => ({
  transfers: [],
  expanded: false,
  load: async () => {
    const result = await api.invoke('transfer:list')
    if (result.ok) set({ transfers: result.data })
  },
  apply: (view) => {
    set((state) => {
      const index = state.transfers.findIndex((item) => item.id === view.id)
      if (index < 0) return { transfers: [...state.transfers, view] }
      const transfers = [...state.transfers]
      transfers[index] = view
      return { transfers }
    })
  },
  setExpanded: (expanded) => {
    set({ expanded })
  },
  cancel: (id) => {
    void api.invoke('transfer:cancel', { id })
  },
  retry: (id) => {
    void api.invoke('transfer:retry', { id })
  },
  reveal: (id) => {
    void api.invoke('transfer:reveal', { id })
  },
  clearFinished: () => {
    set((state) => ({
      transfers: state.transfers.filter((item) => !FINISHED_TRANSFER_STATES.has(item.state)),
    }))
    void api.invoke('transfer:clear')
  },
}))

export function activeTransfers(transfers: readonly TransferView[]): TransferView[] {
  return transfers.filter((item) => !FINISHED_TRANSFER_STATES.has(item.state))
}

/**
 * Routes transfer:update into the store. `onFinished` runs once per finish
 * (to refresh a listing, or to notify after a long transfer).
 */
export function subscribeToTransfers(onFinished: (view: TransferView) => void): () => void {
  void useTransfersStore.getState().load()
  return api.on('transfer:update', (view) => {
    const before = useTransfersStore.getState().transfers.find((item) => item.id === view.id)
    useTransfersStore.getState().apply(view)
    const wasFinished = before !== undefined && FINISHED_TRANSFER_STATES.has(before.state)
    if (FINISHED_TRANSFER_STATES.has(view.state) && !wasFinished) onFinished(view)
  })
}
