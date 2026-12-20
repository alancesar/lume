// Home while the first GET /api/state is in flight (Paper: Home / Carregando).
// Placeholders in the border color, like LampControlSkeleton; on desktop the
// right panel is an empty dashed outline and the top bar has no status.

import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { HomeLayout } from './HomeLayout'

function Bar({ className }: { className: string }) {
  return <span aria-hidden className={cn('block rounded-[8px] bg-border', className)} />
}

// Paper bar sizes: room name and summary widths, then one name width per lamp row.
const ROOMS = [
  { name: 'w-[72px]', summary: 'w-[110px]', lamps: ['w-[150px]', 'w-[136px]', 'w-[122px]'] },
  { name: 'w-16', summary: 'w-24', lamps: ['w-[120px]', 'w-[140px]'] },
]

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
      <div data-skeleton="header" className="flex flex-col gap-3 px-6 pt-[30px] pb-7 lg:pt-1.5">
        <Bar className="h-[13px] w-[150px] rounded-[8px]" />
        <Bar className="h-[30px] w-24 rounded-[10px]" />
        <Bar className="h-3.5 w-[180px] rounded-[8px]" />
      </div>
      {ROOMS.map((room, index) => (
        <div key={index} aria-hidden className="flex flex-col px-6 pt-2 pb-5">
          <div data-skeleton="room-header" className="flex items-center gap-3 pb-3.5">
            <div className="flex flex-1 flex-col gap-2">
              <Bar className={cn('h-[18px]', room.name)} />
              <Bar className={cn('h-[13px]', room.summary)} />
            </div>
            <span className="size-[52px] shrink-0 rounded-full bg-border" />
          </div>
          <div>
            {room.lamps.map((width, lamp) => (
              <div
                key={lamp}
                data-skeleton="lamp-row"
                className="flex h-[60px] items-center gap-3 border-t border-border"
              >
                <span className="size-2.5 shrink-0 rounded-full bg-border" />
                <Bar className={cn('h-[15px]', width)} />
                <span className="flex-1" />
                <Bar className="h-[13px] w-9" />
              </div>
            ))}
          </div>
        </div>
      ))}
      <div className="px-6 pt-3">
        <p className="text-center text-caption leading-4 text-muted">
          Buscando suas lâmpadas na rede…
        </p>
      </div>
    </HomeLayout>
  )
}
