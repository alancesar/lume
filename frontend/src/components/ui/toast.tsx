// Toasts on top of sonner, styled with the Paper tokens. Generic on purpose:
// the light commands use the error tone, the YAML editor both tones.

import { CircleAlert, CircleCheck } from 'lucide-react'
import type { CSSProperties } from 'react'
import { toast, Toaster } from 'sonner'

export interface ToastAction {
  label: string
  /** Return false to keep the toast open (e.g. the action was ignored). */
  onClick: () => boolean | void
}

export type ToastTone = 'error' | 'success'

export interface ErrorToastOptions {
  /** A stable id replaces the toast with the same id (e.g. one toast per lamp). */
  id?: string
  title: string
  message?: string
  action?: ToastAction
}

export interface ToastOptions extends ErrorToastOptions {
  /** error: CircleAlert in danger (default); success: CircleCheck in accent. */
  tone?: ToastTone
}

function ToastCard({ title, message, action, tone = 'error' }: ToastOptions) {
  const Icon = tone === 'success' ? CircleCheck : CircleAlert
  return (
    <div
      role="status"
      className="flex w-full items-center gap-3 rounded-lg border border-border bg-surface py-3 pr-2 pl-4 font-sans"
    >
      <Icon
        size={20}
        className={tone === 'success' ? 'shrink-0 text-accent' : 'shrink-0 text-danger'}
        aria-hidden
      />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="text-body leading-5 font-medium text-foreground">{title}</p>
        {message && <p className="text-caption leading-[18px] text-muted">{message}</p>}
      </div>
      {action && (
        <button
          type="button"
          onClick={action.onClick}
          className="h-11 shrink-0 rounded-pill px-3 text-caption font-semibold text-accent-text focus-visible:outline-2 focus-visible:outline-accent"
        >
          {action.label}
        </button>
      )}
    </div>
  )
}

// The toast shown now for each stable id. sonner drops a toast created with an id
// it is still dismissing (two frames plus the exit animation), and an answer on
// the LAN can be faster than that, so a dismissed id is never given to it again.
const current = new Map<string, string>()
let count = 0

/** Shows a toast; the action (if any) dismisses it unless it returns false. */
export function showToast({ id, title, message, action, tone }: ToastOptions): string | number {
  let options = {}
  let forget = () => {}
  if (id !== undefined) {
    const key = current.get(id) ?? `${id}#${++count}`
    current.set(id, key)
    forget = () => {
      if (current.get(id) === key) current.delete(id)
    }
    options = { id: key, onDismiss: forget, onAutoClose: forget }
  }
  return toast.custom(
    (toastId) => (
      <ToastCard
        tone={tone}
        title={title}
        message={message}
        action={
          action && {
            label: action.label,
            onClick: () => {
              if (action.onClick() === false) return
              forget()
              toast.dismiss(toastId)
            },
          }
        }
      />
    ),
    options,
  )
}

/** Shows an error toast (see `showToast`). */
export function showErrorToast(options: ErrorToastOptions): string | number {
  return showToast({ ...options, tone: 'error' })
}

/** Dismisses the toast with this id, if it is shown. */
export function dismissToast(id: string): void {
  const key = current.get(id)
  if (key === undefined) return
  current.delete(id)
  toast.dismiss(key)
}

/** Placement from Paper: mobile left/right 16, bottom 34; desktop right 48, bottom 32, 440 wide. */
export function AppToaster() {
  return (
    <Toaster
      position="bottom-right"
      offset={{ right: 48, bottom: 32 }}
      mobileOffset={{ left: 16, right: 16, bottom: 34 }}
      style={{ '--width': '440px' } as CSSProperties}
      // Custom toasts get no width from sonner on desktop; its mobile rule still wins.
      toastOptions={{ className: 'w-full' }}
    />
  )
}
