import { useEffect, useMemo } from 'react'
import type { Lamp, Room } from './api/types'
import { AppToaster } from './components/ui/toast'
import { ConfigScreen } from './config/ConfigScreen'
import { useConfigEditor } from './config/useConfigEditor'
import { useViewNavigation, type View } from './config/useViewNavigation'
import { ConfigButton } from './home/ConfigButton'
import { HomeScreen } from './home/HomeScreen'
import { useHomeState } from './home/useHomeState'
import { useLampNavigation } from './home/useLampNavigation'
import { useRoomCommand } from './home/useRoomCommand'
import { TopBar } from './home/TopBar'
import { withOverlays } from './lamp/command'
import { LampControl, LampControlSkeleton } from './lamp/LampControl'
import { useLampCommand } from './lamp/useLampCommand'
import { connectionSummary } from './lib/summary'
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
  const views = useViewNavigation()
  // Above the screen, so the draft survives navigation and reloads are handled
  // while the editor is closed; it loads the first time the editor opens.
  const configEditor = useConfigEditor(home.configReloads, views.view === 'config')
  const desktop = useMediaQuery(DESKTOP_QUERY)

  // The UI shows the server state with the pending local edits on top.
  const rooms = useMemo(
    () => home.rooms && withOverlays(home.rooms, lampCommand.overlays),
    [home.rooms, lampCommand.overlays],
  )
  const selected = rooms && findLamp(rooms, navigation.selectedId)
  // A lamp gone from the loaded state (e.g. after a config reload) is forgotten,
  // history entry included, so the next open pushes and it never reopens alone.
  // Only on Home: forgetting rewrites the current history entry, which is the
  // editor's while it is open; back on Home the lamp entry is current again.
  const gone =
    views.view === 'home' && rooms !== null && navigation.selectedId !== null && !selected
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

  const navigate = (view: View) => (view === 'config' ? views.openConfig() : views.closeConfig())
  const topBar = (active: View) => (
    <TopBar
      active={active}
      onNavigate={navigate}
      status={home.connected && rooms ? connectionSummary(rooms) : null}
      className="flex"
    />
  )

  let content
  if (views.view === 'config') {
    content = desktop ? (
      <ConfigScreen editor={configEditor} variant="desktop" topBar={topBar('config')} />
    ) : (
      <ConfigScreen editor={configEditor} variant="mobile" onBack={views.closeConfig} />
    )
  } else if (rooms && selected && !desktop) {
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
        onOpenConfig={views.openConfig}
        panel={desktop ? control('desktop') : null}
      />
    )
  } else if (home.error) {
    // TODO(#42): minimal placeholder until the designed error screens. The way to
    // the editor stays, since a missing or broken config is what fails here.
    content = (
      <div className="min-h-dvh bg-background">
        {desktop && topBar('home')}
        <main className="flex items-start justify-between gap-3 p-6">
          <p role="alert" className="text-body text-muted">
            Não foi possível carregar a casa.
          </p>
          {!desktop && <ConfigButton onClick={views.openConfig} />}
        </main>
      </div>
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
