// Lamp control (Paper: mobile control screen and the desktop 520px panel).
// White | Color toggle (only for lamps with color), brightness in 5 steps,
// temperature in 5 steps in white mode or the color wheel in color mode.
// Off: sliders keep working with their off look, plus a notice. Offline:
// everything at 0.4 and not interactive, plus a notice.

import { ChevronLeft, Info, WifiOff } from 'lucide-react'
import type { Color, Lamp, LampCommand, Mode } from '@/api/types'
import { PowerButton } from '@/home/PowerButton'
import { sliderFill } from '@/lib/color'
import {
  TEMPERATURE_STEPS,
  brightnessStepName,
  nearestStepIndex,
  temperatureStepName,
} from '@/lib/steps'
import { cn } from '@/lib/utils'
import { ColorWheel } from './ColorWheel'
import { BrightnessSlider, TemperatureSlider } from './sliders'

/** The color sent when switching to "Cor" and the lamp has none yet. */
export const DEFAULT_COLOR: Color = { h: 30, s: 100 }

export interface LampControlProps {
  lamp: Lamp
  roomName: string
  variant: 'mobile' | 'desktop'
  onBack?: () => void
  onCommand: (change: LampCommand) => void
}

const LABEL = 'text-caption leading-4 font-medium tracking-[0.04em] text-muted'

function BackButton({ onBack }: { onBack?: () => void }) {
  return (
    <button
      type="button"
      aria-label="Voltar"
      onClick={onBack}
      className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-surface text-foreground focus-visible:outline-2 focus-visible:outline-accent"
    >
      <ChevronLeft size={20} aria-hidden />
    </button>
  )
}

function SectionHeader({ label, value, off }: { label: string; value: string; off: boolean }) {
  return (
    <div className="flex items-baseline justify-between">
      <span className={LABEL}>{label}</span>
      <span
        className={cn(
          'text-body leading-[18px] font-medium',
          off ? 'text-muted' : 'text-foreground',
        )}
      >
        {value}
      </span>
    </div>
  )
}

function ModeToggle({
  mode,
  disabled,
  onChange,
}: {
  mode: Mode
  disabled: boolean
  onChange: (mode: Mode) => void
}) {
  const options: { mode: Mode; label: string }[] = [
    { mode: 'white', label: 'Branco' },
    { mode: 'color', label: 'Cor' },
  ]
  return (
    <div role="group" aria-label="Modo" className="flex h-12 rounded-pill bg-surface p-1">
      {options.map((option) => {
        const selected = option.mode === mode
        return (
          <button
            key={option.mode}
            type="button"
            aria-pressed={selected}
            disabled={disabled}
            onClick={() => {
              if (!selected) onChange(option.mode)
            }}
            className={cn(
              'flex-1 rounded-pill text-body leading-[18px] transition-colors',
              'focus-visible:outline-2 focus-visible:outline-accent',
              selected ? 'bg-foreground font-semibold text-background' : 'font-medium text-muted',
            )}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}

function OffNotice({ className }: { className?: string }) {
  return (
    <div className={className}>
      <div className="flex gap-2.5 rounded-md border border-border px-4 py-3.5">
        <Info size={18} className="shrink-0 text-muted" aria-hidden />
        <p className="text-caption leading-[18px] text-muted">
          Você pode fazer ajustes agora. Eles são aplicados quando a lâmpada acender.
        </p>
      </div>
    </div>
  )
}

function OfflineNotice({ className }: { className?: string }) {
  return (
    <div className={className}>
      <div role="note" className="flex gap-3 rounded-md bg-surface px-4 py-3.5">
        <WifiOff size={20} className="mt-px shrink-0 text-muted" aria-hidden />
        <div className="flex flex-col gap-0.5">
          <p className="text-body leading-[18px] font-semibold text-foreground">Lâmpada offline</p>
          <p className="text-caption leading-[18px] text-muted">
            Tentando reconectar. Os controles voltam quando ela responder.
          </p>
        </div>
      </div>
    </div>
  )
}

function statusOf(lamp: Lamp): string {
  if (!lamp.online) return 'offline'
  return lamp.power ? 'online' : 'apagada'
}

export function LampControl({ lamp, roomName, variant, onBack, onCommand }: LampControlProps) {
  const mobile = variant === 'mobile'
  const offline = !lamp.online
  const off = lamp.online && !lamp.power
  const mode: Mode = lamp.supports_color && lamp.mode === 'color' ? 'color' : 'white'
  const color = lamp.color ?? DEFAULT_COLOR
  const tempStep = TEMPERATURE_STEPS[nearestStepIndex(TEMPERATURE_STEPS, lamp.color_temp)]!.value
  const tone = mode === 'color' ? sliderFill(color) : `var(--color-temp-${tempStep})`

  const changeMode = (next: Mode) => {
    onCommand(next === 'color' ? { color } : { color_temp: lamp.color_temp })
  }

  return (
    <div
      className={cn(
        mobile
          ? 'flex min-h-dvh flex-col bg-background px-6 pt-3 pb-6 text-foreground'
          : 'w-[520px] rounded-xl border border-border p-9',
      )}
    >
      <header className="flex items-center gap-3">
        {mobile && <BackButton onBack={onBack} />}
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h1 className="truncate text-title leading-[22px] font-semibold text-foreground">
            {lamp.name}
          </h1>
          <p className="text-caption leading-4 text-muted">
            {roomName} · {statusOf(lamp)}
          </p>
        </div>
        <PowerButton
          name={lamp.name}
          on={lamp.online && lamp.power}
          disabled={offline}
          busy={false}
          onToggle={() => onCommand({ power: !lamp.power })}
        />
      </header>
      {offline && <OfflineNotice className={mobile ? 'pt-5' : 'pt-6'} />}
      <div className={cn(offline && 'pointer-events-none opacity-40')}>
        <section
          aria-label="Brilho"
          className={cn('flex flex-col', mobile ? 'gap-5 pt-11' : 'gap-3.5 pt-9')}
        >
          <SectionHeader label="BRILHO" value={brightnessStepName(lamp.brightness)} off={off} />
          <BrightnessSlider
            value={lamp.brightness}
            tone={tone}
            off={off}
            disabled={offline}
            onChange={(brightness) => onCommand({ brightness })}
          />
        </section>
        {lamp.supports_color && (
          <div className={mobile ? 'pt-10' : 'pt-8'}>
            <ModeToggle mode={mode} disabled={offline} onChange={changeMode} />
          </div>
        )}
        {mode === 'white' ? (
          <section
            aria-label="Temperatura"
            className={cn(
              'flex flex-col',
              mobile ? 'gap-3.5' : 'gap-3 pt-8',
              mobile && (lamp.supports_color ? 'pt-9' : 'pt-10'),
            )}
          >
            <SectionHeader
              label="TEMPERATURA"
              value={temperatureStepName(lamp.color_temp)}
              off={off}
            />
            <TemperatureSlider
              value={lamp.color_temp}
              off={off}
              disabled={offline}
              onChange={(color_temp) => onCommand({ color_temp })}
              labelsGapClassName={mobile ? 'gap-3.5' : 'gap-3'}
            />
          </section>
        ) : (
          <section aria-label="Cor" className="flex flex-col items-center gap-5 pt-8">
            <ColorWheel
              color={color}
              disabled={offline}
              onChange={(next) => onCommand({ color: next })}
            />
          </section>
        )}
      </div>
      {off && <OffNotice className={mobile ? 'mt-auto pt-6' : 'pt-8'} />}
    </div>
  )
}

function Bar({ className }: { className: string }) {
  return <span aria-hidden className={cn('block rounded-[8px] bg-border', className)} />
}

/** Mobile control screen while the lamp is not in the state yet. */
export function LampControlSkeleton({ onBack }: { onBack: () => void }) {
  return (
    <main aria-busy="true" className="flex min-h-dvh flex-col bg-background px-6 pt-3 pb-6">
      <div className="flex items-center gap-3">
        <BackButton onBack={onBack} />
        <div className="flex flex-1 flex-col gap-2">
          <Bar className="h-4 w-[150px]" />
          <Bar className="h-3 w-[90px]" />
        </div>
        <span aria-hidden className="size-[52px] rounded-full bg-border" />
      </div>
      <div className="flex flex-col gap-7 pt-[46px]">
        <div className="flex items-center justify-between">
          <Bar className="h-3 w-14" />
          <Bar className="h-3.5 w-16" />
        </div>
        <span aria-hidden className="h-7 rounded-pill bg-border" />
      </div>
      <span aria-hidden className="mt-12 h-12 rounded-pill bg-border" />
      <div className="flex flex-col gap-7 pt-11">
        <div className="flex items-center justify-between">
          <Bar className="h-3 w-[104px]" />
          <Bar className="h-3.5 w-[84px]" />
        </div>
        <span aria-hidden className="h-7 rounded-pill bg-border" />
      </div>
      <p className="pt-10 text-center text-caption leading-4 text-muted">Lendo a lâmpada…</p>
    </main>
  )
}
