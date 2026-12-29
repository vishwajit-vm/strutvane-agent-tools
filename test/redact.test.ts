/**
 * The redactor: known secrets, free-text patterns, sensitive keys, bounds. Property tests plant
 * random secrets in random text and check they never come out.
 */
import { REDACTED } from '@strutvane/framework/core'
import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { createRedactor, ELIDED, MAX_KEY_LENGTH, MIN_SECRET_LENGTH } from '../src/redact.ts'

const piece = (...parts: string[]): string => parts.join('')

describe('createRedactor: known secrets', () => {
  it('replaces every occurrence of a known value, wherever it appears', () => {
    const secret = piece('hunter', '2-', 'hunter', '2')
    const r = createRedactor({ secrets: [secret] })
    expect(r.text(`could not log in as admin:${secret} (${secret})`)).toBe(
      `could not log in as admin:${REDACTED} (${REDACTED})`,
    )
    expect(r.value({ msg: `x${secret}y` })).toEqual({ msg: `x${REDACTED}y` })
  })

  it('ignores values too short to be told apart from ordinary text', () => {
    const r = createRedactor({ secrets: ['true', '5432', 'x'.repeat(MIN_SECRET_LENGTH - 1)] })
    expect(r.text('port 5432 is true')).toBe('port 5432 is true')
  })

  it('replaces the longer of two overlapping secrets whole', () => {
    const r = createRedactor({ secrets: ['abcdef', 'abcdefghij'] })
    expect(r.text('key abcdefghij')).toBe(`key ${REDACTED}`)
  })

  it('finds a known secret that straddles the scan limit', () => {
    const secret = piece('S3cr3t', 'Value', '!!')
    const r = createRedactor({ secrets: [secret], maxString: 20 })
    const text = `${'a'.repeat(38)}${secret}${'b'.repeat(2000)}`
    expect(r.text(text)).not.toContain(secret)
  })

  it('never lets a random planted secret through (property)', async () => {
    await fc.assert(
      fc.property(
        fc.string({ minLength: MIN_SECRET_LENGTH, maxLength: 40 }),
        fc.string({ maxLength: 200 }),
        fc.string({ maxLength: 200 }),
        (secret, before, after) => {
          // Noise that already contains the secret's text can't be told apart; skip it.
          fc.pre(!before.includes(secret) && !after.includes(secret))
          const r = createRedactor({ secrets: [secret] })
          return !r.text(`${before}${secret}${after}`, 10_000).includes(secret)
        },
      ),
      { numRuns: 300 },
    )
  })
})

describe('createRedactor: patterns', () => {
  const r = createRedactor()

  it.each([
    ['Bearer abc.def.ghi', 'Bearer [REDACTED]'],
    ['basic dXNlcjpwYXNz', 'basic [REDACTED]'],
    [piece('postgres', '://app:pw-123@db/app'), piece('postgres', '://app:[REDACTED]@db/app')],
    ['password=hunter2 next', 'password=[REDACTED] next'], // trufflehog:ignore
    ['{"apiKey":"zzz"}', '{"apiKey":[REDACTED]}'],
    ['(token)=(abc)', '(token)=[REDACTED])'],
  ])('%s', (input, expected) => {
    expect(r.text(input)).toContain(expected)
  })

  it('redacts JWTs, PEM private keys and prefixed tokens', () => {
    const jwt = piece('eyJhbGciOiJIUzI1NiJ9', '.', 'eyJzdWIiOiIxIn0', '.', 'sig_nature')
    expect(r.text(`t=${jwt}`)).not.toContain('eyJzdWIi')
    const pem = piece(
      '-----BEGIN RSA ',
      'PRIVATE KEY-----\nMIIabc\n-----END RSA ',
      'PRIVATE KEY-----',
    )
    expect(r.text(`key:\n${pem}\nafter`)).toBe(`key:\n${REDACTED}\nafter`)
    const cut = piece('-----BEGIN ', 'PRIVATE KEY-----\nMIIabc')
    expect(r.text(cut)).toBe(REDACTED)
    for (const token of [
      piece('gh', 'p_', 'a'.repeat(36)),
      piece('github', '_pat_', 'b'.repeat(30)),
      piece('np', 'm_', 'c'.repeat(36)),
      piece('xo', 'xb-', '1234567890-abc'),
      piece('AK', 'IA', 'ABCDEFGHIJKLMNOP'),
      piece('AI', 'za', 'd'.repeat(35)),
      piece('sk', '-ant-', 'e'.repeat(30)),
      piece('sk', '_live_', 'f'.repeat(24)),
    ]) {
      expect(r.text(`value ${token} end`)).toBe(`value ${REDACTED} end`)
    }
  })

  it('stays linear on hostile input', () => {
    const started = Date.now()
    r.text('a=a='.repeat(20_000), 100_000)
    r.text(`${'-----BEGIN PRIVATE KEY-----'.repeat(500)}`, 100_000)
    expect(Date.now() - started).toBeLessThan(2_000)
  })
})

describe('createRedactor: values and bounds', () => {
  it('redacts sensitive keys at any depth and keeps "__proto__" as data', () => {
    const r = createRedactor({ extraKeys: ['email'] })
    const out = r.value({
      user: { email: 'a@b.c', session: { id: 1 }, list: [{ password: 'p' }] },
      ...JSON.parse('{"__proto__": {"polluted": true}}'),
    }) as Record<string, unknown>
    expect(out).toEqual({
      user: { email: REDACTED, session: REDACTED, list: [{ password: REDACTED }] },
      ['__proto__']: { polluted: true },
    })
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined()
    expect(r.sensitive('apiKey')).toBe(true)
  })

  it('bounds depth, items, strings, keys and the total', () => {
    const r = createRedactor({ maxDepth: 2, maxItems: 2, maxString: 10, maxChars: 30 })
    expect(r.value({ a: { b: { c: 1 } } })).toEqual({ a: { b: ELIDED } })
    expect(r.value([1, 2, 3])).toEqual([1, 2, `${ELIDED} (1 more)`])
    expect(r.value({ x: 1, y: 2, z: 3 })).toEqual({ x: 1, y: 2, [ELIDED]: '1 more' })
    expect(r.value('a'.repeat(50))).toBe(`${'a'.repeat(10)}${ELIDED} (50 characters)`)
    expect(r.value(['aaaaaaaaaa', 'bbbbbbbbbb', 'cccccccccc'].slice(0, 2))).toHaveLength(2)
    const long = createRedactor({ maxChars: 20, maxString: 15 })
    expect(long.value(['a'.repeat(15), 'b'.repeat(15), 'c'])).toEqual([
      'a'.repeat(15),
      'b'.repeat(15),
      ELIDED,
    ])
    const k = createRedactor().value({ ['k'.repeat(500)]: 1 }) as Record<string, unknown>
    expect(Object.keys(k)[0]?.startsWith('k'.repeat(MAX_KEY_LENGTH))).toBe(true)
    expect(createRedactor().value(Number.NaN)).toBe('NaN')
    expect(createRedactor().value(undefined)).toBe(ELIDED)
    expect(createRedactor().value(null)).toBeNull()
    expect(createRedactor({ maxString: -1 }).text('short')).toBe('short')
  })
})
