// State of the YAML editor (PRD 01 sections 4 and 6, ADR-06, ADR-11).
//
// Load: GET /api/config, then a background validate fills the unassigned panel
// and the first status. A 404 starts from a template ("Sem arquivo"); the PUT
// creates the file. Sync: validate, then PUT; issues stop before the PUT, and a
// 422 from the PUT lands in the same issue box. 413, network and 5xx toast and
// keep the edits. On config.reloaded (`reloads` changes) the text is fetched
// again: replaced quietly when there are no edits or it equals the edits (our
// own PUT), otherwise kept aside behind the conflict banner. The reload of a
// text we sent is ours: never a conflict, even if the user typed during the sync.
//
// The hook lives in App, above the screen, so the draft survives navigation and
// reloads are handled while the editor is closed. It loads lazily, the first
// time `active` is true. Line ends are normalized to \n on load, so the
// backend's line/column match the textarea value.

import { useCallback, useEffect, useRef, useState } from 'react'
import { getConfig, putConfig, validateConfig } from '@/api/client'
import { ConfigReportError, NetworkError, NotFoundError, PayloadTooLargeError } from '@/api/errors'
import type { ConfigIssue, ConfigReport } from '@/api/types'
import { showErrorToast, showToast } from '@/components/ui/toast'
import { NEW_CONFIG_TEMPLATE, bodyTooLarge } from './config'

export type Phase = 'loading' | 'failed' | 'ready'
export type Status = 'synced' | 'changed' | 'syncing' | 'invalid' | 'missing'

export type LoadErrorKind = 'network' | 'server' | 'unreadable'

export interface LoadError {
  kind: LoadErrorKind
  /** Backend messages as-is (unreadable file). */
  messages: string[]
}

export interface ConfigEditor {
  phase: Phase
  /** Why the load failed (phase "failed"). */
  loadError: LoadError | null
  /** There are edits not synced yet. */
  dirty: boolean
  text: string
  setText: (text: string) => void
  /** null until known (status pill hidden while loading). */
  status: Status | null
  /** No config file yet (404): the template is shown with its banner. */
  missing: boolean
  issues: ConfigIssue[]
  /** null while loading (skeleton). */
  unassigned: string[] | null
  syncing: boolean
  /** The newer server text held back by the conflict banner. */
  conflict: string | null
  sync: () => void
  retryLoad: () => void
  acceptTheirs: () => void
  keepMine: () => void
  /** Lamps were stored: ask again which ones are not in the text. */
  refreshUnassigned: () => void
}

const SYNC_TOAST = 'config-sync'

function normalize(text: string): string {
  return text.replace(/\r\n?/g, '\n')
}

function loadErrorOf(cause: unknown): LoadError {
  if (cause instanceof NetworkError) return { kind: 'network', messages: [] }
  if (cause instanceof ConfigReportError) {
    return { kind: 'unreadable', messages: cause.report.issues.map((issue) => issue.message) }
  }
  return { kind: 'server', messages: [] }
}

export function useConfigEditor(reloads: number, active: boolean): ConfigEditor {
  const [phase, setPhase] = useState<Phase>('loading')
  const [loadError, setLoadError] = useState<LoadError | null>(null)
  const [text, setTextState] = useState('')
  // The server text the edits are compared with; the template when missing.
  const [baseline, setBaseline] = useState('')
  const [missing, setMissing] = useState(false)
  const [issues, setIssues] = useState<ConfigIssue[]>([])
  const [unassigned, setUnassigned] = useState<string[] | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [conflict, setConflict] = useState<string | null>(null)

  // Latest values for the async callbacks.
  const live = useRef({ text, baseline, phase, syncing })
  useEffect(() => {
    live.current = { text, baseline, phase, syncing }
  })
  const loadSeq = useRef(0)
  const validateSeq = useRef(0)
  const started = useRef(false)
  // The last text we PUT: its config.reloaded is ours, never a conflict.
  const lastSent = useRef<string | null>(null)

  const applyUnassigned = useCallback((report: ConfigReport) => {
    // A text that does not parse reports no unassigned devices: keep the last list.
    setUnassigned((last) =>
      report.valid || report.unassigned.length > 0 || last === null ? report.unassigned : last,
    )
  }, [])

  const applyReport = useCallback(
    (report: ConfigReport) => {
      setIssues(report.issues)
      applyUnassigned(report)
    },
    [applyUnassigned],
  )

  const validateInBackground = useCallback(
    (value: string) => {
      const seq = ++validateSeq.current
      validateConfig(value).then(
        (report) => {
          if (seq === validateSeq.current) applyReport(report)
        },
        () => {
          if (seq === validateSeq.current) setUnassigned((last) => last ?? [])
        },
      )
    },
    [applyReport],
  )

  const show = useCallback(
    (value: string, isMissing: boolean) => {
      live.current = { ...live.current, text: value, baseline: value }
      setTextState(value)
      setBaseline(value)
      setMissing(isMissing)
      setIssues([])
      setConflict(null)
      setLoadError(null)
      setPhase('ready')
      validateInBackground(value)
    },
    [validateInBackground],
  )

  // GET /api/config into the editor; no synchronous state change, so effects can call it.
  const fetchConfig = useCallback(() => {
    const seq = ++loadSeq.current
    getConfig().then(
      ({ text: value }) => {
        if (seq === loadSeq.current) show(normalize(value), false)
      },
      (cause: unknown) => {
        if (seq !== loadSeq.current) return
        if (cause instanceof NotFoundError) {
          show(NEW_CONFIG_TEMPLATE, true)
        } else {
          setLoadError(loadErrorOf(cause))
          setPhase('failed')
        }
      },
    )
  }, [show])

  // Lazy: the first time the editor opens. The first state is already "loading".
  useEffect(() => {
    if (!active || started.current) return
    started.current = true
    fetchConfig()
  }, [active, fetchConfig])

  const load = useCallback(() => {
    setPhase('loading')
    setUnassigned(null)
    fetchConfig()
  }, [fetchConfig])

  // config.reloaded: refetch, then replace quietly or hold the new text aside.
  const seenReloads = useRef(reloads)
  useEffect(() => {
    if (reloads === seenReloads.current) return
    seenReloads.current = reloads
    if (!started.current) return // the first open loads the current text anyway
    if (live.current.phase !== 'ready') {
      fetchConfig()
      return
    }
    const seq = ++loadSeq.current
    getConfig().then(
      ({ text: raw }) => {
        if (seq !== loadSeq.current) return
        const value = normalize(raw)
        const { text: mine, baseline: base } = live.current
        if (mine === base || mine === value) {
          show(value, false)
        } else if (value === lastSent.current) {
          // Our own PUT; the edits typed since then stay as edits.
          setBaseline(value)
          live.current = { ...live.current, baseline: value }
          setMissing(false)
        } else {
          setBaseline(value)
          live.current = { ...live.current, baseline: value }
          setMissing(false)
          setConflict(value)
        }
      },
      () => {}, // the stream or a later reload will bring it
    )
  }, [reloads, fetchConfig, show])

  const setText = useCallback((value: string) => {
    live.current = { ...live.current, text: value }
    setTextState(value)
  }, [])

  const syncRef = useRef<() => void>(() => {})
  const sync = useCallback(() => {
    if (live.current.syncing) return
    const value = live.current.text
    if (bodyTooLarge(value)) {
      tooLargeToast()
      return
    }
    live.current = { ...live.current, syncing: true }
    setSyncing(true)
    const seq = ++validateSeq.current
    const finish = () => {
      live.current = { ...live.current, syncing: false }
      setSyncing(false)
    }
    validateConfig(value)
      .then(async (report) => {
        if (!report.valid) {
          if (seq === validateSeq.current) applyReport(report)
          return
        }
        lastSent.current = value
        const stored = await putConfig(value)
        live.current = { ...live.current, baseline: value }
        setBaseline(value)
        setMissing(false)
        setConflict(null)
        applyReport(stored)
        showToast({
          id: SYNC_TOAST,
          tone: 'success',
          title: 'Configuração sincronizada',
          message: 'A casa já mostra as mudanças.',
        })
      })
      .catch((cause: unknown) => {
        if (cause instanceof ConfigReportError) applyReport(cause.report)
        else if (cause instanceof PayloadTooLargeError) tooLargeToast()
        else syncFailedToast(cause, () => syncRef.current())
      })
      .finally(finish)
  }, [applyReport])
  useEffect(() => {
    syncRef.current = sync
  }, [sync])

  const acceptTheirs = useCallback(() => {
    if (conflict !== null) show(conflict, false)
  }, [conflict, show])

  const keepMine = useCallback(() => setConflict(null), [])

  // Only the list: the user did not ask to validate the draft, so no issues.
  const refreshUnassigned = useCallback(() => {
    if (live.current.phase !== 'ready') return // the load brings it
    const { text: draft, baseline: base } = live.current
    validateConfig(draft)
      .then((report) => {
        // A draft that does not parse says nothing about the new lamps: ask with
        // the last synced text instead.
        const silent = !report.valid && report.unassigned.length === 0
        return silent && base !== draft ? validateConfig(base) : report
      })
      .then(applyUnassigned)
      .catch(() => {}) // the next validation brings it
  }, [applyUnassigned])

  const dirty = phase === 'ready' && text !== baseline
  useEffect(() => {
    if (!dirty) return
    const guard = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = '' // older browsers
    }
    window.addEventListener('beforeunload', guard)
    return () => window.removeEventListener('beforeunload', guard)
  }, [dirty])

  let status: Status | null = null
  if (phase === 'ready') {
    if (syncing) status = 'syncing'
    else if (issues.length > 0) status = 'invalid'
    else if (dirty) status = 'changed'
    else if (missing) status = 'missing'
    else status = 'synced'
  }

  return {
    phase,
    loadError,
    dirty,
    text,
    setText,
    status,
    missing,
    issues,
    unassigned,
    syncing,
    conflict,
    sync,
    retryLoad: load,
    acceptTheirs,
    keepMine,
    refreshUnassigned,
  }
}

function tooLargeToast() {
  showErrorToast({
    id: SYNC_TOAST,
    title: 'Arquivo grande demais',
    message: 'O limite é de 64 KB. Nada foi sincronizado.',
  })
}

function syncFailedToast(cause: unknown, retry: () => void) {
  const offline = cause instanceof NetworkError
  showErrorToast({
    id: SYNC_TOAST,
    title: offline ? 'Sem conexão com o Smarthouse' : 'Não foi possível salvar',
    message: 'Suas edições continuam aqui.',
    action: { label: 'Tentar de novo', onClick: retry },
  })
}
