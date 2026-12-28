// The small print under the import buttons, with a lock.

import { Lock } from 'lucide-react'
import type { ReactNode } from 'react'

export function LockNote({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-start gap-2.5">
      <Lock size={16} strokeWidth={2} className="mt-0.5 shrink-0 text-muted" aria-hidden />
      <p className="text-caption leading-[19px] text-muted">{children}</p>
    </div>
  )
}
