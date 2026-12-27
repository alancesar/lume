// The exclamation icon shown when the lamps of a group differ (Paper:
// MixedHint). A tap, the mouse over it or keyboard focus opens the tooltip; Esc,
// leaving it or a press anywhere else closes it.

import { CircleAlert } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { cn } from '@/lib/utils'

export function MixedHint({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    if (!open) return
    // Safari does not focus a tapped button, so there may be no blur to close it.
    const onPress = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation() // only the tooltip closes, not the sheet around it
      setOpen(false)
    }
    document.addEventListener('pointerdown', onPress)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('pointerdown', onPress)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  return (
    <span
      ref={root}
      className="relative size-4 shrink-0"
      onPointerEnter={(event) => {
        if (event.pointerType === 'mouse') setOpen(true)
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === 'mouse') setOpen(false)
      }}
    >
      <button
        type="button"
        // The whole text: a screen reader does not need the tooltip open.
        aria-label={text}
        onClick={() => setOpen(true)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        className={cn(
          'relative block size-4 rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
          // A larger touch target that stays clear of the slider below.
          'before:absolute before:-top-4 before:-right-1.5 before:-bottom-1.5 before:-left-4',
          open ? 'text-foreground' : 'text-muted',
        )}
      >
        <CircleAlert size={16} aria-hidden />
      </button>
      {open && (
        <span
          role="tooltip"
          className="absolute -right-6 bottom-[26px] z-10 w-56 rounded-[12px] bg-foreground px-3 py-2.5 text-left"
        >
          <span className="block text-caption leading-[18px] font-medium text-background">
            {text}
          </span>
          <svg
            aria-hidden
            width="14"
            height="7"
            viewBox="0 0 14 7"
            className="absolute right-[25px] -bottom-1.5 block fill-foreground"
          >
            <path d="M0 0h14L7 7z" />
          </svg>
        </span>
      )}
    </span>
  )
}
