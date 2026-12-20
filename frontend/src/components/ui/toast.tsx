// Error toast on top of sonner, styled with the Paper tokens. Generic on
// purpose: the room and the lamp commands use it.

import { CircleAlert } from 'lucide-react'
import type { CSSProperties } from 'react'
import { toast, Toaster } from 'sonner'

export interface ToastAction {
  label: string
  /** Return false to keep the toast open (e.g. the action was ignored). */
  onClick: () => boolean | void
}

export interface ErrorToastOptions {
  /** A stable id replaces the toast with the same id (e.g. one toast per lamp). */
  id?: string
  title: string
  message?: string
  action?: ToastAction
}

function ErrorToastCard({ title, message, action }: ErrorToastOptions) {
  return (
    <div
      role="status"
      className="flex w-full items-center gap-3 rounded-lg border border-border bg-surface py-3 pr-2 pl-4 font-sans"
    >
      <CircleAlert size={20} className="shrink-0 text-danger" aria-hidden />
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

/** Shows an error toast; the action (if any) dismisses it unless it returns false. */
export function showErrorToast({ id, title, message, action }: ErrorToastOptions): string | number {
  return toast.custom(
    (toastId) => (
      <ErrorToastCard
        title={title}
        message={message}
        action={
          action && {
            label: action.label,
            onClick: () => {
              if (action.onClick() !== false) toast.dismiss(toastId)
            },
          }
        }
      />
    ),
    id === undefined ? undefined : { id },
  )
}

/** Dismisses the toast with this id, if it is shown. */
export function dismissToast(id: string): void {
  toast.dismiss(id)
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
