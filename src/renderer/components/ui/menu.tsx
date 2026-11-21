import type { LucideIcon } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { cn } from '@renderer/lib/cn'

export type MenuEntry =
  | {
      id: string
      label: string
      icon?: LucideIcon
      /** Shown at the end of the row, like "F2". */
      shortcut?: string
      disabled?: boolean
      danger?: boolean
      onSelect: () => void
    }
  | { id: string; separator: true }

/** Where to open: viewport coordinates (a context click), or under an element. */
export type MenuAnchor = { x: number; y: number } | { element: HTMLElement }

const MARGIN = 8

/**
 * A popup menu (context menu or a button's menu). Arrow keys, Home, End,
 * Enter and Esc work; a click outside, Tab or the window losing focus closes
 * it, and focus goes back to where it was.
 */
export function Menu({
  anchor,
  entries,
  label,
  onClose,
}: {
  anchor: MenuAnchor
  entries: readonly MenuEntry[]
  label: string
  onClose: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState<{ x: number; y: number } | null>(null)
  const returnFocus = useRef<Element | null>(document.activeElement)

  // Fit inside the window: flip up or toward the start when there is no room.
  useLayoutEffect(() => {
    const menu = ref.current
    if (menu === null) return
    const box = menu.getBoundingClientRect()
    let x: number
    let y: number
    if ('element' in anchor) {
      // Physical edges of the button: the menu lines up with its inline start.
      const { left: edgeX, right: farX, top, bottom } = anchor.element.getBoundingClientRect()
      const rtl = getComputedStyle(anchor.element).direction === 'rtl'
      x = rtl ? farX - box.width : edgeX
      y = bottom + 4
      if (y + box.height > window.innerHeight - MARGIN) y = top - box.height - 4
    } else {
      x = anchor.x
      y = anchor.y
      if (y + box.height > window.innerHeight - MARGIN) y = anchor.y - box.height
    }
    x = Math.min(Math.max(MARGIN, x), window.innerWidth - box.width - MARGIN)
    y = Math.min(Math.max(MARGIN, y), window.innerHeight - box.height - MARGIN)
    setPlace({ x, y })
  }, [anchor])

  // Once placed (a hidden element can't take focus): the first item.
  const placed = place !== null
  useEffect(() => {
    if (!placed) return
    ref.current
      ?.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])')
      ?.focus()
  }, [placed])

  useEffect(() => {
    const back = returnFocus.current
    const close = (): void => {
      onClose()
    }
    const onPointerDown = (event: PointerEvent): void => {
      if (!(event.target instanceof Node) || ref.current?.contains(event.target) !== true) close()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
      if (back instanceof HTMLElement && back.isConnected) back.focus()
    }
  }, [onClose])

  const items = (): HTMLElement[] => [
    ...(ref.current?.querySelectorAll<HTMLElement>(
      '[role="menuitem"]:not([aria-disabled="true"])',
    ) ?? []),
  ]

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const list = items()
    const index = list.indexOf(document.activeElement as HTMLElement)
    const move = (to: number): void => {
      event.preventDefault()
      list[(to + list.length) % list.length]?.focus()
    }
    if (event.key === 'ArrowDown') move(index + 1)
    else if (event.key === 'ArrowUp') move(index - 1)
    else if (event.key === 'Home') move(0)
    else if (event.key === 'End') move(list.length - 1)
    else if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
  }

  return (
    <div
      ref={ref}
      role="menu"
      aria-label={label}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => {
        event.preventDefault()
      }}
      style={{
        position: 'fixed',
        top: place?.y ?? 0,
        left: place?.x ?? 0,
        visibility: place === null ? 'hidden' : 'visible',
      }}
      className="z-50 min-w-48 rounded-md border border-border bg-card py-1 text-sm text-card-foreground shadow-lg"
    >
      {entries.map((entry) => {
        if ('separator' in entry) {
          return <div key={entry.id} role="separator" className="my-1 h-px bg-border" />
        }
        const Icon = entry.icon
        return (
          <div
            key={entry.id}
            role="menuitem"
            tabIndex={-1}
            aria-disabled={entry.disabled === true ? true : undefined}
            data-menu-item={entry.id}
            onClick={() => {
              if (entry.disabled === true) return
              onClose()
              entry.onSelect()
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' && event.key !== ' ') return
              event.preventDefault()
              if (entry.disabled === true) return
              onClose()
              entry.onSelect()
            }}
            className={cn(
              'flex cursor-default items-center gap-2 px-3 py-1.5 outline-none select-none focus:bg-muted',
              entry.disabled === true && 'opacity-50',
              entry.danger === true && 'text-destructive',
            )}
          >
            {Icon === undefined ? (
              <span aria-hidden className="size-4 shrink-0" />
            ) : (
              <Icon aria-hidden className="size-4 shrink-0" />
            )}
            <span className="flex-1 truncate">{entry.label}</span>
            {entry.shortcut !== undefined && (
              <span dir="ltr" className="ms-6 text-xs text-muted-foreground">
                {entry.shortcut}
              </span>
            )}
          </div>
        )
      })}
    </div>
  )
}
