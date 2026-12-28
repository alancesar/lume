import { useEffect, useMemo } from 'react'
import type { Room } from './api/types'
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
import { TopBar } from './home/TopBar'
import { roomLights, withLightOverlays, type Light } from './light/light'
import { LightSheet } from './light/LightSheet'
import { useLightCommand } from './light/useLightCommand'
import { useLightNavigation } from './light/useLightNavigation'
import { connectionSummary } from './lib/summary'
import { DESKTOP_QUERY, useMediaQuery } from './lib/useMediaQuery'
import { CloudImport } from './onboarding/CloudImport'
import { Onboarding } from './onboarding/Onboarding'
import { OnboardingError } from './onboarding/OnboardingError'
import { OnboardingTopBar } from './onboarding/OnboardingLayout'
import { useOnboardingGate } from './onboarding/useOnboardingGate'

export interface AppProps {
  /** Injectable clock for the header date (tests). */
  now?: () => Date
}

const systemClock = () => new Date()

function findLight(rooms: Room[], key: string | null): { light: Light; room: Room } | null {
  if (key === null) return null
  for (const room of rooms) {
    const light = roomLights(room).find((l) => l.key === key)
    if (light) return { light, room }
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
  const lightCommand = useLightCommand(home)
  const navigation = useLightNavigation()
  const views = useViewNavigation()
  // Above the screen, so the draft survives navigation and reloads are handled
  // while the editor is closed; it loads the first time the editor opens.
  const configEditor = useConfigEditor(home.configReloads, views.view !== 'home')
  const desktop = useMediaQuery(DESKTOP_QUERY)

  // The UI shows the server state with the pending local edits on top.
  const rooms = useMemo(
    () => home.rooms && withLightOverlays(home.rooms, lightCommand.overlays),
    [home.rooms, lightCommand.overlays],
  )
  const opened = rooms && findLight(rooms, navigation.openKey)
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
  // A light gone from the loaded state (e.g. after a config reload, or with the
  // config itself gone: 404/422) is forgotten, history entry included, so the
  // next open pushes and it never reopens alone.
  // Only on Home: forgetting rewrites the current history entry, which is the
  // editor's while it is open; back on Home the light entry is current again.
  const configGone = errorKind === 'missing' || errorKind === 'invalid'
  const gone =
    views.view === 'home' && navigation.openKey !== null && (rooms !== null ? !opened : configGone)
  const { forget } = navigation
  useEffect(() => {
    if (gone) forget()
  }, [gone, forget])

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
  if (views.view === 'import') {
    content = (
      <CloudImport
        onBack={views.closeImport}
        onDone={views.closeImport}
        doneLabel="Voltar à configuração"
        onImported={configEditor.refreshUnassigned}
      />
    )
  } else if (views.view === 'config') {
    content = desktop ? (
      <ConfigScreen
        editor={configEditor}
        variant="desktop"
        onImport={views.openImport}
        topBar={topBar('config')}
      />
    ) : (
      <ConfigScreen
        editor={configEditor}
        variant="mobile"
        onBack={views.closeConfig}
        onImport={views.openImport}
      />
    )
  } else if (rooms) {
    content = (
      <HomeScreen
        rooms={rooms}
        today={now()}
        status={status}
        connection={connection}
        onOpenLight={navigation.open}
        onCommand={lightCommand.edit}
        onOpenConfig={views.openConfig}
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
  } else {
    content = (
      <HomeSkeleton
        topBar={
          desktop && <TopBar active="home" onNavigate={navigate} status={null} className="flex" />
        }
      />
    )
  }

  const sheet = views.view === 'home' ? opened : null
  return (
    <>
      <div inert={sheet !== null}>{content}</div>
      {sheet && (
        <LightSheet
          key={sheet.light.key}
          light={sheet.light}
          roomName={sheet.room.name}
          desktop={desktop}
          onClose={navigation.close}
          onCommand={lightCommand.edit}
        />
      )}
      <AppToaster />
    </>
  )
}
