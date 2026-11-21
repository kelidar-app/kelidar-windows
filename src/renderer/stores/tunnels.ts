import { create } from 'zustand'
import type { ErrorCode } from '@shared/errors'
import type { TunnelSaveRequest, TunnelView } from '@shared/tunnels'
import { api } from '@renderer/lib/api'

type Result<T> = { ok: true; data: T } | { ok: false; code: ErrorCode }

/** The form's subject: a new tunnel (maybe for a host), or one to edit. */
export type TunnelForm =
  { mode: 'closed' } | { mode: 'new'; hostId?: string } | { mode: 'edit'; tunnel: TunnelView }

interface TunnelsState {
  tunnels: TunnelView[]
  loaded: boolean
  error: ErrorCode | null
  form: TunnelForm
  load: () => Promise<void>
  apply: (view: TunnelView) => void
  save: (request: TunnelSaveRequest) => Promise<Result<TunnelView>>
  remove: (id: string) => Promise<Result<undefined>>
  /** Turns a tunnel on or off. */
  toggle: (id: string, on: boolean) => Promise<void>
  openForm: (form: TunnelForm) => void
  closeForm: () => void
}

export const useTunnelsStore = create<TunnelsState>()((set, get) => ({
  tunnels: [],
  loaded: false,
  error: null,
  form: { mode: 'closed' },
  load: async () => {
    const result = await api.invoke('tunnels:list')
    if (result.ok) set({ tunnels: result.data, loaded: true, error: null })
    else set({ loaded: true, error: result.error.code })
  },
  apply: (view) => {
    set((state) => {
      const index = state.tunnels.findIndex((item) => item.id === view.id)
      if (index < 0) return { tunnels: [...state.tunnels, view] }
      const tunnels = [...state.tunnels]
      tunnels[index] = view
      return { tunnels }
    })
  },
  save: async (request) => {
    const result = await api.invoke('tunnels:save', request)
    if (!result.ok) return { ok: false, code: result.error.code }
    get().apply(result.data)
    await get().load()
    return { ok: true, data: result.data }
  },
  remove: async (id) => {
    const result = await api.invoke('tunnels:delete', { id })
    if (!result.ok) return { ok: false, code: result.error.code }
    set((state) => ({ tunnels: state.tunnels.filter((item) => item.id !== id) }))
    return { ok: true, data: undefined }
  },
  toggle: async (id, on) => {
    const result = await api.invoke(on ? 'tunnels:start' : 'tunnels:stop', { id })
    if (result.ok) get().apply(result.data)
    else set({ error: result.error.code })
  },
  openForm: (form) => {
    set({ form })
  },
  closeForm: () => {
    set({ form: { mode: 'closed' } })
  },
}))

/** Call once at startup: live state from main. */
export function subscribeToTunnels(): () => void {
  void useTunnelsStore.getState().load()
  return api.on('tunnel:state', (view) => {
    useTunnelsStore.getState().apply(view)
  })
}
