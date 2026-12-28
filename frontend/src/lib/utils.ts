import { clsx, type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

// The `--text-*` sizes of index.css. Without them tailwind-merge takes `text-body`
// for a color and drops it next to one.
const twMerge = extendTailwindMerge({
  extend: { theme: { text: ['caption', 'body', 'title', 'headline', 'display'] } },
})

/** Join class names, letting later Tailwind classes win (shadcn helper). */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs))
}
