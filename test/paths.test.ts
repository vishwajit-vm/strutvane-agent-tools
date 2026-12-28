/**
 * Path rules, attack-style: `..`, absolute paths, drive letters, NUL, secret files, and symlinks
 * or junctions that lead out of their folder.
 */
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  isInside,
  isSecretPath,
  PathRefusedError,
  plainRelative,
  realOrUndefined,
  resolveInside,
} from '../src/paths.ts'
import { tempDir } from './helpers/app.ts'

/** Create a link; `false` when the OS refuses (Windows without developer mode, for files). */
function tryLink(target: string, path: string, type: 'file' | 'dir' | 'junction'): boolean {
  try {
    symlinkSync(target, path, type)
    return true
  } catch {
    return false
  }
}

describe('plainRelative', () => {
  it.each([
    ['storage/logs/app.log', 'storage/logs/app.log'],
    ['./a//b/', 'a/b'],
    ['a\\b.log', 'a/b.log'],
    ['.env.example', '.env.example'],
  ])('accepts %s', (input, expected) => {
    expect(plainRelative(input)).toBe(expected)
  })

  it.each([
    ['', 'invalid'],
    ['.', 'invalid'],
    ['a\0b', 'invalid'],
    ['x'.repeat(1025), 'invalid'],
    ['../.env', 'outside'],
    ['logs/../../etc/passwd', 'outside'],
    ['..\\..\\Windows', 'outside'],
    ['/etc/passwd', 'outside'],
    ['\\\\server\\share', 'outside'],
    ['C:\\Users\\me\\.ssh\\id_rsa', 'outside'],
    ['c:relative', 'outside'],
    ['.env', 'secret'],
    ['config/.env.production', 'secret'],
    ['.ENV.local', 'secret'],
    ['.git/config', 'secret'],
    ['sub/.GIT/HEAD', 'secret'],
  ])('refuses %s (%s)', (input, reason) => {
    try {
      plainRelative(input)
      expect.unreachable()
    } catch (error) {
      expect(error).toBeInstanceOf(PathRefusedError)
      expect((error as PathRefusedError).reason).toBe(reason)
    }
  })
})

describe('isInside / isSecretPath', () => {
  it('compares real folders, not prefixes', () => {
    const root = tempDir()
    expect(isInside(root, root)).toBe(true)
    expect(isInside(root, join(root, 'a', 'b'))).toBe(true)
    expect(isInside(root, `${root}-old`)).toBe(false)
    expect(isInside(join(root, 'a'), root)).toBe(false)
    expect(isSecretPath('.env')).toBe(true)
    expect(isSecretPath('docs/.env.example')).toBe(false)
    expect(isSecretPath('environment.md')).toBe(false)
  })
})

describe('resolveInside', () => {
  it('resolves files inside and refuses links that lead out', async () => {
    const root = tempDir()
    const base = join(root, 'storage', 'logs')
    mkdirSync(base, { recursive: true })
    writeFileSync(join(base, 'app.log'), 'ok')
    const outside = tempDir('agent-tools-outside-')
    writeFileSync(join(outside, 'id_rsa'), 'secret')
    expect(await resolveInside(base, 'app.log')).toBe(realOrUndefined(join(base, 'app.log')))
    await expect(resolveInside(base, '../../.env')).rejects.toMatchObject({ reason: 'outside' })
    await expect(resolveInside(base, 'missing.log')).rejects.toMatchObject({ code: 'ENOENT' })
    // A junction (no privileges needed on Windows) to a folder outside.
    if (tryLink(outside, join(base, 'out'), 'junction'))
      await expect(resolveInside(base, 'out/id_rsa')).rejects.toMatchObject({ reason: 'outside' })
    if (tryLink(join(outside, 'id_rsa'), join(base, 'link.log'), 'file'))
      await expect(resolveInside(base, 'link.log')).rejects.toMatchObject({ reason: 'outside' })
    // A link inside the folder to a secret file inside it is refused too.
    writeFileSync(join(base, '.env'), 'X=1')
    if (tryLink(join(base, '.env'), join(base, 'env.log'), 'file'))
      await expect(resolveInside(base, 'env.log')).rejects.toMatchObject({ reason: 'secret' })
    expect(realOrUndefined(join(root, 'nope'))).toBeUndefined()
  })
})
