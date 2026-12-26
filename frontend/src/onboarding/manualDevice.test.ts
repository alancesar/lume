// Pure parts of the manual step: client validation against the backend limits
// (devices.py: name 1–100, id 1–64, local_key 1–64, not blank; ip any IP; version
// 3.1–3.5), the exact request body and the save error mapping.

import { describe, expect, it } from 'vitest'
import {
  ConfigReportError,
  ConflictError,
  NetworkError,
  TimeoutError,
  UnavailableError,
  ApiError,
} from '@/api/errors'
import type { ConfigReport } from '@/api/types'
import {
  DUPLICATE_ID,
  EMPTY_DEVICE,
  IP_INVALID,
  VERSIONS,
  deviceBody,
  saveFailure,
  validateDevice,
  type ManualDevice,
} from './manualDevice'

const UNREACHABLE = {
  title: 'Não foi possível falar com o Smarthouse',
  message: 'Confira a rede e tente de novo.',
}

const VALID: ManualDevice = {
  name: 'Luminária do teto',
  id: 'bf3a1c9e2d7b4f60a1',
  local_key: 'k3y',
  ip: '',
  version: '',
}

const with_ = (patch: Partial<ManualDevice>): ManualDevice => ({ ...VALID, ...patch })

function report(...paths: (string | number)[][]): ConfigReport {
  return {
    valid: false,
    issues: paths.map((path) => ({ path, message: 'backend text', line: null, column: null })),
    unassigned: [],
  }
}

describe('validateDevice', () => {
  it('a valid form has no errors', () => {
    expect(validateDevice(VALID)).toEqual({})
    expect(EMPTY_DEVICE).toEqual({ name: '', id: '', local_key: '', ip: '', version: '' })
  })

  it.each([
    ['name', '', 'Preencha este campo.'],
    ['name', '   ', 'Preencha este campo.'],
    ['name', 'a'.repeat(101), 'Use até 100 caracteres.'],
    ['name', `  ${'a'.repeat(100)}  `, undefined],
    ['name', '💡'.repeat(100), undefined],
    ['id', '', 'Preencha este campo.'],
    ['id', ' \t ', 'Preencha este campo.'],
    ['id', 'b'.repeat(65), 'Use até 64 caracteres.'],
    ['id', 'b'.repeat(64), undefined],
    ['local_key', '', 'Preencha este campo.'],
    ['local_key', '    ', 'Preencha este campo.'],
    ['local_key', 'k'.repeat(65), 'Use até 64 caracteres.'],
    ['local_key', 'k'.repeat(64), undefined],
    // No 16-character rule, and not trimmed: 63 + 2 spaces is over 64.
    ['local_key', 'short', undefined],
    ['local_key', ` ${'k'.repeat(63)} `, 'Use até 64 caracteres.'],
    ['ip', '', undefined],
    ['ip', '   ', undefined],
    ['ip', '192.168.0.42', undefined],
    ['ip', ' 10.0.0.1 ', undefined],
    ['ip', '0.0.0.0', undefined],
    ['ip', '255.255.255.255', undefined],
    ['ip', '192.168.0.300', IP_INVALID],
    ['ip', '256.1.1.1', IP_INVALID],
    ['ip', '1.2.3', IP_INVALID],
    ['ip', '1.2.3.4.5', IP_INVALID],
    ['ip', '01.2.3.4', IP_INVALID],
    ['ip', 'a.b.c.d', IP_INVALID],
    ['ip', '1.2.3.4/24', IP_INVALID],
    ['ip', 'casa.local', IP_INVALID],
    // Anything with ":" is left to the backend (IPv6).
    ['ip', '::1', undefined],
    ['ip', 'fe80::1', undefined],
  ] as [keyof ManualDevice, string, string | undefined][])(
    '%s %j → %s',
    (field, value, message) => {
      expect(validateDevice(with_({ [field]: value }))[field]).toBe(message)
    },
  )

  it('every field is checked at once', () => {
    expect(validateDevice({ ...EMPTY_DEVICE, ip: 'x' })).toEqual({
      name: 'Preencha este campo.',
      id: 'Preencha este campo.',
      local_key: 'Preencha este campo.',
      ip: IP_INVALID,
    })
  })

  it('the versions are 3.1 to 3.5', () => {
    expect(VERSIONS).toEqual(['3.1', '3.2', '3.3', '3.4', '3.5'])
  })
})

describe('deviceBody', () => {
  it('exactly the five keys: trimmed name, id and ip, the key as typed, nulls when empty', () => {
    expect(
      deviceBody({ name: ' Teto ', id: ' bf01 ', local_key: ' k y ', ip: '  ', version: '' }),
    ).toStrictEqual({ id: 'bf01', name: 'Teto', local_key: ' k y ', ip: null, version: null })
  })

  it('an ip and a version go as typed (trimmed ip)', () => {
    expect(deviceBody(with_({ ip: ' 192.168.0.42 ', version: '3.4' }))).toStrictEqual({
      id: VALID.id,
      name: VALID.name,
      local_key: VALID.local_key,
      ip: '192.168.0.42',
      version: '3.4',
    })
  })
})

describe('saveFailure', () => {
  it('409: the Device ID message', () => {
    const error = new ConflictError('device already exists', 409, 'device already exists')
    expect(saveFailure(error, VALID)).toEqual({ fields: { id: DUPLICATE_ID } })
  })

  it.each([
    [['name'], VALID, { name: 'Preencha este campo.' }],
    [['name'], with_({ name: 'a'.repeat(101) }), { name: 'Use até 100 caracteres.' }],
    [['id'], VALID, { id: 'Preencha este campo.' }],
    [['id'], with_({ id: 'b'.repeat(65) }), { id: 'Use até 64 caracteres.' }],
    [['local_key'], VALID, { local_key: 'Preencha este campo.' }],
    [['local_key'], with_({ local_key: 'k'.repeat(65) }), { local_key: 'Use até 64 caracteres.' }],
    [['ip'], with_({ ip: '::zz' }), { ip: IP_INVALID }],
    [['name', 'ip'], VALID, { name: 'Preencha este campo.', ip: IP_INVALID }],
  ] as [string[], ManualDevice, Record<string, string>][])(
    '422 on %j marks the field, never with the backend text',
    (path, values, fields) => {
      const paths = path.map((key) => [key])
      expect(saveFailure(new ConfigReportError(report(...paths)), values)).toEqual({ fields })
    },
  )

  it.each([
    ['422 on version', new ConfigReportError(report(['version']))],
    ['422 on the root', new ConfigReportError(report([]))],
    ['422 with no issues', new ConfigReportError(report())],
    ['422 on an unknown path', new ConfigReportError(report(['dsd']))],
    ['422 on a known and an unknown path', new ConfigReportError(report(['name'], ['dsd']))],
    ['network', new NetworkError(new TypeError('Failed to fetch'))],
    ['timeout', new TimeoutError(10_000)],
    ['another 503', new UnavailableError('x', 503, 'state store unavailable')],
    ['503 without a detail', new UnavailableError('x', 503, null)],
    ['500', new ApiError('request failed with status 500', 500, null)],
    ['anything else', new Error('boom')],
  ])('%s: the one alert', (_, error) => {
    expect(saveFailure(error, VALID)).toEqual({ alert: UNREACHABLE })
  })

  it('503 for an unusable device store: not a network problem', () => {
    const detail = 'device store unavailable'
    expect(saveFailure(new UnavailableError(detail, 503, detail), VALID)).toEqual({
      alert: {
        title: 'O Smarthouse não conseguiu acessar os dados salvos',
        message: 'Sua rede está bem. O motivo está no log do servidor.',
      },
    })
  })
})
