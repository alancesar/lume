// A light: what one card of the Home controls, a lamp group or a lamp without a
// group (PRD 02 sections 6 and 7). The state of a group is computed here from
// its lamps (ADR-15). Offline lamps are left out of every rule; "lit" is online
// and on. With no lamp lit, the same rules apply to the online ones.

import type { Color, Lamp, LampCommand, Mode, Room } from '@/api/types'
import { applyOverlay } from '@/lamp/command'
import { BRIGHTNESS_STEPS, TEMPERATURE_STEPS, nearestStepIndex, type Step } from '@/lib/steps'

/** The color sent when switching to "Cor" and no lamp has used one yet. */
export const DEFAULT_COLOR: Color = { h: 30, s: 100 }

export interface Light {
  kind: 'group' | 'lamp'
  /** Unique in the house: a group and a lamp may share the same id. */
  key: string
  id: string
  name: string
  /** In the order of the group; a single one for a lamp without a group. */
  lamps: Lamp[]
}

export interface LightState {
  /** on: any lamp lit. off: online, none lit. offline: every lamp offline. */
  status: 'on' | 'off' | 'offline'
  /** The highest step among the lit lamps. */
  brightness: number
  /** The highest step among the lit lamps in white mode; the warmest for a light
   * with neither color nor temperature, which is drawn in that tone. */
  colorTemp: number
  mode: Mode
  /** The color shown in color mode; in white mode, the one "Cor" goes back to. */
  color: Color
  /** Every online lamp supports color. */
  supportsColor: boolean
  /** Every online lamp supports color temperature. */
  supportsColorTemp: boolean
  /** The lamps differ in brightness. */
  mixedBrightness: boolean
  /** The lamps differ in mode or in the value of the mode shown. */
  mixedLight: boolean
}

export function lampLight(lamp: Lamp): Light {
  return { kind: 'lamp', key: `lamp:${lamp.id}`, id: lamp.id, name: lamp.name, lamps: [lamp] }
}

/** The cards of a room: its groups first, then the lamps without a group. */
export function roomLights(room: Room): Light[] {
  const grouped = new Set(room.groups.flatMap((group) => group.lamps))
  const groups = room.groups.map((group): Light => ({
    kind: 'group',
    key: `group:${group.id}`,
    id: group.id,
    name: group.name,
    lamps: group.lamps.flatMap((id) => room.lamps.find((lamp) => lamp.id === id) ?? []),
  }))
  return [...groups, ...room.lamps.filter((lamp) => !grouped.has(lamp.id)).map(lampLight)]
}

export function isLit(lamp: Lamp): boolean {
  return lamp.online && lamp.power
}

const stepOf = (steps: readonly Step[], value: number) =>
  steps[nearestStepIndex(steps, value)]!.value

const differ = (values: readonly unknown[]) => new Set(values).size > 1

export function lightState({ lamps }: Light): LightState {
  const online = lamps.filter((lamp) => lamp.online)
  const lit = online.filter((lamp) => lamp.power)
  const status = lit.length > 0 ? 'on' : online.length > 0 ? 'off' : 'offline'
  // All offline: the last known values, shown dimmed and not interactive.
  const reachable = online.length > 0 ? online : lamps
  const shown = lit.length > 0 ? lit : reachable
  const supportsColor = reachable.length > 0 && reachable.every((lamp) => lamp.supports_color)
  const supportsColorTemp =
    reachable.length > 0 && reachable.every((lamp) => lamp.supports_color_temp)

  const inColor = (lamp: Lamp) => supportsColor && lamp.mode === 'color' && lamp.color !== null
  const first = shown[0]
  const mode: Mode = first && inColor(first) ? 'color' : 'white'
  const lastColor = [...shown, ...reachable].map((lamp) => lamp.color ?? lamp.last_color)

  const brightness = shown.map((lamp) => stepOf(BRIGHTNESS_STEPS, lamp.brightness))
  const whites = shown.filter((lamp) => !inColor(lamp))
  const temps =
    supportsColor || supportsColorTemp
      ? (whites.length > 0 ? whites : shown).map((lamp) =>
          stepOf(TEMPERATURE_STEPS, lamp.color_temp),
        )
      : []
  const colors = shown.map((lamp) => (inColor(lamp) ? `${lamp.color!.h}/${lamp.color!.s}` : null))
  return {
    status,
    brightness: Math.max(BRIGHTNESS_STEPS[0].value, ...brightness),
    colorTemp: Math.max(TEMPERATURE_STEPS[0].value, ...temps),
    mode,
    color: lastColor.find((color) => color !== null) ?? DEFAULT_COLOR,
    supportsColor,
    supportsColorTemp,
    mixedBrightness: differ(brightness),
    mixedLight: differ(colors) || (mode === 'white' && supportsColorTemp && differ(temps)),
  }
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** The footer of a group card: "3 lâmpadas · 2 acesas · 1 offline". */
export function footerSummary(lamps: Lamp[]): string {
  const total = lamps.length
  const lit = lamps.filter(isLit).length
  const offline = lamps.filter((lamp) => !lamp.online).length
  const off = total - lit - offline
  const parts = [count(total, 'lâmpada', 'lâmpadas')]
  if (total > 1 && off === total) parts.push('todas apagadas')
  else if (total > 1 && offline === total) parts.push('todas offline')
  else {
    if (lit > 0) parts.push(count(lit, 'acesa', 'acesas'))
    if (off > 0) parts.push(count(off, 'apagada', 'apagadas'))
    if (offline > 0) parts.push(`${offline} offline`)
  }
  return parts.join(' · ')
}

/** The subtitle of the "Luz" sheet: who a change reaches. */
export function scopeSummary(light: Light, roomName: string): string {
  const online = light.lamps.filter((lamp) => lamp.online).length
  const offline = light.lamps.length - online
  if (light.kind === 'lamp') {
    const { status } = lightState(light)
    return `${roomName} · ${status === 'on' ? 'online' : status === 'off' ? 'apagada' : 'offline'}`
  }
  if (online === 0) return 'Todas offline'
  const scope = online === 1 ? 'Vale para 1 online' : `Vale para as ${online} online`
  return offline > 0 ? `${scope} · ${offline} offline` : scope
}

/** The rooms with the pending edits (by light key) on top; offline lamps get none. */
export function withLightOverlays(
  rooms: Room[],
  overlays: Readonly<Record<string, LampCommand>>,
): Room[] {
  if (Object.keys(overlays).length === 0) return rooms
  return rooms.map((room) => {
    const byLamp = new Map(
      roomLights(room).flatMap((light) => {
        const overlay = overlays[light.key]
        return overlay ? light.lamps.map((lamp) => [lamp.id, overlay] as const) : []
      }),
    )
    if (byLamp.size === 0) return room
    return {
      ...room,
      lamps: room.lamps.map((lamp) =>
        lamp.online ? applyOverlay(lamp, byLamp.get(lamp.id)) : lamp,
      ),
    }
  })
}
