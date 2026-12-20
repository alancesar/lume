import { Lightbulb } from 'lucide-react'

/** Desktop right panel until a lamp is chosen; its content is #40. */
export function EmptyPanel() {
  return (
    <div className="flex h-[452px] w-[520px] flex-col items-center justify-center gap-3 rounded-[28px] border border-dashed border-border p-9 text-center">
      <Lightbulb size={28} className="text-muted" aria-hidden />
      <p className="text-body leading-5 font-medium text-foreground">Escolha uma lâmpada</p>
      <p className="max-w-[260px] text-caption leading-[18px] text-muted">
        Brilho e temperatura aparecem aqui.
      </p>
    </div>
  )
}
