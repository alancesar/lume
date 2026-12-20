// Pure helpers of the YAML editor: positions, the copied snippet, the size cap
// and the pt-BR counts.

import type { ConfigIssue } from '@/api/types'

/** What a 404 (no config file yet) starts the editor with. */
export const NEW_CONFIG_TEMPLATE = 'rooms:\n  - id: casa\n    name: Casa\n    lamps: []\n'

/** The backend cap on the whole JSON body of /api/config (64 KiB). */
export const MAX_BODY_BYTES = 64 * 1024

export function bodyTooLarge(text: string): boolean {
  return new TextEncoder().encode(JSON.stringify({ text })).length > MAX_BODY_BYTES
}

export function lineCount(text: string): number {
  return text.split('\n').length
}

/**
 * Text offset (UTF-16) of a 1-based line and column, clamped to the text.
 * The backend counts columns in code points (PyYAML), so a non-BMP character
 * is one column here too.
 */
export function offsetOf(text: string, line: number, column: number): number {
  const lines = text.split('\n')
  const target = Math.min(Math.max(line, 1), lines.length)
  let offset = 0
  for (let i = 0; i < target - 1; i++) offset += lines[i]!.length + 1
  const points = Array.from(lines[target - 1]!)
  const before = points.slice(0, Math.min(Math.max(column, 1), points.length + 1) - 1)
  return offset + before.join('').length
}

/** Lamp id for the snippet: the last 6 characters of the device id, as a slug. */
export function slugFromDevice(device: string): string {
  const slug = device
    .slice(-6)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return slug || 'lampada'
}

/** A lamp entry ready to paste under `lamps:` of a room. */
export function snippetFor(device: string): string {
  return [
    `      - id: ${slugFromDevice(device)}`,
    '        name: Lâmpada nova',
    `        device: ${device}`,
    '',
  ].join('\n')
}

export function problemsHeading(count: number): string {
  return `${count} ${count === 1 ? 'problema' : 'problemas'}. Nada foi sincronizado.`
}

export function unassignedCount(count: number): string {
  if (count === 0) return 'Nenhuma'
  return `${count} ${count === 1 ? 'lâmpada' : 'lâmpadas'}`
}

/** "Linha L, coluna C", else "Em a › b", else null (nothing to point at). */
export function issueLabel(issue: ConfigIssue): string | null {
  if (issue.line !== null) return `Linha ${issue.line}, coluna ${issue.column ?? 1}`
  if (issue.path.length > 0) return `Em ${issue.path.join(' › ')}`
  return null
}
