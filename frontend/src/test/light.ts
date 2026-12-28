import type { Lamp } from '@/api/types'
import type { Light } from '@/light/light'

export function makeLamp(id: string, patch: Partial<Lamp> = {}): Lamp {
  return {
    id,
    name: id,
    online: true,
    power: true,
    brightness: 75,
    color_temp: 50,
    color: null,
    mode: 'white',
    supports_color: true,
    supports_color_temp: true,
    last_color: null,
    ...patch,
  }
}

export function makeGroup(...lamps: Lamp[]): Light {
  return { kind: 'group', key: 'group:teto', id: 'teto', name: 'Teto', lamps }
}
