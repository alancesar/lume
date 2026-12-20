// Home while the first GET /api/state is in flight (Paper: Home / Carregando).
// Placeholders in the border color, like LampControlSkeleton; on desktop the
// right panel is an empty dashed outline and the top bar has no status.

import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { HomeLayout } from './HomeLayout'

function Bar({ className }: { className: string }) {
  return <span aria-hidden className={cn('block rounded-[8px] bg-border', className)} />
}

const ROOMS = [3, 2]

export function HomeSkeleton({ topBar }: { topBar?: ReactNode }) {
  return (
    <HomeLayout
      topBar={topBar}
      busy
      label="Carregando a casa"
      panel={
        <div
          aria-hidden
          data-skeleton="panel"
          className="h-[452px] w-[520px] rounded-xl border border-dashed border-border"
        />
      }
    >
      <div className="flex flex-col gap-1.5 px-6 pt-6 pb-5 lg:pt-1.5">
        <Bar className="h-3 w-[120px]" />
        <Bar className="h-8 w-24" />
        <Bar className="h-3.5 w-[180px]" />
      </div>
      {ROOMS.map((lamps, room) => (
        <div key={room} aria-hidden className="flex flex-col px-6 pt-2 pb-5">
          <div className="flex items-center gap-3 pb-1.5">
            <div className="flex flex-1 flex-col gap-2">
              <Bar className="h-[18px] w-[110px]" />
              <Bar className="h-3 w-20" />
            </div>
            <span className="size-[52px] shrink-0 rounded-full bg-border" />
          </div>
          <div className="flex flex-col gap-2">
            {Array.from({ length: lamps }, (_, lamp) => (
              <span
                key={lamp}
                data-skeleton="lamp-row"
                className="block h-[60px] rounded-[8px] bg-border"
              />
            ))}
          </div>
        </div>
      ))}
    </HomeLayout>
  )
}
