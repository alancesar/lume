// Summaries and room-button state (PRD 01 section 5). Offline lamps never count
// as on and are ignored by the room button, but they count in the totals.
//
// Room summary precedence: no lamps → "Sem lâmpadas"; every lamp offline →
// "Todas offline"; no online lamp on → "Todas apagadas"; else "n de m acesas".
// The last two get " · k offline" when some lamps are offline.

import type { Lamp, Room } from '@/api/types'

function isLit(lamp: Lamp): boolean {
  return lamp.online && lamp.power
}

function offlineSuffix(lamps: Lamp[]): string {
  const offline = lamps.filter((lamp) => !lamp.online).length
  return offline > 0 ? ` · ${offline} offline` : ''
}

/** The room button is "on" when any online lamp is on. */
export function isRoomOn(room: Room): boolean {
  return room.lamps.some(isLit)
}

/** The room button is enabled only when the room has an online lamp. */
export function isRoomCommandable(room: Room): boolean {
  return room.lamps.some((lamp) => lamp.online)
}

export function roomSummary(room: Room): string {
  const { lamps } = room
  if (lamps.length === 0) return 'Sem lâmpadas'
  if (!isRoomCommandable(room)) return 'Todas offline'
  const lit = lamps.filter(isLit).length
  const head = lit === 0 ? 'Todas apagadas' : `${lit} de ${lamps.length} acesas`
  return head + offlineSuffix(lamps)
}

/** Desktop top bar: online lamps out of every lamp. */
export function connectionSummary(rooms: Room[]): string {
  const lamps = rooms.flatMap((room) => room.lamps)
  const online = lamps.filter((lamp) => lamp.online).length
  return `Conectado · ${online} de ${lamps.length} online`
}

export function homeSummary(rooms: Room[]): string {
  const lamps = rooms.flatMap((room) => room.lamps)
  const lit = lamps.filter(isLit).length
  return `${lit} de ${lamps.length} lâmpadas acesas${offlineSuffix(lamps)}`
}
