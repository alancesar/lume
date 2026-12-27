import { useId } from 'react'
import type { LampCommand, Room } from '@/api/types'
import { roomSummary } from '@/lib/summary'
import { roomLights, type Light } from '@/light/light'
import { LightCard } from '@/light/LightCard'

export interface RoomSectionProps {
  room: Room
  onOpenLight: (key: string) => void
  onCommand: (light: Light, change: LampCommand) => void
}

/** A room and its cards: one column on mobile, two on desktop. */
export function RoomSection({ room, onOpenLight, onCommand }: RoomSectionProps) {
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} className="flex flex-col px-6 pt-2 pb-5">
      <div className="flex flex-col gap-0.5 pb-1.5">
        <h2 id={headingId} className="text-title leading-[22px] font-semibold text-foreground">
          {room.name}
        </h2>
        <p className="text-caption leading-4 text-muted">{roomSummary(room)}</p>
      </div>
      {room.lamps.length === 0 ? (
        <p className="flex h-[60px] items-center border-t border-border text-caption leading-[18px] text-muted">
          Nenhuma lâmpada neste cômodo ainda.
        </p>
      ) : (
        <ul className="grid grid-cols-1 items-start gap-3 pt-2.5 lg:grid-cols-2 lg:gap-4">
          {roomLights(room).map((light) => (
            <li key={light.key} className="min-w-0">
              <LightCard light={light} onOpen={onOpenLight} onCommand={onCommand} />
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
