// The Home page frame: the desktop top bar (passed in), then from `lg` up the
// 600px column next to the 520px right panel, 72px apart.

import type { ReactNode } from 'react'

export function HomeLayout({
  topBar,
  panel,
  busy,
  label,
  children,
}: {
  topBar?: ReactNode
  /** The desktop right panel; null leaves its place empty (error screens). */
  panel: ReactNode
  busy?: boolean
  label?: string
  children: ReactNode
}) {
  return (
    <div className="min-h-dvh bg-background text-foreground">
      {topBar}
      <div className="lg:flex lg:justify-center lg:gap-[72px] lg:px-12 lg:pt-12 lg:pb-[120px]">
        <main aria-busy={busy || undefined} aria-label={label} className="lg:w-[600px] lg:shrink-0">
          {children}
        </main>
        {panel === null ? (
          // Keeps the column where it is on desktop; nothing is rendered in it.
          <div aria-hidden className="hidden lg:block lg:w-[520px] lg:shrink-0" />
        ) : (
          <aside className="hidden lg:block lg:shrink-0">{panel}</aside>
        )}
      </div>
    </div>
  )
}
