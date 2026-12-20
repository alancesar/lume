import { useId } from 'react'
import type { Room } from '@/api/types'
import { isRoomCommandable, isRoomOn, roomSummary } from '@/lib/summary'
import { LampRow } from './LampRow'
import { PowerButton } from './PowerButton'

export interface RoomSectionProps {
  room: Room
  busy: boolean
  selectedLampId: string | null
  onToggle: (room: Room, power: boolean) => void
  onSelectLamp: (id: string) => void
}

export function RoomSection({
  room,
  busy,
  selectedLampId,
  onToggle,
  onSelectLamp,
}: RoomSectionProps) {
  const headingId = useId()
  const on = isRoomOn(room)
  return (
    <section aria-labelledby={headingId} className="flex flex-col px-6 pt-2 pb-5">
      <div className="flex items-center gap-3 pb-1.5">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h2 id={headingId} className="text-title leading-[22px] font-semibold text-foreground">
            {room.name}
          </h2>
          <p className="text-caption leading-4 text-muted">{roomSummary(room)}</p>
        </div>
        <PowerButton
          roomName={room.name}
          on={on}
          disabled={!isRoomCommandable(room)}
          busy={busy}
          onToggle={() => onToggle(room, !on)}
        />
      </div>
      {room.lamps.length === 0 ? (
        <p className="flex h-[60px] items-center border-t border-border text-caption leading-[18px] text-muted">
          Nenhuma lâmpada neste cômodo ainda.
        </p>
      ) : (
        <ul>
          {room.lamps.map((lamp) => (
            <li key={lamp.id}>
              <LampRow lamp={lamp} selected={lamp.id === selectedLampId} onSelect={onSelectLamp} />
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
