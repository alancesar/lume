// A card of the Home (Paper: GroupCard): a lamp group, or a lamp without a
// group, which has no footer. The name, the light summary and the round button
// open the "Luz" sheet; the footer opens the list of lamps, informative only.
// A light with only brightness has nothing else to adjust: no sheet, no round button.

import { ChevronDown, ChevronRight, ChevronUp } from 'lucide-react'
import { useId, useState } from 'react'
import type { Lamp, LampCommand } from '@/api/types'
import { toneStyle } from '@/lamp/sliders'
import { realColor } from '@/lib/color'
import { temperatureStepName } from '@/lib/steps'
import { cn } from '@/lib/utils'
import { BrightnessControl } from './BrightnessControl'
import { footerSummary, isLit, lightState, type Light } from './light'
import { LightButton } from './LightButton'
import { PowerButton } from './PowerButton'

const TITLE = 'flex min-h-11 min-w-0 flex-1 flex-col justify-center gap-0.5'

export interface LightCardProps {
  light: Light
  onOpen: (key: string) => void
  onCommand: (light: Light, change: LampCommand) => void
}

export function LightCard({ light, onOpen, onCommand }: LightCardProps) {
  const headingId = useId()
  const state = lightState(light)
  const { status, mode, colorTemp } = state
  const on = status === 'on'
  const offline = status === 'offline'
  const color = mode === 'color' && !offline ? realColor(state.color) : null
  const adjustable = state.supportsColor || state.supportsColorTemp
  const summary = offline
    ? 'Offline'
    : !adjustable
      ? 'Só brilho'
      : color
        ? 'Personalizada'
        : state.supportsColorTemp
          ? temperatureStepName(colorTemp)
          : 'Branco'
  const open = () => onOpen(light.key)
  const title = (
    <>
      <h3
        id={headingId}
        className={cn(
          'max-w-full leading-[18px] font-semibold break-words text-foreground',
          offline && 'opacity-55',
        )}
      >
        {light.name}
      </h3>
      <span
        className={`flex items-center gap-[5px] text-caption leading-4 ${on && adjustable ? 'text-foreground' : 'text-muted'}`}
      >
        {color && (
          <span
            aria-hidden
            className={cn('size-2 shrink-0 rounded-full bg-(--tone)', !on && 'opacity-55')}
            style={toneStyle(color)}
          />
        )}
        {summary}
        {adjustable && !offline && (
          <ChevronRight size={12} strokeWidth={2.4} className="shrink-0" aria-hidden />
        )}
      </span>
    </>
  )
  return (
    <article
      aria-labelledby={headingId}
      data-light={light.key}
      tabIndex={-1} // takes the focus back from the sheet when its buttons are disabled
      className={cn(
        'flex flex-col gap-3.5 rounded-lg bg-surface px-4 pt-4 focus-visible:outline-2 focus-visible:outline-accent',
        light.kind === 'group' ? 'pb-1' : 'pb-4',
      )}
    >
      <div className="flex items-center gap-2.5">
        {adjustable ? (
          <button
            type="button"
            aria-haspopup="dialog"
            disabled={offline}
            onClick={open}
            className={cn(
              TITLE,
              'rounded-sm text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
            )}
          >
            {title}
          </button>
        ) : (
          <div className={TITLE}>{title}</div>
        )}
        {adjustable && (
          <LightButton
            name={light.name}
            status={status}
            supportsColor={state.supportsColor}
            tone={color ?? `var(--color-temp-${colorTemp})`}
            onClick={open}
          />
        )}
        <PowerButton
          name={light.name}
          on={on}
          disabled={offline}
          onToggle={() => onCommand(light, { power: !on })}
        />
      </div>
      <BrightnessControl
        state={state}
        onChange={(brightness) => onCommand(light, { brightness })}
      />
      {light.kind === 'group' && <LampList lamps={light.lamps} />}
    </article>
  )
}

function LampList({ lamps }: { lamps: Lamp[] }) {
  const listId = useId()
  const [open, setOpen] = useState(false)
  const Chevron = open ? ChevronUp : ChevronDown
  return (
    <div className={cn('flex flex-col border-t border-border', open && 'pb-2')}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => setOpen(!open)}
        className="flex h-11 shrink-0 items-center gap-2 rounded-sm text-left focus-visible:outline-2 focus-visible:outline-accent"
      >
        <span className="flex-1 text-caption leading-4 text-muted">{footerSummary(lamps)}</span>
        <Chevron size={16} className="shrink-0 text-foreground" aria-hidden />
      </button>
      {open && (
        <ul id={listId}>
          {lamps.map((lamp) => (
            <LampItem key={lamp.id} lamp={lamp} />
          ))}
        </ul>
      )}
    </div>
  )
}

function LampItem({ lamp }: { lamp: Lamp }) {
  const lit = isLit(lamp)
  const tone = lamp.mode === 'color' && lamp.color ? realColor(lamp.color) : 'var(--color-accent)'
  return (
    <li className="flex min-h-9 items-center gap-3">
      <span
        aria-hidden
        data-part="lamp-tone"
        className={cn(
          'size-2.5 shrink-0 rounded-full',
          lit ? 'bg-(--tone)' : 'border-[1.5px] border-muted',
          !lamp.online && 'border-dashed opacity-55',
        )}
        style={lit ? toneStyle(tone) : undefined}
      />
      <span
        className={cn(
          'min-w-0 flex-1 truncate leading-[18px] font-medium',
          lit ? 'text-foreground' : 'text-muted',
          !lamp.online && 'opacity-55',
        )}
      >
        {lamp.name}
      </span>
      <span className="w-20 shrink-0 text-right text-caption leading-4 text-muted">
        {lamp.online ? (lamp.power ? 'Acesa' : 'Apagada') : 'Offline'}
      </span>
    </li>
  )
}
