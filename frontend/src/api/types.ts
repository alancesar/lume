// Shapes of the backend API under /api (backend/src/smarthouse/api, PRD 01 section 6).

export type Mode = 'white' | 'color'

export interface Color {
  h: number
  s: number
}

export interface Lamp {
  id: string
  name: string
  online: boolean
  power: boolean
  /** 0 (off), 1, 25, 50, 75 or 100. */
  brightness: number
  /** 0, 25, 50, 75 or 100. */
  color_temp: number
  color: Color | null
  mode: Mode
  /** False for lamps without color (show only White) and for lamps not read yet. */
  supports_color: boolean
}

export interface Room {
  id: string
  name: string
  /** A Lucide icon name (ADR-08), e.g. "sofa". */
  icon: string | null
  lamps: Lamp[]
}

export interface State {
  rooms: Room[]
}

/** Only the fields that are set are sent; the backend validates steps (ADR-09). */
export interface LampCommand {
  power?: boolean
  brightness?: number
  color_temp?: number
  color?: Color
}

export interface RoomCommand {
  power: boolean
}

export interface RoomCommandResult {
  room: Room
  skipped_offline: string[]
  failed: string[]
}

export interface ConfigText {
  text: string
}

export interface ConfigIssue {
  path: (string | number)[]
  message: string
  line: number | null
  column: number | null
}

/** The single 422 shape of /api (ADR-11), also the body of 200 validate/PUT and of 413. */
export interface ConfigReport {
  valid: boolean
  issues: ConfigIssue[]
  unassigned: string[]
}

/** Body of the 404/409/502/503 errors. */
export interface ErrorDetail {
  detail: string
}

// Server-Sent Events of GET /api/events.

export interface LampOnlineEvent {
  id: string
  online: boolean
}

export interface ConfigReloadedEvent {
  at: string
}

export interface StreamEvents {
  'lamp.updated': Lamp
  'lamp.online': LampOnlineEvent
  'config.reloaded': ConfigReloadedEvent
  resync: Record<string, never>
}

export type StreamEventName = keyof StreamEvents
