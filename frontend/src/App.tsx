import { useEffect, useMemo } from 'react'
import type { Lamp, Room } from './api/types'
import { AppToaster } from './components/ui/toast'
import { ConfigScreen } from './config/ConfigScreen'
import { useConfigEditor } from './config/useConfigEditor'
import { useViewNavigation, type View } from './config/useViewNavigation'
import { HomeError } from './home/HomeError'
import { homeErrorKind, isTransient } from './home/errorKind'
import { HomeScreen } from './home/HomeScreen'
import { HomeSkeleton } from './home/HomeSkeleton'
import { useAutoRetry } from './home/useAutoRetry'
import { useConnectionStatus } from './home/useConnectionStatus'
import { useHomeState } from './home/useHomeState'
import { useLampNavigation } from './home/useLampNavigation'
import { useRoomCommand } from './home/useRoomCommand'
import { TopBar } from './home/TopBar'
import { LampControl, LampControlSkeleton } from './lamp/LampControl'
import { lampLight, withLightOverlays } from './light/light'
import { useLightCommand } from './light/useLightCommand'
import { connectionSummary } from './lib/summary'
import { DESKTOP_QUERY, useMediaQuery } from './lib/useMediaQuery'
import { Onboarding } from './onboarding/Onboarding'
import { OnboardingError } from './onboarding/OnboardingError'
import { OnboardingTopBar } from './onboarding/OnboardingLayout'
import { useOnboardingGate } from './onboarding/useOnboardingGate'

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

// The onboarding gate (useOnboardingGate) decides first; the Home, with its
// state fetch and event stream, mounts only once the backend is onboarded.
export default function App(props: AppProps) {
  const gate = useOnboardingGate()
  const desktop = useMediaQuery(DESKTOP_QUERY)
  switch (gate.state) {
    case 'home':
      return <HomeApp {...props} />
    case 'onboarding':
      return <Onboarding onDone={gate.retry} />
    case 'error':
      return <OnboardingError retrying={gate.retrying} onRetry={gate.retry} />
    case 'checking':
      // The Home skeleton, so an onboarded house does not flash another layout.
      return <HomeSkeleton topBar={desktop && <OnboardingTopBar />} />
  }
}

function HomeApp({ now = systemClock }: AppProps) {
  const home = useHomeState()
  const roomCommand = useRoomCommand(home)
  const lightCommand = useLightCommand(home)
  const navigation = useLampNavigation()
  const views = useViewNavigation()
  // Above the screen, so the draft survives navigation and reloads are handled
  // while the editor is closed; it loads the first time the editor opens.
  const configEditor = useConfigEditor(home.configReloads, views.view === 'config')
  const desktop = useMediaQuery(DESKTOP_QUERY)

  // The UI shows the server state with the pending local edits on top.
  const rooms = useMemo(
    () => home.rooms && withLightOverlays(home.rooms, lightCommand.overlays),
    [home.rooms, lightCommand.overlays],
  )
  const selected = rooms && findLamp(rooms, navigation.selectedId)
  // The Home error screen shows only without rooms (a 404/422 drops them; a
  // network/5xx/timeout failure keeps the rooms and the banner tells).
  const errorKind = !rooms && home.error ? homeErrorKind(home.error) : null
  // Polls only while that screen is shown: not under the editor.
  useAutoRetry(
    views.view === 'home' && errorKind !== null && isTransient(errorKind),
    () => void home.refetch(),
    home.isRefetching,
  )
  const connection = useConnectionStatus(home.connected, home.opened)
  // A lamp gone from the loaded state (e.g. after a config reload, or with the
  // config itself gone: 404/422) is forgotten, history entry included, so the
  // next open pushes and it never reopens alone.
  // Only on Home: forgetting rewrites the current history entry, which is the
  // editor's while it is open; back on Home the lamp entry is current again.
  const configGone = errorKind === 'missing' || errorKind === 'invalid'
  const gone =
    views.view === 'home' &&
    navigation.selectedId !== null &&
    (rooms !== null ? !selected : configGone)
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
        onCommand={(change) => lightCommand.edit(lampLight(selected.lamp), change)}
      />
    )

  const navigate = (view: View) => (view === 'config' ? views.openConfig() : views.closeConfig())
  // Same "down" signal as the banner; a blip under 2 s keeps the summary.
  const reconnecting = connection === 'reconnecting'
  const status = rooms && home.opened && !reconnecting ? connectionSummary(rooms) : null
  const topBar = (active: View) => (
    <TopBar
      active={active}
      onNavigate={navigate}
      status={status}
      reconnecting={reconnecting}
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
        status={status}
        connection={connection}
        pendingRooms={roomCommand.pending}
        selectedLampId={selected ? selected.lamp.id : null}
        onToggleRoom={roomCommand.send}
        onSelectLamp={navigation.open}
        onOpenConfig={views.openConfig}
        panel={desktop ? control('desktop') : null}
      />
    )
  } else if (home.error) {
    content = (
      <HomeError
        error={home.error}
        today={now()}
        retrying={home.refetching}
        onRetry={() => {
          if (!home.isRefetching()) void home.refetch()
        }}
        onOpenConfig={views.openConfig}
        topBar={desktop && topBar('home')}
      />
    )
  } else if (navigation.selectedId !== null && !desktop) {
    content = <LampControlSkeleton onBack={navigation.close} />
  } else {
    content = (
      <HomeSkeleton
        topBar={
          desktop && <TopBar active="home" onNavigate={navigate} status={null} className="flex" />
        }
      />
    )
  }

  return (
    <>
      {content}
      <AppToaster />
    </>
  )
}
