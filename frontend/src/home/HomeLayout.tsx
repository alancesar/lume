// The Home page frame: the desktop top bar (passed in), then the page column,
// 1000px wide and centered from `lg` up.

import type { ReactNode } from 'react'

export function HomeLayout({
  topBar,
  busy,
  label,
  children,
}: {
  topBar?: ReactNode
  busy?: boolean
  label?: string
  children: ReactNode
}) {
  return (
    <div className="min-h-dvh bg-background pb-8 text-foreground lg:pb-[120px]">
      {topBar}
      <main
        aria-busy={busy || undefined}
        aria-label={label}
        className="lg:mx-auto lg:max-w-[1000px] lg:pt-12"
      >
        {children}
      </main>
    </div>
  )
}
