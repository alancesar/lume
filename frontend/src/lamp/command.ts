// Pure helpers of the lamp command engine (see useLampCommand).

import type { Lamp, LampCommand, Room } from '@/api/types'

export function isEmptyCommand(command: LampCommand): boolean {
  return Object.keys(command).length === 0
}

/**
 * `b` over `a`. `color` and `color_temp` are mutually exclusive (ADR-09), so the
 * later of the two drops the other.
 */
export function mergeCommand(a: LampCommand, b: LampCommand): LampCommand {
  const merged: LampCommand = { ...a, ...b }
  if (b.color !== undefined) delete merged.color_temp
  if (b.color_temp !== undefined) delete merged.color
  return merged
}

/** The lamp as it will be once `overlay` (pending local edits) is applied. */
export function applyOverlay(lamp: Lamp, overlay: LampCommand | undefined): Lamp {
  if (!overlay) return lamp
  const next: Lamp = { ...lamp }
  if (overlay.power !== undefined) next.power = overlay.power
  if (overlay.brightness === 0) next.power = false
  else if (overlay.brightness !== undefined) next.brightness = overlay.brightness
  if (overlay.color !== undefined) {
    next.color = overlay.color
    next.mode = 'color'
  } else if (overlay.color_temp !== undefined) {
    next.color_temp = overlay.color_temp
    next.mode = 'white'
  }
  return next
}

export function withOverlays(
  rooms: Room[],
  overlays: Readonly<Record<string, LampCommand>>,
): Room[] {
  if (Object.keys(overlays).length === 0) return rooms
  return rooms.map((room) =>
    room.lamps.some((lamp) => overlays[lamp.id])
      ? { ...room, lamps: room.lamps.map((lamp) => applyOverlay(lamp, overlays[lamp.id])) }
      : room,
  )
}
