// The onboarding page frame (Paper: Onboarding / *): mobile-first, one column
// with px-6; from `lg` up a 72px top bar with the brand only (no nav) and one
// centered 520px column 72px below it.

import type { ReactNode } from 'react'
import { Brand } from '@/home/TopBar'
import { DESKTOP_QUERY, useMediaQuery } from '@/lib/useMediaQuery'

export function OnboardingTopBar() {
  return (
    <header className="flex h-[72px] items-center border-b border-border px-12">
      <Brand />
    </header>
  )
}

export function OnboardingLayout({
  mobileHeader,
  children,
}: {
  /** Shown above the content on mobile only; the desktop top bar has the brand. */
  mobileHeader?: ReactNode
  children: ReactNode
}) {
  const desktop = useMediaQuery(DESKTOP_QUERY)
  return (
    <div className="min-h-dvh bg-background text-foreground">
      {desktop ? <OnboardingTopBar /> : mobileHeader}
      <div className="lg:flex lg:justify-center lg:px-12 lg:pt-[72px] lg:pb-[120px]">
        <main className="pb-10 lg:w-[520px] lg:shrink-0 lg:pb-0">{children}</main>
      </div>
    </div>
  )
}
