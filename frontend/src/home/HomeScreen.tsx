// Home (Paper: Mobile 390 and Desktop 1440). Mobile stacks the header and the
// rooms; from `lg` up there is a 72px top bar and a 600px room column next to
// the 520px lamp panel, 72px apart. While the stream is down the header ends
// with the connection banner.

import type { ReactNode } from 'react'
import type { Room } from '@/api/types'
import { homeSummary } from '@/lib/summary'
import { ConnectionBanner } from './ConnectionBanner'
import { EmptyPanel } from './EmptyPanel'
import { HomeHeader } from './HomeHeader'
import { HomeLayout } from './HomeLayout'
import { RoomSection } from './RoomSection'
import { TopBar } from './TopBar'
import type { ConnectionStatus } from './useConnectionStatus'

export interface HomeScreenProps {
  rooms: Room[]
  today: Date
  /** The desktop top-bar summary; null hides it. */
  status: string | null
  /** The shared "stream down" signal (banner and top-bar ring). */
  connection: ConnectionStatus
  pendingRooms: ReadonlySet<string>
  selectedLampId: string | null
  onToggleRoom: (room: Room, power: boolean) => void
  onSelectLamp: (id: string) => void
  /** Opens the YAML editor (gear on mobile, "Configuração" pill on desktop). */
  onOpenConfig: () => void
  /** Desktop right panel content (the lamp control); EmptyPanel when null. */
  panel?: ReactNode
}

export function HomeScreen({
  rooms,
  today,
  status,
  connection,
  pendingRooms,
  selectedLampId,
  onToggleRoom,
  onSelectLamp,
  onOpenConfig,
  panel = null,
}: HomeScreenProps) {
  return (
    <HomeLayout
      topBar={
        <TopBar
          active="home"
          onNavigate={(view) => {
            if (view === 'config') onOpenConfig()
          }}
          status={status}
          reconnecting={connection === 'reconnecting'}
          className="hidden lg:flex"
        />
      }
      panel={panel ?? <EmptyPanel />}
    >
      <HomeHeader today={today} onOpenConfig={onOpenConfig}>
        <p className="text-body leading-[18px] text-muted">{homeSummary(rooms)}</p>
        {connection !== 'idle' && (
          <div className="pt-[14px]">
            <ConnectionBanner status={connection} />
          </div>
        )}
      </HomeHeader>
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
    </HomeLayout>
  )
}
