import { useState } from 'react'
import { AppToaster } from './components/ui/toast'
import { HomeScreen } from './home/HomeScreen'
import { useHomeState } from './home/useHomeState'
import { useRoomCommand } from './home/useRoomCommand'

export interface AppProps {
  /** Injectable clock for the header date (tests). */
  now?: () => Date
}

const systemClock = () => new Date()

export default function App({ now = systemClock }: AppProps) {
  const home = useHomeState()
  const command = useRoomCommand(home)
  // The lamp control screen and the desktop panel content that read this are #40.
  const [selectedLampId, setSelectedLampId] = useState<string | null>(null)

  let content
  if (home.rooms) {
    content = (
      <HomeScreen
        rooms={home.rooms}
        today={now()}
        connected={home.connected}
        pendingRooms={command.pending}
        selectedLampId={selectedLampId}
        onToggleRoom={command.send}
        onSelectLamp={setSelectedLampId}
      />
    )
  } else if (home.error) {
    // TODO(#42): minimal placeholder until the designed error screens.
    content = (
      <main role="alert" className="min-h-dvh p-6 text-body text-muted">
        Não foi possível carregar a casa.
      </main>
    )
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
