/**
 * Path rules: every file the package reads stays inside a known folder, through `..`, absolute
 * paths, symlinks and junctions.
 *
 * The MCP tools take no paths from the agent: logs are addressed by a file **name**, docs by an id
 * from the index. These helpers are the second wall behind that: whatever name reaches them, the
 * file read is resolved with `realpath` and must stay inside the real folder it belongs to, and
 * secret files (`.env*` other than `.env.example`, anything under `.git`) are refused outright.
 *
 * Why `realpath` and not just `path.resolve`: `storage/logs/app.log` can be a symlink (or a
 * Windows junction) to `~/.ssh/id_ed25519`; only the real path tells.
 *
 * @module
 */
import { realpathSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'

/**
 * A path that would leave its folder, or a file the package never reads.
 *
 * @example
 * try { await resolveInside(root, '../.env') } catch (e) { e instanceof PathRefusedError } // true
 */
export class PathRefusedError extends Error {
  /** Why: `outside` (leaves the folder), `invalid` (not a plain relative path) or `secret`. */
  readonly reason: 'outside' | 'invalid' | 'secret'

  constructor(reason: 'outside' | 'invalid' | 'secret') {
    super(
      reason === 'secret'
        ? 'This file holds secrets and is never read.'
        : reason === 'outside'
          ? 'This path leaves the folder it must stay in.'
          : 'This is not a plain relative path.',
    )
    this.name = 'PathRefusedError'
    this.reason = reason
  }
}

/**
 * `true` when `child` is `parent` or inside it (both absolute, already real paths). Uses
 * `path.relative`, which compares case-insensitively on Windows.
 *
 * @example
 * isInside('/srv/app', '/srv/app/storage/logs') // true
 * isInside('/srv/app', '/srv/app-old')         // false
 */
export function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child)
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`))
}

/**
 * `true` for files the package never reads: `.env` and `.env.*` other than `.env.example`, and
 * anything with a `.git` segment. `path` is relative, with `/` or `\`.
 *
 * @example
 * isSecretPath('.env.local')   // true
 * isSecretPath('.env.example') // false
 */
export function isSecretPath(path: string): boolean {
  const segments = path.split(/[\\/]/)
  return segments.some(
    (segment) =>
      segment.toLowerCase() === '.git' ||
      (/^\.env(?:\..*)?$/i.test(segment) && segment.toLowerCase() !== '.env.example'),
  )
}

/**
 * Check that `path` is a plain relative path: not empty, not absolute, no drive letter, no NUL,
 * no `..` segment, not a secret file. Returns it with `/` separators.
 *
 * @example
 * plainRelative('storage/logs/app.log') // 'storage/logs/app.log'
 */
export function plainRelative(path: string): string {
  if (path === '' || path.length > 1024 || path.includes('\0'))
    throw new PathRefusedError('invalid')
  if (isAbsolute(path) || /^[A-Za-z]:/.test(path) || path.startsWith('\\') || path.startsWith('/'))
    throw new PathRefusedError('outside')
  const segments = path.split(/[\\/]/).filter((segment) => segment !== '' && segment !== '.')
  if (segments.length === 0) throw new PathRefusedError('invalid')
  if (segments.includes('..')) throw new PathRefusedError('outside')
  const clean = segments.join('/')
  if (isSecretPath(clean)) throw new PathRefusedError('secret')
  return clean
}

/**
 * Resolve `path` inside `base` and return the real absolute path of an existing file or folder.
 * Throws {@link PathRefusedError} when the path is not plain, is a secret file, or its real path
 * (after symlinks and junctions) leaves the real `base`. A missing file rejects with the
 * underlying `ENOENT` error.
 *
 * @example
 * await resolveInside('/srv/app/storage/logs', 'strutvane.log') // '/srv/app/storage/logs/strutvane.log'
 */
export async function resolveInside(base: string, path: string): Promise<string> {
  const clean = plainRelative(path)
  const realBase = await realpath(base)
  const real = await realpath(join(realBase, clean))
  if (!isInside(realBase, real)) throw new PathRefusedError('outside')
  if (isSecretPath(relative(realBase, real))) throw new PathRefusedError('secret')
  return real
}

/**
 * The real path of `path`, or `undefined` when it does not exist (or can't be resolved).
 *
 * @example
 * realOrUndefined('/srv/app/missing') // undefined
 */
export function realOrUndefined(path: string): string | undefined {
  try {
    return realpathSync.native(path)
  } catch {
    return undefined
  }
}
