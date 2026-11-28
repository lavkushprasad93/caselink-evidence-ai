import { describe, expect, it } from 'vitest'
import { decodeJwtPayload, realmRoles } from '../auth/roles'
import { fakeJwt } from '../test/helpers'
import { formatBytes, formatDateTime, shortHash } from './format'
import { sha256Hex } from './hash'

describe('sha256Hex', () => {
  it('matches the standard test vectors', async () => {
    expect(await sha256Hex(new Blob(['abc']))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect(await sha256Hex(new Blob([]))).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  })
  it('is sensitive to a single changed byte', async () => {
    expect(await sha256Hex(new Blob(['abc']))).not.toBe(await sha256Hex(new Blob(['abd'])))
  })
})

describe('format', () => {
  it('formats sizes', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(1023)).toBe('1023 B')
    expect(formatBytes(1536)).toBe('1.5 KB')
    expect(formatBytes(25 * 1024 * 1024)).toBe('25.0 MB')
    expect(formatBytes(null)).toBe('-')
  })
  it('shortens long hashes only', () => {
    const h = 'a'.repeat(64)
    expect(shortHash(h)).toBe('aaaaaaaaaa…aaaaaa')
    expect(shortHash('abc')).toBe('abc')
  })
  it('handles bad dates', () => {
    expect(formatDateTime(null)).toBe('-')
    expect(formatDateTime('not a date')).toBe('not a date')
    expect(formatDateTime('2026-03-04T20:00:00+05:30')).toMatch(/2026/)
  })
})

describe('roles', () => {
  it('reads realm roles from a token', () => {
    expect(realmRoles(fakeJwt({ realm_access: { roles: ['investigator', 'x'] } }))).toEqual(['investigator', 'x'])
  })
  it('copes with unicode and with garbage', () => {
    expect(decodeJwtPayload(fakeJwt({ name: 'राजेश' }))).toEqual({ name: 'राजेश' })
    expect(decodeJwtPayload('not-a-token')).toEqual({})
    expect(realmRoles('a.b.c')).toEqual([])
    expect(realmRoles(fakeJwt({ realm_access: { roles: 'nope' } }))).toEqual([])
  })
})
