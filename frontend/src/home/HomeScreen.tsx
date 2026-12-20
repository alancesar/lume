// Home (Paper: Mobile 390 and Desktop 1440). Mobile stacks the header and the
// rooms; from `lg` up there is a 72px top bar and a 600px room column next to
// the 520px lamp panel, 72px apart.

import type { ReactNode } from 'react'
import type { Room } from '@/api/types'
import { formatHeaderDate } from '@/lib/date'
import { connectionSummary, homeSummary } from '@/lib/summary'
import { EmptyPanel } from './EmptyPanel'
import { RoomSection } from './RoomSection'

export interface HomeScreenProps {
  rooms: Room[]
  today: Date
  /** The SSE stream is open; the reconnecting look is #42. */
  connected: boolean
  pendingRooms: ReadonlySet<string>
  selectedLampId: string | null
  onToggleRoom: (room: Room, power: boolean) => void
  onSelectLamp: (id: string) => void
  /** Desktop right panel content (the lamp control); EmptyPanel when null. */
  panel?: ReactNode
}

export function HomeScreen({
  rooms,
  today,
  connected,
  pendingRooms,
  selectedLampId,
  onToggleRoom,
  onSelectLamp,
  panel = null,
}: HomeScreenProps) {
  return (
    <div className="min-h-dvh bg-background text-foreground">
      <header className="hidden h-[72px] items-center border-b border-border px-12 lg:flex">
        <div className="flex w-60 shrink-0 items-center gap-2.5">
          <span aria-hidden className="size-3 rounded-full bg-accent" />
          <span className="text-title leading-[22px] font-bold tracking-[-0.01em] text-foreground">
            Smarthouse
          </span>
        </div>
        <nav aria-label="Principal" className="flex flex-1 items-center gap-2">
          {/* "Configuração" (inactive: 15/500 muted) joins with the YAML editor (#41). */}
          <span
            aria-current="page"
            className="flex h-10 items-center rounded-[20px] bg-surface px-[18px] text-body leading-[18px] font-semibold text-foreground"
          >
            Casa
          </span>
        </nav>
        {connected && (
          <div className="flex shrink-0 items-center gap-2">
            <span aria-hidden className="size-2 rounded-full bg-accent" />
            <span className="text-caption leading-4 text-muted">{connectionSummary(rooms)}</span>
          </div>
        )}
      </header>
      <div className="lg:flex lg:justify-center lg:gap-[72px] lg:px-12 lg:pt-12 lg:pb-[120px]">
        <main className="lg:w-[600px] lg:shrink-0">
          <header className="flex flex-col gap-1.5 px-6 pt-6 pb-5 lg:pt-0">
            <p className="text-caption leading-4 font-medium tracking-[0.02em] text-muted">
              {formatHeaderDate(today)}
            </p>
            <h1 className="text-headline leading-9 font-bold tracking-[-0.02em] text-foreground">
              Casa
            </h1>
            <p className="text-body leading-[18px] text-muted">{homeSummary(rooms)}</p>
          </header>
          {rooms.map((room) => (
            <RoomSection
              key={room.id}
              room={room}
              busy={pendingRooms.has(room.id)}
              selectedLampId={selectedLampId}
              onToggle={onToggleRoom}
              onSelectLamp={onSelectLamp}
            />
          ))}
        </main>
        <aside className="hidden lg:block lg:shrink-0">{panel ?? <EmptyPanel />}</aside>
      </div>
    </div>
  )
}
