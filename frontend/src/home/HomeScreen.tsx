// Home (Paper: "Home / Grupos", mobile 390 and desktop 1440): the header, then
// each room with a card per lamp group and per lamp without a group. While the
// stream is down the header ends with the connection banner.

import type { LampCommand, Room } from '@/api/types'
import { homeSummary } from '@/lib/summary'
import type { Light } from '@/light/light'
import { ConnectionBanner } from './ConnectionBanner'
import { HomeHeader } from './HomeHeader'
import { HomeLayout, RoomGrid } from './HomeLayout'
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
  /** Opens the "Luz" sheet of a light. */
  onOpenLight: (key: string) => void
  onCommand: (light: Light, change: LampCommand) => void
  /** Opens the YAML editor (gear on mobile, "Configuração" pill on desktop). */
  onOpenConfig: () => void
}

export function HomeScreen({
  rooms,
  today,
  status,
  connection,
  onOpenLight,
  onCommand,
  onOpenConfig,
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
    >
      <HomeHeader today={today} onOpenConfig={onOpenConfig}>
        <p className="text-body leading-[18px] text-muted">{homeSummary(rooms)}</p>
        {connection !== 'idle' && (
          <div className="pt-[14px] lg:max-w-[552px]">
            <ConnectionBanner status={connection} />
          </div>
        )}
      </HomeHeader>
      <RoomGrid>
        {rooms.map((room) => (
          <RoomSection key={room.id} room={room} onOpenLight={onOpenLight} onCommand={onCommand} />
        ))}
      </RoomGrid>
    </HomeLayout>
  )
}
