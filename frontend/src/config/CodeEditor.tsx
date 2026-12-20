// Plain <textarea> with a line gutter (owner decision: no editor library). The
// box grows with the text, so there is no inner vertical scroll and the gutter
// needs no scroll sync; long lines scroll horizontally inside the textarea.
// Problem lines get a danger band behind the text and a danger line number.

import { useLayoutEffect, type RefObject } from 'react'
import { cn } from '@/lib/utils'
import { lineCount } from './config'

export interface EditorMetrics {
  lineHeight: number
  paddingY: number
  fontSize: number
  gutter: number
  gutterPadding: number
}

export const METRICS: Record<'mobile' | 'desktop', EditorMetrics> = {
  mobile: { lineHeight: 20, paddingY: 14, fontSize: 12, gutter: 36, gutterPadding: 10 },
  desktop: { lineHeight: 24, paddingY: 18, fontSize: 14, gutter: 52, gutterPadding: 14 },
}

/** Top of a line's band inside the box. */
export function bandTop(metrics: EditorMetrics, line: number): number {
  return metrics.paddingY + (line - 1) * metrics.lineHeight
}

export interface CodeEditorProps {
  value: string
  onChange: (value: string) => void
  variant: 'mobile' | 'desktop'
  /** 1-based lines with a problem (already clamped to the text). */
  problemLines: ReadonlySet<number>
  textareaRef: RefObject<HTMLTextAreaElement | null>
}

export function CodeEditor({
  value,
  onChange,
  variant,
  problemLines,
  textareaRef,
}: CodeEditorProps) {
  const metrics = METRICS[variant]
  const lines = lineCount(value)

  // Fit the height to the lines, plus the horizontal scrollbar if it takes room.
  useLayoutEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = ''
    const scrollbar = Math.max(el.offsetHeight - el.clientHeight, 0)
    el.style.height = `${lines * metrics.lineHeight + scrollbar}px`
  }, [lines, metrics.lineHeight, textareaRef])

  return (
    <div
      className="relative rounded-md bg-surface focus-within:outline-2 focus-within:outline-accent"
      style={{ paddingTop: metrics.paddingY, paddingBottom: metrics.paddingY }}
    >
      {[...problemLines].map((line) => (
        <div
          key={line}
          aria-hidden
          data-problem-line={line}
          className="absolute inset-x-0 border-l-2 border-danger bg-[color-mix(in_srgb,var(--color-danger)_14%,transparent)]"
          style={{ top: bandTop(metrics, line), height: metrics.lineHeight }}
        />
      ))}
      <div className="relative flex">
        <div
          aria-hidden
          className="shrink-0 text-right font-mono select-none"
          style={{
            width: metrics.gutter,
            paddingRight: metrics.gutterPadding,
            fontSize: metrics.fontSize,
            lineHeight: `${metrics.lineHeight}px`,
          }}
        >
          {Array.from({ length: lines }, (_, i) => {
            const problem = problemLines.has(i + 1)
            return (
              <div
                key={i}
                data-line-number={i + 1}
                className={cn(problem ? 'font-semibold text-danger' : 'text-muted opacity-60')}
              >
                {i + 1}
              </div>
            )
          })}
        </div>
        <textarea
          ref={textareaRef}
          aria-label="Editor de YAML"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          wrap="off"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          rows={lines}
          className="block min-w-0 flex-1 resize-none overflow-x-auto overflow-y-hidden bg-transparent p-0 pr-3 font-mono font-normal whitespace-pre text-foreground outline-none"
          style={{ fontSize: metrics.fontSize, lineHeight: `${metrics.lineHeight}px` }}
        />
      </div>
    </div>
  )
}
