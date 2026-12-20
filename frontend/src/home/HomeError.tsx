// Home when GET /api/state fails and there are no rooms to show (Paper: Home /
// Erro). Network, 5xx (503 included) and timeouts offer "Tentar de novo" and
// retry by themselves (App); a missing (404) or invalid (422) config points to
// the editor and recovers on config.reloaded.

import { FilePlus, FileX, RefreshCw, WifiOff, type LucideIcon } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { ConfigReportError, type ApiError } from '@/api/errors'
import type { ConfigIssue } from '@/api/types'
import { cn } from '@/lib/utils'
import { HomeHeader } from './HomeHeader'
import { HomeLayout } from './HomeLayout'
import { homeErrorKind, isTransient, type HomeErrorKind } from './errorKind'

const COPY: Record<HomeErrorKind, { icon: LucideIcon; tone: string; title: string; body: string }> =
  {
    network: {
      icon: WifiOff,
      tone: 'text-danger',
      title: 'Não foi possível carregar a casa',
      body: 'Sem conexão com o Smarthouse. Confira a rede e tente de novo.',
    },
    server: {
      icon: WifiOff,
      tone: 'text-danger',
      title: 'Não foi possível carregar a casa',
      body: 'O Smarthouse não respondeu. Tente de novo.',
    },
    missing: {
      icon: FilePlus,
      tone: 'text-accent',
      title: 'Ainda não há configuração',
      body: 'Monte seus cômodos e lâmpadas no editor de YAML. A casa aparece aqui assim que você sincronizar.',
    },
    invalid: {
      icon: FileX,
      tone: 'text-danger',
      title: 'A configuração tem erros',
      body: 'O config.yaml salvo não é válido, então a casa não pode ser montada. Corrija no editor.',
    },
  }

/** "Linha 3 · 1 de 2 problemas", dropping the parts that do not apply. */
export function issueLocation(issue: ConfigIssue, count: number): string {
  const parts: string[] = []
  if (issue.line !== null) parts.push(`Linha ${issue.line}`)
  if (count > 1) parts.push(`1 de ${count} problemas`)
  return parts.join(' · ')
}

const BUTTON = cn(
  'flex h-[52px] w-full items-center justify-center gap-2.5 rounded-[26px] bg-accent px-5 text-body leading-[18px] font-semibold text-on-accent',
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
)

export interface HomeErrorProps {
  error: ApiError
  today: Date
  /** Resolves when the refetch settled; extra clicks meanwhile are ignored. */
  onRetry: () => Promise<void>
  onOpenConfig: () => void
  topBar?: ReactNode
}

export function HomeError({ error, today, onRetry, onOpenConfig, topBar }: HomeErrorProps) {
  const [retrying, setRetrying] = useState(false)
  const kind = homeErrorKind(error)
  const { icon: Icon, tone, title, body } = COPY[kind]
  const issues = kind === 'invalid' ? (error as ConfigReportError).report.issues : []
  const first = issues[0]
  const location = first ? issueLocation(first, issues.length) : ''
  const transient = isTransient(kind)

  const retry = () => {
    if (retrying) return
    setRetrying(true)
    void onRetry().finally(() => setRetrying(false))
  }

  return (
    <HomeLayout topBar={topBar} panel={null}>
      <HomeHeader today={today} onOpenConfig={onOpenConfig} />
      <div className="px-6 pt-1">
        <div role="alert" className="flex flex-col items-start gap-3 rounded-md bg-surface p-6">
          <Icon size={24} strokeWidth={2} className={tone} aria-hidden />
          <div className="flex flex-col gap-1">
            <h2 className="text-title leading-[22px] font-semibold text-foreground">{title}</h2>
            <p className="text-body leading-5 text-muted">{body}</p>
          </div>
          {first && (
            <div className="flex w-full flex-col gap-1 border-t border-border pt-3">
              {location && (
                <p className="text-caption leading-[18px] font-medium text-muted">{location}</p>
              )}
              <p className="font-mono text-caption leading-5 break-words text-foreground">
                {first.message}
              </p>
            </div>
          )}
        </div>
      </div>
      <div className="flex flex-col gap-3 px-6 pt-4">
        {transient ? (
          <>
            <button type="button" aria-busy={retrying} onClick={retry} className={BUTTON}>
              <RefreshCw size={18} strokeWidth={2.2} aria-hidden />
              Tentar de novo
            </button>
            <p className="text-center text-caption leading-[18px] text-muted">
              A casa aparece sozinha quando o Smarthouse voltar.
            </p>
          </>
        ) : (
          <button type="button" onClick={onOpenConfig} className={BUTTON}>
            Abrir configuração
          </button>
        )}
      </div>
    </HomeLayout>
  )
}
