// Home while the first GET /api/state is in flight (Paper: Home / Grupos /
// Carregando). Placeholders in the border color: two rooms with a card each,
// side by side on desktop, where the top bar has no status.

import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { HomeLayout, RoomGrid } from './HomeLayout'

function Bar({ className }: { className: string }) {
  return <span aria-hidden className={cn('block rounded-[8px] bg-border', className)} />
}

interface CardWidths {
  name: string
  light: string
  footer: string
}

// Paper bar widths: room name and summary, then the texts of its card.
const ROOMS: { name: string; summary: string; card: CardWidths }[] = [
  {
    name: 'w-[72px]',
    summary: 'w-[110px]',
    card: { name: 'w-20', light: 'w-16', footer: 'w-[150px]' },
  },
  {
    name: 'w-16',
    summary: 'w-24',
    card: { name: 'w-24', light: 'w-[52px]', footer: 'w-[130px]' },
  },
]

function CardSkeleton({ name, light, footer }: CardWidths) {
  return (
    <div data-skeleton="card" className="flex flex-col gap-5 rounded-lg bg-surface p-4">
      <div className="flex items-center gap-2.5">
        <div className="flex flex-1 flex-col gap-2">
          <Bar className={cn('h-[15px]', name)} />
          <Bar className={cn('h-[13px]', light)} />
        </div>
        <Bar className="size-11 rounded-full" />
        <Bar className="size-11 rounded-full" />
      </div>
      <Bar className="h-[13px] w-[60px]" />
      <Bar className="h-7 w-full rounded-pill" />
      <Bar className={cn('h-[13px]', footer)} />
    </div>
  )
}

export function HomeSkeleton({ topBar }: { topBar?: ReactNode }) {
  return (
    <HomeLayout topBar={topBar} busy label="Carregando a casa">
      <div data-skeleton="header" className="flex flex-col gap-3 px-6 pt-[30px] pb-7 lg:pt-0">
        <Bar className="h-[13px] w-[150px] rounded-[8px]" />
        <Bar className="h-[30px] w-24 rounded-[10px]" />
        <Bar className="h-3.5 w-[180px] rounded-[8px]" />
      </div>
      <RoomGrid>
        {ROOMS.map((room, index) => (
          <div
            key={index}
            aria-hidden
            data-skeleton="room"
            className="flex flex-col gap-3.5 px-6 pt-2 pb-5 lg:px-0"
          >
            <div data-skeleton="room-header" className="flex flex-col gap-2">
              <Bar className={cn('h-[18px]', room.name)} />
              <Bar className={cn('h-[13px]', room.summary)} />
            </div>
            <CardSkeleton {...room.card} />
          </div>
        ))}
      </RoomGrid>
      <div className="px-6 pt-3">
        <p className="text-center text-caption leading-4 text-muted">
          Buscando suas lâmpadas na rede…
        </p>
      </div>
    </HomeLayout>
  )
}
