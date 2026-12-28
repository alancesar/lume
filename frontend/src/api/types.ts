// Shapes of the backend API under /api (backend/src/smarthouse/api, PRD 01
// section 6; groups in PRD 02 section 5).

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
  /** False for lamps whose white has no temperature (`color_temp` means nothing) and not read yet. */
  supports_color_temp: boolean
  /** The last color used, kept in white mode (`color` is null there); lost on a backend restart. */
  last_color: Color | null
}

/** Lamps of one room controlled as a single light (PRD 02). Its state is computed here (ADR-15). */
export interface Group {
  id: string
  name: string
  /** Ids of lamps of the same room, in display order. */
  lamps: string[]
}

export interface Room {
  id: string
  name: string
  /** A Lucide icon name (ADR-08), e.g. "sofa". */
  icon: string | null
  /** Every lamp of the room, in a group or not. */
  lamps: Lamp[]
  groups: Group[]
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

/** 200 of POST /api/groups/{id}/command: at least one lamp took the command. */
export interface GroupCommandResult {
  group: Group
  /** The lamps of the group after the command, in its order. */
  lamps: Lamp[]
  /** Not commanded, or found offline while commanded. */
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

// Onboarding (PRD 01 sections 3 and 6). Credentials and local keys never come back.

/** GET /api/onboarding/status. `onboarded`: at least one stored device and a config file. */
export interface OnboardingStatus {
  device_count: number
  has_config: boolean
  onboarded: boolean
}

export type TuyaRegion = 'cn' | 'us' | 'us-e' | 'eu' | 'eu-w' | 'in' | 'sg'

/** Body of POST /api/onboarding/import; never stored client-side. */
export interface CloudImportRequest {
  access_id: string
  secret: string
  region: TuyaRegion
  /** The server keeps the credentials, encrypted, for `importWithSavedCredentials`. */
  remember?: true
}

/** GET /api/onboarding/credentials. The Access ID and Secret never come back. */
export interface SavedCredentialsStatus {
  saved: boolean
  /** Null when nothing is saved. */
  region: TuyaRegion | null
}

/** A stored device; deliberately without its key. */
export interface StoredDevice {
  id: string
  name: string
  ip: string | null
  version: string | null
  created_at: string
}

export type ProtocolVersion = '3.1' | '3.2' | '3.3' | '3.4' | '3.5'

/** Body of POST /api/devices (extra keys are refused); the key is sent once, never stored client-side. */
export interface DeviceCreateRequest {
  id: string
  name: string
  local_key: string
  /** Null: the lamp is found by discovery on the network. */
  ip: string | null
  /** Null: discovery decides (or 3.3). */
  version: ProtocolVersion | null
}

export type SkipReason = 'invalid' | 'not_a_light' | 'sub_device' | 'no_local_key' | 'exists'

export interface SkippedDevice {
  id: string
  name: string
  reason: SkipReason
}

export type InitialConfig = 'created' | 'exists' | 'failed' | 'skipped'

/** 201 of POST /api/devices: `initial_config` tells what happened to config.yaml. */
export interface CreatedDevice extends StoredDevice {
  initial_config: InitialConfig
}

/** 200 of POST /api/onboarding/config. */
export interface InitialConfigResult {
  initial_config: InitialConfig
}

/** 200 of POST /api/onboarding/import. */
export interface CloudImportResult {
  imported: StoredDevice[]
  /** Already stored; the cloud sent a different key, which replaced the old one. */
  updated: StoredDevice[]
  skipped: SkippedDevice[]
  initial_config: InitialConfig
}
