// Which import result screen shows (Paper: Lâmpadas encontradas and its
// variants) and its pt-BR copy, from the 200 of POST /api/onboarding/import.

import { describe, expect, it } from 'vitest'
import type { CloudImportResult, SkipReason, SkippedDevice, StoredDevice } from '../api/types'
import {
  deviceName,
  discardCaption,
  discardTitle,
  existsTitle,
  importedTitle,
  reasonLabel,
  resultSummary,
  splitSkipped,
  updatedCaption,
  updatedTitle,
} from './importResult'

const device = (id: string): StoredDevice => ({
  id,
  name: `Lâmpada ${id}`,
  ip: null,
  version: null,
  created_at: '2026-12-20T10:00:00Z',
})
const skip = (id: string, reason: SkipReason): SkippedDevice => ({ id, name: id, reason })

function result(
  initial_config: CloudImportResult['initial_config'],
  imported: number,
  skipped: SkippedDevice[] = [],
  updated = 0,
): CloudImportResult {
  return {
    imported: Array.from({ length: imported }, (_, i) => device(`d${i}`)),
    updated: Array.from({ length: updated }, (_, i) => device(`u${i}`)),
    skipped,
    initial_config,
  }
}

const CREATED_ALL = 'Todas foram para o cômodo “Casa”. Depois você reorganiza no editor de YAML.'
const CREATED_SOME = 'Elas foram para o cômodo “Casa”. Depois você reorganiza no editor de YAML.'
const REIMPORT = 'Todas as lâmpadas desta conta já estavam cadastradas. Nada mudou na sua casa.'
const REIMPORT_CREATED =
  'Todas as lâmpadas desta conta já estavam cadastradas. O cômodo “Casa” foi criado com elas.'
const ONLY_DISCARDS_KEPT =
  'A conta tem dispositivos, mas nenhum pôde ser usado na rede local. Nada mudou na sua casa.'
const ONLY_DISCARDS_CREATED =
  'A conta tem dispositivos, mas nenhum pôde ser usado na rede local. O cômodo “Casa” foi criado com as lâmpadas que você já tinha.'
const NOTHING_KEPT =
  'A Tuya Cloud não devolveu nenhum dispositivo desta conta. Nada mudou na sua casa.'
const NOTHING_CREATED =
  'A Tuya Cloud não devolveu nenhum dispositivo desta conta. O cômodo “Casa” foi criado com as lâmpadas que você já tinha.'
const FAILED = 'As lâmpadas foram salvas, mas o cômodo “Casa” não foi criado.'
const UNUSABLE =
  'A conta tem dispositivos, mas nenhum pôde ser usado na rede local. Cadastre uma lâmpada manualmente ou tente outra conta.'
const EMPTY =
  'A Tuya Cloud aceitou as credenciais, mas não devolveu nenhum dispositivo desta conta.'

describe('resultSummary', () => {
  it.each([
    [
      'created, 3 imported, no skips',
      result('created', 3),
      'imported',
      '3 lâmpadas importadas',
      CREATED_ALL,
    ],
    [
      'created, 1 imported, with skips',
      result('created', 1, [skip('x', 'not_a_light')]),
      'imported',
      '1 lâmpada importada',
      CREATED_SOME,
    ],
    [
      'created, 0 imported, all exists',
      result('created', 0, [skip('a', 'exists')]),
      'reimport',
      'Nenhuma lâmpada nova',
      REIMPORT_CREATED,
    ],
    [
      'created, 0 imported, exists and discards',
      result('created', 0, [skip('a', 'exists'), skip('b', 'invalid')]),
      'reimport',
      'Nenhuma lâmpada nova',
      REIMPORT_CREATED,
    ],
    [
      'created, 0 imported, only discards',
      result('created', 0, [skip('a', 'not_a_light')]),
      'reimport',
      'Nenhuma lâmpada nova',
      ONLY_DISCARDS_CREATED,
    ],
    [
      'created, 0 imported, nothing returned',
      result('created', 0),
      'reimport',
      'Nenhuma lâmpada nova',
      NOTHING_CREATED,
    ],
    [
      'exists, 0 imported, only discards',
      result('exists', 0, [skip('a', 'sub_device')]),
      'reimport',
      'Nenhuma lâmpada nova',
      ONLY_DISCARDS_KEPT,
    ],
    [
      'exists, 0 imported, nothing returned',
      result('exists', 0),
      'reimport',
      'Nenhuma lâmpada nova',
      NOTHING_KEPT,
    ],
    [
      'exists, 0 imported',
      result('exists', 0, [skip('a', 'exists')]),
      'reimport',
      'Nenhuma lâmpada nova',
      REIMPORT,
    ],
    ['exists, 2 imported', result('exists', 2), 'kept', '2 lâmpadas importadas', null],
    ['failed, 4 imported', result('failed', 4), 'failed', '4 lâmpadas importadas', FAILED],
    [
      'failed, 0 imported',
      result('failed', 0, [skip('a', 'exists')]),
      'failed',
      'Nenhuma lâmpada nova',
      FAILED,
    ],
    [
      'skipped, with skips',
      result('skipped', 0, [skip('a', 'sub_device')]),
      'unusable',
      'Nenhuma lâmpada importada',
      UNUSABLE,
    ],
    [
      'skipped, nothing at all',
      result('skipped', 0),
      'empty',
      'Nenhum dispositivo encontrado',
      EMPTY,
    ],
  ] as [string, CloudImportResult, string, string, string | null][])(
    '%s',
    (_, input, screen, headline, body) => {
      expect(resultSummary(input)).toStrictEqual({ screen, headline, body })
    },
  )
})

describe('resultSummary with updated keys', () => {
  const [a, b] = [skip('a', 'exists'), skip('b', 'not_a_light')]
  const CASA = 'O cômodo “Casa” foi criado com'
  it.each([
    [
      '1 of 3',
      result('exists', 0, [a, a], 1),
      'Todas já estavam cadastradas. A chave de uma delas foi atualizada.',
    ],
    [
      '2 of 3',
      result('exists', 0, [a], 2),
      'Todas já estavam cadastradas. As chaves de 2 delas foram atualizadas.',
    ],
    [
      '2 of 2',
      result('exists', 0, [], 2),
      'Todas já estavam cadastradas. As chaves delas foram atualizadas.',
    ],
    [
      'the only one',
      result('exists', 0, [b], 1),
      'A lâmpada desta conta já estava cadastrada. A chave dela foi atualizada.',
    ],
    [
      '1 of 2, created',
      result('created', 0, [a], 1),
      `Todas já estavam cadastradas. A chave de uma delas foi atualizada. ${CASA} elas.`,
    ],
    [
      'the only one, created',
      result('created', 0, [], 1),
      `A lâmpada desta conta já estava cadastrada. A chave dela foi atualizada. ${CASA} ela.`,
    ],
  ] as [string, CloudImportResult, string][])('nothing imported, %s', (_, input, body) => {
    expect(resultSummary(input)).toStrictEqual({
      screen: 'reimport',
      headline: 'Nenhuma lâmpada nova',
      body,
    })
  })

  it('with imported ones: "Elas", since the updated ones are not new in “Casa”', () => {
    expect(resultSummary(result('created', 1, [], 1)).body).toBe(CREATED_SOME)
  })

  it('failed: the same screen and body', () => {
    expect(resultSummary(result('failed', 0, [], 1))).toStrictEqual({
      screen: 'failed',
      headline: 'Nenhuma lâmpada nova',
      body: FAILED,
    })
  })
})

describe('copy', () => {
  it.each([
    [1, '1 teve a chave atualizada', 'A chave nova da Tuya já está salva.'],
    [2, '2 tiveram a chave atualizada', 'As chaves novas da Tuya já estão salvas.'],
  ])('updatedTitle and updatedCaption(%i)', (n, title, caption) => {
    expect([updatedTitle(n), updatedCaption(n)]).toEqual([title, caption])
  })

  it.each([
    [1, '1 lâmpada importada'],
    [2, '2 lâmpadas importadas'],
  ])('importedTitle(%i)', (n, text) => expect(importedTitle(n)).toBe(text))

  it.each([
    [1, '1 já estava cadastrada'],
    [3, '3 já estavam cadastradas'],
  ])('existsTitle(%i)', (n, text) => expect(existsTitle(n)).toBe(text))

  it.each([
    [1, false, '1 ficou de fora'],
    [4, false, '4 ficaram de fora'],
    [1, true, '1 dispositivo ficou de fora'],
    [3, true, '3 dispositivos ficaram de fora'],
  ])('discardTitle(%i, devices %s)', (n, devices, text) =>
    expect(discardTitle(n, devices)).toBe(text),
  )

  it.each([
    [1, 'Não foi salvo. O motivo está abaixo.'],
    [2, 'Não foram salvos. O motivo de cada um está abaixo.'],
  ])('discardCaption(%i)', (n, text) => expect(discardCaption(n)).toBe(text))

  it.each([
    ['not_a_light', 'Não é uma lâmpada'],
    ['sub_device', 'Ligada por um hub, sem acesso direto na rede'],
    ['no_local_key', 'A Tuya Cloud não enviou a chave local'],
    ['invalid', 'A Tuya Cloud não enviou o ID'],
  ] as const)('reasonLabel(%s)', (reason, text) => expect(reasonLabel(reason)).toBe(text))

  it('an empty or blank name reads "Sem nome"', () => {
    expect(deviceName('')).toBe('Sem nome')
    expect(deviceName('   ')).toBe('Sem nome')
    expect(deviceName('Abajur')).toBe('Abajur')
  })
})

describe('splitSkipped', () => {
  it('puts "exists" in its own group and keeps the order of the rest', () => {
    const skipped = [
      skip('a', 'not_a_light'),
      skip('b', 'exists'),
      skip('c', 'invalid'),
      skip('d', 'exists'),
    ]
    expect(splitSkipped(skipped)).toStrictEqual({
      existing: [skipped[1], skipped[3]],
      discarded: [skipped[0], skipped[2]],
    })
  })
})
