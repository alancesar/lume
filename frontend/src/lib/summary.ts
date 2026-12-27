// Summaries of the house and of its rooms. Offline lamps never count as on, but
// they count in the totals.
//
// Room summary precedence: no lamps → "Sem lâmpadas"; every lamp offline →
// "Todas offline"; no online lamp on → "Todas apagadas"; else "n de m acesas".
// The last two get " · k offline" when some lamps are offline, or else
// " · k grupos" when the room has more than one group.

import type { Lamp, Room } from '@/api/types'
import { isLit } from '@/light/light'

function offlineSuffix(lamps: Lamp[]): string {
  const offline = lamps.filter((lamp) => !lamp.online).length
  return offline > 0 ? ` · ${offline} offline` : ''
}

export function roomSummary(room: Room): string {
  const { lamps, groups } = room
  if (lamps.length === 0) return 'Sem lâmpadas'
  if (lamps.every((lamp) => !lamp.online)) return 'Todas offline'
  const lit = lamps.filter(isLit).length
  const head = lit === 0 ? 'Todas apagadas' : `${lit} de ${lamps.length} acesas`
  const groupSuffix = groups.length > 1 ? ` · ${groups.length} grupos` : ''
  return head + (offlineSuffix(lamps) || groupSuffix)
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
