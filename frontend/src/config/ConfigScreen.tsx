// "Configuração": the raw YAML editor (Paper: Mobile 390 and Desktop 1440).
// Mobile stacks header, code, issues, banners, the sync button and the
// unassigned panel; desktop has the top bar, an editor column up to 800px wide
// and the unassigned panel. Below 1280px the panel, the gaps and the sync button
// get tighter, so the header keeps one row and the page never overflows. The
// editor state comes from App (useConfigEditor), so the draft survives leaving
// this screen.

import { ChevronLeft, FileDiff, FilePlus, FileX, LoaderCircle, RefreshCw } from 'lucide-react'
import { useMemo, useRef, type ReactNode } from 'react'
import type { ConfigIssue } from '@/api/types'
import { cn } from '@/lib/utils'
import { CodeEditor } from './CodeEditor'
import { lineCount, offsetOf } from './config'
import { IssueBox } from './IssueBox'
import { StatusPill } from './StatusPill'
import { UnassignedPanel } from './UnassignedPanel'
import type { ConfigEditor, LoadError } from './useConfigEditor'

export interface ConfigScreenProps {
  editor: ConfigEditor
  variant: 'mobile' | 'desktop'
  /** Mobile "Voltar". */
  onBack?: () => void
  /** "Importar da Tuya Cloud". */
  onImport: () => void
  /** Desktop top bar. */
  topBar?: ReactNode
}

const BANNER_BUTTON =
  'h-10 rounded-[20px] px-3.5 text-caption font-semibold focus-visible:outline-2 focus-visible:outline-accent'

function Banner({
  icon,
  title,
  body,
  alert = false,
  actions,
}: {
  icon: ReactNode
  title: string
  body: string
  alert?: boolean
  actions?: ReactNode
}) {
  return (
    <div
      role={alert ? 'alert' : undefined}
      className="flex flex-col gap-3 rounded-[14px] border border-border bg-surface p-3.5"
    >
      <div className="flex gap-3">
        <span className="mt-px shrink-0">{icon}</span>
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="text-body leading-5 font-semibold text-foreground">{title}</p>
          <p className="text-caption leading-[18px] text-muted">{body}</p>
        </div>
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  )
}

function Banners({ editor }: { editor: ConfigEditor }) {
  if (editor.phase !== 'ready') return null
  if (editor.conflict !== null) {
    return (
      <Banner
        alert
        icon={<FileDiff size={18} className="text-accent-text" aria-hidden />}
        title="O arquivo mudou fora deste editor"
        body="Suas edições ainda não foram sincronizadas. Se sincronizar, elas substituem a versão nova."
        actions={
          <>
            <button
              type="button"
              onClick={editor.acceptTheirs}
              className={cn(BANNER_BUTTON, 'bg-background text-foreground')}
            >
              Usar versão nova
            </button>
            <button
              type="button"
              onClick={editor.keepMine}
              className={cn(BANNER_BUTTON, 'text-accent-text')}
            >
              Manter as minhas
            </button>
          </>
        }
      />
    )
  }
  if (editor.missing) {
    return (
      <Banner
        icon={<FilePlus size={18} className="text-accent-text" aria-hidden />}
        title="Ainda não há configuração"
        body="Comece por este modelo: troque o [] pelos trechos das lâmpadas abaixo. O arquivo é criado ao sincronizar."
      />
    )
  }
  return null
}

const SKELETON_BARS: { width: number; indent: number }[] = [
  { width: 64, indent: 0 },
  { width: 120, indent: 16 },
  { width: 150, indent: 32 },
  { width: 96, indent: 32 },
  { width: 180, indent: 48 },
  { width: 210, indent: 48 },
]

function CodeSkeleton() {
  return (
    <div aria-hidden className="flex h-[288px] flex-col rounded-md bg-surface py-[18px] pr-6 pl-9">
      {SKELETON_BARS.map(({ width, indent }, i) => (
        <div key={i} className="flex h-5 items-center">
          <span className="h-2 rounded-[4px] bg-border" style={{ width, marginLeft: indent }} />
        </div>
      ))}
    </div>
  )
}

const LOAD_ERROR_BODY: Record<LoadError['kind'], string> = {
  network: 'Sem conexão com o Lume. Confira a rede e tente de novo.',
  server: 'O Lume não respondeu. Tente de novo.',
  unreadable: 'Não foi possível ler o arquivo. Corrija o config.yaml e tente de novo.',
}

function LoadFailure({ error }: { error: LoadError | null }) {
  const kind = error?.kind ?? 'server'
  return (
    <div className="flex flex-col items-start gap-3 rounded-md bg-surface p-6">
      <FileX size={24} className="text-danger" aria-hidden />
      <div className="flex flex-col gap-1">
        <p className="text-title leading-[22px] font-semibold text-foreground">
          Não foi possível abrir a configuração
        </p>
        <p className="text-body leading-5 text-muted">{LOAD_ERROR_BODY[kind]}</p>
        {error?.messages.map((message, i) => (
          <p key={i} className="font-mono text-caption leading-5 break-words text-foreground">
            {message}
          </p>
        ))}
      </div>
    </div>
  )
}

function SyncButton({
  editor,
  icon,
  className,
}: {
  editor: ConfigEditor
  /** Paper: the mobile button has RefreshCw, the desktop one has no icon. */
  icon: boolean
  className?: string
}) {
  const failed = editor.phase === 'failed'
  const loading = editor.phase === 'loading'
  const busy = editor.syncing
  return (
    <button
      type="button"
      disabled={loading}
      aria-busy={busy}
      onClick={failed ? editor.retryLoad : editor.sync}
      className={cn(
        'flex h-[52px] items-center justify-center gap-2.5 rounded-[26px] bg-accent px-5 text-body leading-[18px] font-semibold text-on-accent',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
        loading && 'opacity-40',
        className,
      )}
    >
      {busy ? (
        <LoaderCircle size={18} className="animate-spin" aria-hidden />
      ) : (
        icon && <RefreshCw size={18} aria-hidden />
      )}
      {failed ? 'Tentar de novo' : busy ? 'Sincronizando…' : 'Validar e sincronizar'}
    </button>
  )
}

export function ConfigScreen({ editor, variant, onBack, onImport, topBar }: ConfigScreenProps) {
  const textarea = useRef<HTMLTextAreaElement | null>(null)
  const box = useRef<HTMLDivElement | null>(null)
  const mobile = variant === 'mobile'

  const lines = lineCount(editor.text)
  const problemLines = useMemo(
    () =>
      new Set(
        editor.issues
          .filter((issue) => issue.line !== null)
          .map((issue) => Math.min(Math.max(issue.line!, 1), lines)),
      ),
    [editor.issues, lines],
  )

  const jump = (issue: ConfigIssue) => {
    const el = textarea.current
    if (!el || issue.line === null) return
    const offset = offsetOf(editor.text, issue.line, issue.column ?? 1)
    el.focus()
    el.setSelectionRange(offset, offset)
    const line = Math.min(Math.max(issue.line, 1), lines)
    box.current
      ?.querySelector(`[data-problem-line="${line}"]`)
      ?.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
  }

  const code =
    editor.phase === 'loading' ? (
      <CodeSkeleton />
    ) : editor.phase === 'failed' ? (
      <LoadFailure error={editor.loadError} />
    ) : (
      <div ref={box}>
        <CodeEditor
          value={editor.text}
          onChange={editor.setText}
          variant={variant}
          problemLines={problemLines}
          textareaRef={textarea}
        />
      </div>
    )

  const issues = editor.phase === 'ready' && editor.issues.length > 0 && (
    <IssueBox issues={editor.issues} variant={variant} onJump={jump} />
  )
  const panel = editor.phase !== 'failed' && (
    <UnassignedPanel devices={editor.unassigned} variant={variant} onImport={onImport} />
  )
  const hasBanner = editor.phase === 'ready' && (editor.conflict !== null || editor.missing)
  const banners = hasBanner && <Banners editor={editor} />
  const pill = editor.status && <StatusPill status={editor.status} />

  if (mobile) {
    return (
      <main className="min-h-dvh bg-background pb-10 text-foreground">
        <header className="flex items-center gap-3 px-6 pt-3">
          <button
            type="button"
            aria-label="Voltar"
            onClick={onBack}
            className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-surface text-foreground focus-visible:outline-2 focus-visible:outline-accent"
          >
            <ChevronLeft size={20} aria-hidden />
          </button>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <h1 className="text-title leading-[22px] font-semibold">Editor de YAML</h1>
            <p className="text-caption leading-4 text-muted">config.yaml</p>
          </div>
          {pill}
        </header>
        <div className="mt-5 px-6">{code}</div>
        {issues && <div className="px-6 pt-3">{issues}</div>}
        {banners && <div className="px-6 pt-3">{banners}</div>}
        <div className="mt-4 px-6">
          <SyncButton editor={editor} icon className="w-full" />
        </div>
        {panel && <div className="mt-8 px-6">{panel}</div>}
      </main>
    )
  }

  return (
    <div className="min-h-dvh bg-background text-foreground">
      {topBar}
      <div className="flex justify-center gap-8 px-12 pt-10 pb-[120px] xl:gap-12">
        <main className="flex w-[800px] min-w-0 flex-col gap-5">
          <header className="flex items-center gap-3 xl:gap-4">
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <h1 className="text-headline leading-9 font-bold tracking-[-0.02em] whitespace-nowrap">
                Editor de YAML
              </h1>
              <p className="text-caption leading-4 text-muted">config.yaml</p>
            </div>
            {pill}
            <SyncButton
              editor={editor}
              icon={false}
              className="w-[180px] shrink-0 px-4 whitespace-nowrap xl:w-60 xl:px-5"
            />
          </header>
          {code}
          {issues}
          {banners}
        </main>
        <aside className="w-[320px] shrink-0 pt-1.5 xl:w-[380px]">{panel}</aside>
      </div>
    </div>
  )
}
