// Pure parts of the import result (Paper: Lâmpadas encontradas and variants):
// which screen a 200 of POST /api/onboarding/import shows, and its pt-BR copy.
// `created` and `exists` both mean at least one device is stored.

import type { CloudImportResult, SkipReason, SkippedDevice } from '@/api/types'

/**
 * imported: cG7/a2KW · reimport: b3BW · kept: b3EB (config.yaml kept) ·
 * failed: a2Q4 · unusable: a2NQ (only discards) · empty: b3AM (nothing found).
 */
export type ResultScreen = 'imported' | 'reimport' | 'kept' | 'failed' | 'unusable' | 'empty'

export interface ResultSummary {
  screen: ResultScreen
  headline: string
  /** Null on `kept`: an InlineAlert takes its place. */
  body: string | null
}

const NOTHING_NEW = 'Nenhuma lâmpada nova'

export function importedTitle(count: number): string {
  return count === 1 ? '1 lâmpada importada' : `${count} lâmpadas importadas`
}

export function existsTitle(count: number): string {
  return count === 1 ? '1 já estava cadastrada' : `${count} já estavam cadastradas`
}

export function updatedTitle(count: number): string {
  return count === 1 ? '1 teve a chave atualizada' : `${count} tiveram a chave atualizada`
}

export function updatedCaption(count: number): string {
  return count === 1
    ? 'A chave nova da Tuya já está salva.'
    : 'As chaves novas da Tuya já estão salvas.'
}

/** `devices`: the a2NQ wording, when nothing was imported. */
export function discardTitle(count: number, devices: boolean): string {
  if (count === 1) return devices ? '1 dispositivo ficou de fora' : '1 ficou de fora'
  return devices ? `${count} dispositivos ficaram de fora` : `${count} ficaram de fora`
}

export function discardCaption(count: number): string {
  return count === 1
    ? 'Não foi salvo. O motivo está abaixo.'
    : 'Não foram salvos. O motivo de cada um está abaixo.'
}

export type DiscardReason = Exclude<SkipReason, 'exists'>

/** A skipped device that was not saved (any reason but `exists`). */
export type DiscardedDevice = SkippedDevice & { reason: DiscardReason }

const REASONS: Record<DiscardReason, string> = {
  not_a_light: 'Não é uma lâmpada',
  sub_device: 'Ligada por um hub, sem acesso direto na rede',
  no_local_key: 'A Tuya Cloud não enviou a chave local',
  invalid: 'A Tuya Cloud não enviou o ID',
}

export function reasonLabel(reason: DiscardReason): string {
  return REASONS[reason]
}

export function deviceName(name: string): string {
  return name.trim() === '' ? 'Sem nome' : name
}

/** `exists` goes to "Já cadastradas"; every other reason is a discard. */
export function splitSkipped(skipped: SkippedDevice[]): {
  existing: SkippedDevice[]
  discarded: DiscardedDevice[]
} {
  return {
    existing: skipped.filter((s) => s.reason === 'exists'),
    discarded: skipped.filter((s): s is DiscardedDevice => s.reason !== 'exists'),
  }
}

/** Stored lamps the account sent, `known` in all, `count` of them with a new key. */
function updatedKeys(count: number, known: number): string {
  if (known === 1) return 'A lâmpada desta conta já estava cadastrada. A chave dela foi atualizada.'
  const keys =
    count === 1
      ? 'A chave de uma delas foi atualizada.'
      : count === known
        ? 'As chaves delas foram atualizadas.'
        : `As chaves de ${count} delas foram atualizadas.`
  return `Todas já estavam cadastradas. ${keys}`
}

// "Nenhuma lâmpada nova": what the account sent, then what happened to the
// config (`exists`: untouched; `created`: "Casa" was made from what is stored).
function nothingNewBody(
  config: 'created' | 'exists',
  updated: number,
  skipped: SkippedDevice[],
): string {
  const { existing, discarded } = splitSkipped(skipped)
  const known = updated + existing.length
  if (updated > 0) {
    const keys = updatedKeys(updated, known)
    if (config === 'exists') return keys
    return `${keys} O cômodo “Casa” foi criado com ${known === 1 ? 'ela' : 'elas'}.`
  }
  const found =
    known > 0
      ? 'Todas as lâmpadas desta conta já estavam cadastradas.'
      : discarded.length > 0
        ? 'A conta tem dispositivos, mas nenhum pôde ser usado na rede local.'
        : 'A Tuya Cloud não devolveu nenhum dispositivo desta conta.'
  const outcome =
    config === 'exists'
      ? 'Nada mudou na sua casa.'
      : known > 0
        ? 'O cômodo “Casa” foi criado com elas.'
        : 'O cômodo “Casa” foi criado com as lâmpadas que você já tinha.'
  return `${found} ${outcome}`
}

export function resultSummary({
  imported,
  updated,
  skipped,
  initial_config,
}: CloudImportResult): ResultSummary {
  const count = imported.length
  switch (initial_config) {
    case 'failed':
      return {
        screen: 'failed',
        headline: count > 0 ? importedTitle(count) : NOTHING_NEW,
        body: 'As lâmpadas foram salvas, mas o cômodo “Casa” não foi criado.',
      }
    case 'skipped':
      return skipped.length > 0
        ? {
            screen: 'unusable',
            headline: 'Nenhuma lâmpada importada',
            body: 'A conta tem dispositivos, mas nenhum pôde ser usado na rede local. Cadastre uma lâmpada manualmente ou tente outra conta.',
          }
        : {
            screen: 'empty',
            headline: 'Nenhum dispositivo encontrado',
            body: 'A Tuya Cloud aceitou as credenciais, mas não devolveu nenhum dispositivo desta conta.',
          }
    case 'created':
    case 'exists':
      if (count === 0) {
        return {
          screen: 'reimport',
          headline: NOTHING_NEW,
          body: nothingNewBody(initial_config, updated.length, skipped),
        }
      }
      if (initial_config === 'exists') {
        return { screen: 'kept', headline: importedTitle(count), body: null }
      }
      return {
        screen: 'imported',
        headline: importedTitle(count),
        body: `${updated.length + skipped.length > 0 ? 'Elas' : 'Todas'} foram para o cômodo “Casa”. Depois você reorganiza no editor de YAML.`,
      }
  }
}
