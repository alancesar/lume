import { useEffect, useMemo } from 'react'
import type { Lamp, Room } from './api/types'
import { AppToaster } from './components/ui/toast'
import { HomeScreen } from './home/HomeScreen'
import { useHomeState } from './home/useHomeState'
import { useLampNavigation } from './home/useLampNavigation'
import { useRoomCommand } from './home/useRoomCommand'
import { withOverlays } from './lamp/command'
import { LampControl, LampControlSkeleton } from './lamp/LampControl'
import { useLampCommand } from './lamp/useLampCommand'
import { DESKTOP_QUERY, useMediaQuery } from './lib/useMediaQuery'

export interface AppProps {
  /** Injectable clock for the header date (tests). */
  now?: () => Date
}

const systemClock = () => new Date()

function findLamp(rooms: Room[], id: string | null): { lamp: Lamp; room: Room } | null {
  if (id === null) return null
  for (const room of rooms) {
    const lamp = room.lamps.find((l) => l.id === id)
    if (lamp) return { lamp, room }
  }
  return null
}

export default function App({ now = systemClock }: AppProps) {
  const home = useHomeState()
  const roomCommand = useRoomCommand(home)
  const lampCommand = useLampCommand(home)
  const navigation = useLampNavigation()
  const desktop = useMediaQuery(DESKTOP_QUERY)

  // The UI shows the server state with the pending local edits on top.
  const rooms = useMemo(
    () => home.rooms && withOverlays(home.rooms, lampCommand.overlays),
    [home.rooms, lampCommand.overlays],
  )
  const selected = rooms && findLamp(rooms, navigation.selectedId)
  // A lamp gone from the loaded state (e.g. after a config reload) is forgotten,
  // history entry included, so the next open pushes and it never reopens alone.
  const gone = rooms !== null && navigation.selectedId !== null && !selected
  const { forget } = navigation
  useEffect(() => {
    if (gone) forget()
  }, [gone, forget])

  const control = (variant: 'mobile' | 'desktop') =>
    selected && (
      <LampControl
        lamp={selected.lamp}
        roomName={selected.room.name}
        variant={variant}
        onBack={navigation.close}
        onCommand={(change) => lampCommand.edit(selected.lamp, change)}
      />
    )

  let content
  if (rooms && selected && !desktop) {
    content = <main>{control('mobile')}</main>
  } else if (rooms) {
    content = (
      <HomeScreen
        rooms={rooms}
        today={now()}
        connected={home.connected}
        pendingRooms={roomCommand.pending}
        selectedLampId={selected ? selected.lamp.id : null}
        onToggleRoom={roomCommand.send}
        onSelectLamp={navigation.open}
        panel={desktop ? control('desktop') : null}
      />
    )
  } else if (home.error) {
    // TODO(#42): minimal placeholder until the designed error screens.
    content = (
      <main role="alert" className="min-h-dvh p-6 text-body text-muted">
        Não foi possível carregar a casa.
      </main>
    )
  } else if (navigation.selectedId !== null && !desktop) {
    content = <LampControlSkeleton onBack={navigation.close} />
  } else {
    content = <main aria-busy="true" className="min-h-dvh" />
  }

  return (
    <>
      {content}
      <AppToaster />
    </>
  )
}
