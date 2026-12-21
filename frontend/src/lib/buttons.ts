import { cn } from './utils'

/** The full-width accent button (Paper: Home / Erro, Onboarding). */
export const PRIMARY_BUTTON = cn(
  'flex h-[52px] w-full items-center justify-center gap-2.5 rounded-[26px] bg-accent px-5 text-body leading-[18px] font-semibold text-on-accent',
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
)

// A plain string, not cn: tailwind-merge takes `text-body` for a color and
// drops it next to `text-foreground`.
/** The full-width surface button, second to PRIMARY_BUTTON (Paper: Button secondary). */
export const SECONDARY_BUTTON = [
  'flex h-[52px] w-full items-center justify-center gap-2.5 rounded-[26px] bg-surface px-5 text-body leading-[18px] font-semibold text-foreground',
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
].join(' ')
