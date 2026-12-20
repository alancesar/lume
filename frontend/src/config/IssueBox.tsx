// The issues of a validate or a 422 PUT. Messages are the backend's, as is
// (owner decision: no translation). Issues with a position are buttons that
// jump to the line. Mobile stacks label over message; desktop puts them side
// by side with a 148px label column.

import { CircleAlert } from 'lucide-react'
import type { ConfigIssue } from '@/api/types'
import { cn } from '@/lib/utils'
import { issueLabel, problemsHeading } from './config'

export interface IssueBoxProps {
  issues: ConfigIssue[]
  variant: 'mobile' | 'desktop'
  onJump: (issue: ConfigIssue) => void
}

const DANGER_14 = 'bg-[color-mix(in_srgb,var(--color-danger)_14%,transparent)]'
const DANGER_20_BORDER = 'border-[color-mix(in_srgb,var(--color-danger)_20%,transparent)]'

function IssueContent({ issue, desktop }: { issue: ConfigIssue; desktop: boolean }) {
  const label = issueLabel(issue)
  return (
    <>
      {(label || desktop) && (
        <span
          className={cn(
            'text-caption leading-5 font-semibold text-danger',
            desktop && 'w-[148px] shrink-0',
          )}
        >
          {label}
        </span>
      )}
      <span className="min-w-0 font-mono text-caption leading-5 break-words text-foreground">
        {issue.message}
      </span>
    </>
  )
}

export function IssueBox({ issues, variant, onJump }: IssueBoxProps) {
  const desktop = variant === 'desktop'
  const jumpable = issues.some((issue) => issue.line !== null)
  const row = cn(
    'flex min-h-11 w-full text-left',
    desktop ? 'flex-row gap-4 py-3 pr-4 pl-[46px]' : 'flex-col gap-1 py-2.5 pr-3.5 pl-11',
  )
  return (
    <section aria-label="Problemas" className={cn('rounded-[14px] py-1', DANGER_14)}>
      <div className="flex items-center gap-3 px-3.5 py-2.5">
        <CircleAlert size={18} className="shrink-0 text-danger" aria-hidden />
        <h2 className="flex-1 text-body leading-5 font-semibold text-foreground">
          {problemsHeading(issues.length)}
        </h2>
        {desktop && jumpable && (
          <span className="shrink-0 text-caption leading-[18px] text-muted">
            Clique para ir à linha
          </span>
        )}
      </div>
      <ul>
        {issues.map((issue, index) => (
          <li key={index} className={cn('border-t', DANGER_20_BORDER)}>
            {issue.line !== null ? (
              <button
                type="button"
                onClick={() => onJump(issue)}
                className={cn(row, 'focus-visible:outline-2 focus-visible:outline-accent')}
              >
                <IssueContent issue={issue} desktop={desktop} />
              </button>
            ) : (
              <div className={row}>
                <IssueContent issue={issue} desktop={desktop} />
              </div>
            )}
          </li>
        ))}
      </ul>
      {!desktop && jumpable && (
        <p className="pr-3.5 pb-2.5 pl-11 text-caption leading-[18px] text-muted">
          Toque em um problema para ir à linha.
        </p>
      )}
    </section>
  )
}
