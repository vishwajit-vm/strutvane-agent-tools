/**
 * The app's env files, read for two things only: **key names** (what `list_config` and
 * `AGENTS.md` show) and **which values to hide** (the redactor's known secrets).
 *
 * No value read here is ever returned. `knownSecrets()` collects the values of every key that
 * looks secret (the framework's `looksSecret`, which also flags connection strings with
 * credentials, plus its `sensitiveKeyMatcher`), from every `.env` / `.env.*` file at the app root
 * except `.env.example`, so the redactor can replace them wherever they show up: in a log line, in
 * a driver's error message, in a doc snippet. Reading more files than the runtime would (all of
 * `.env.local`, `.env.testing`, …) is deliberate: more known secrets is the safe direction.
 *
 * The parser follows dotenv's rules closely enough for that purpose: `KEY=value`, an optional
 * `export `, `#` comments, single- or double-quoted values (double quotes may span lines and
 * unescape `\n`), and inline ` #` comments after unquoted values. Anything else is skipped.
 *
 * @module
 */
import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { parseEnv as nodeParseEnv } from 'node:util'
import { DEFAULT_SENSITIVE_KEYS, sensitiveKeyMatcher } from '@strutvane/framework/core'
import { looksSecret } from '@strutvane/framework/devkit'
import { isInside } from '../paths.ts'
import { MIN_SECRET_LENGTH } from '../redact.ts'

/** Biggest env file read, in bytes (bigger ones are skipped; real env files are a few KiB). */
export const MAX_ENV_FILE_BYTES: number = 256 * 1024

/** Most env files read from one folder. */
export const MAX_ENV_FILES = 20

const KEY = /^[A-Za-z_][A-Za-z0-9_.-]*$/

/**
 * Parse env file text into key/value pairs, in file order (a later duplicate wins).
 *
 * @example
 * parseEnv('export A=1\nB="two\\nlines" # comment') // Map { 'A' => '1', 'B' => 'two\nlines' }
 */
export function parseEnv(text: string): Map<string, string> {
  const values = new Map<string, string>()
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] ?? '').trim()
    if (line === '' || line.startsWith('#')) continue
    const body = line.startsWith('export ') ? line.slice(7).trimStart() : line
    const eq = body.indexOf('=')
    if (eq <= 0) continue
    const key = body.slice(0, eq).trim()
    if (!KEY.test(key)) continue
    let raw = body.slice(eq + 1).trim()
    const quote = raw[0]
    if (quote === '"' || quote === "'" || quote === '`') {
      // A quoted value ends at the next unescaped closing quote, possibly on a later line.
      let rest = raw.slice(1)
      let end = closingQuote(rest, quote)
      while (end === -1 && i + 1 < lines.length) {
        i++
        rest = `${rest}\n${lines[i] ?? ''}`
        end = closingQuote(rest, quote)
      }
      raw = end === -1 ? rest : rest.slice(0, end)
      values.set(key, quote === '"' ? raw.replace(/\\n/g, '\n').replace(/\\"/g, '"') : raw)
      continue
    }
    const comment = raw.search(/\s#/)
    values.set(key, (comment === -1 ? raw : raw.slice(0, comment)).trim())
  }
  return values
}

function closingQuote(text: string, quote: string): number {
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') i++
    else if (text[i] === quote) return i
  }
  return -1
}

/**
 * Key fragments whose values are secrets but which the framework's default list does not name
 * (yet): previous encryption keys (`APP_PREVIOUS_KEYS`), webhook URLs (a Slack webhook works as a
 * bearer secret), DSNs (they embed a key) and connection strings.
 */
export const EXTRA_SECRET_KEY_FRAGMENTS: readonly string[] = [
  'previouskeys',
  'webhook',
  'dsn',
  'connectionstring',
]

const isSensitiveKey = sensitiveKeyMatcher([
  ...DEFAULT_SENSITIVE_KEYS,
  ...EXTRA_SECRET_KEY_FRAGMENTS,
])

/**
 * `true` when the value of `key` must be treated as a secret.
 *
 * @example
 * isSecretKey('DB_PASSWORD', 'x')                 // true
 * isSecretKey('DB_URL', 'postgres://a:b@db/app') // true (credentials in the value)
 * isSecretKey('APP_NAME', 'Shop')                // false
 */
export function isSecretKey(key: string, value?: string): boolean {
  return (
    isSensitiveKey(key) ||
    looksSecret(key, value) ||
    (value !== undefined && urlPasswords(value).length > 0)
  )
}

/**
 * The passwords inside `scheme://user:password@host` values, raw and percent-decoded. The user
 * may be empty (`redis://:password@host`), and the password may hold unencoded `@` or `/`: the
 * credentials end at the **last** `@` of the authority.
 *
 * @example
 * urlPasswords('redis://:s3cret-pw@cache:6379') // ['s3cret-pw']
 */
export function urlPasswords(value: string): string[] {
  const out = new Set<string>()
  for (const match of value.matchAll(/[a-z][a-z0-9+.-]{0,31}:\/\/(\S*)/gi)) {
    const rest = match[1] ?? ''
    const at = rest.lastIndexOf('@')
    if (at === -1) continue
    const userInfo = rest.slice(0, at)
    const colon = userInfo.indexOf(':')
    if (colon === -1) continue
    const password = userInfo.slice(colon + 1)
    if (password === '') continue
    out.add(password)
    try {
      out.add(decodeURIComponent(password))
    } catch {
      // Not percent-encoded: the raw form is already listed.
    }
  }
  try {
    const parsed = new URL(value.trim())
    if (parsed.password !== '') {
      out.add(parsed.password)
      out.add(decodeURIComponent(parsed.password))
    }
  } catch {
    // Not a URL, or not decodable: the scan above covers it.
  }
  return [...out]
}

/**
 * Values to hide from one parsed env file: the value of every secret key, and the password part
 * of any credential URL (it may appear on its own elsewhere).
 *
 * @example
 * secretValues(parseEnv('DB_PASSWORD=hunter2-hunter2\nAPP_NAME=Shop')) // ['hunter2-hunter2']
 */
export function secretValues(values: ReadonlyMap<string, string>): string[] {
  const out: string[] = []
  for (const [key, value] of values) {
    if (value.length >= MIN_SECRET_LENGTH && isSecretKey(key, value)) out.push(value)
    for (const password of urlPasswords(value))
      if (password.length >= MIN_SECRET_LENGTH) out.push(password)
  }
  return out
}

/** `true` for env files whose values are secret: `.env`, `.env.*`, not `.env.example`. */
export function isValueEnvFile(name: string): boolean {
  return /^\.env(?:\..+)?$/.test(name) && name !== '.env.example'
}

/**
 * Every value to hide (see the module docs): from every value env file in `root`, read with this
 * module's parser **and** Node's own (`util.parseEnv`, which the app runtime uses), so a value is
 * known in whichever form the app ends up with; and from this process's environment (direnv, a
 * secrets manager, a shell `export`), whose values the `node strut` children inherit. Files that
 * are missing, unreadable, too big or not regular files are skipped: a redactor that knows fewer
 * secrets still has its patterns, and the server must start.
 *
 * @example
 * const secrets = await knownSecrets('/srv/shop')
 */
export async function knownSecrets(
  root: string,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<string[]> {
  const out = new Set<string>()
  const add = (values: ReadonlyMap<string, string>): void => {
    for (const value of secretValues(values)) out.add(value)
  }
  add(
    new Map(
      Object.entries(environment).filter((e): e is [string, string] => typeof e[1] === 'string'),
    ),
  )
  let names: string[] = []
  try {
    names = (await readdir(root)).filter(isValueEnvFile).sort().slice(0, MAX_ENV_FILES)
  } catch {
    names = []
  }
  for (const name of names) {
    const text = await readSmallFile(join(root, name))
    if (text === undefined) continue
    add(parseEnv(text))
    try {
      add(
        new Map(
          Object.entries(nodeParseEnv(text)).filter(
            (e): e is [string, string] => typeof e[1] === 'string',
          ),
        ),
      )
    } catch {
      // Node's parser refused the file: ours already read it.
    }
  }
  return [...out]
}

/**
 * The modification times of the value env files in `root`, as one string: when it changes, the
 * known secrets are read again.
 *
 * @example
 * await envFingerprint('/srv/shop') // '.env:1765600000000;.env.local:1765600000500'
 */
export async function envFingerprint(root: string): Promise<string> {
  try {
    const names = (await readdir(root)).filter(isValueEnvFile).sort().slice(0, MAX_ENV_FILES)
    const parts: string[] = []
    for (const name of names) {
      try {
        const info = await stat(join(root, name))
        parts.push(`${name}:${info.mtimeMs}:${info.size}`)
      } catch {
        parts.push(`${name}:gone`)
      }
    }
    return parts.join(';')
  } catch {
    return ''
  }
}

/**
 * One env key as the tools show it: its name and facts about it, never its value.
 *
 * @example
 * const key: EnvKeyInfo = { name: 'DB_PASSWORD', documented: true, hasLocalValue: true, hidden: true }
 */
export interface EnvKeyInfo {
  readonly name: string
  /** Listed in `.env.example`. */
  readonly documented: boolean
  /** Has a non-empty value in `.env`. */
  readonly hasLocalValue: boolean
  /** Its value is treated as a secret (by name, or because the local value holds credentials). */
  readonly hidden: boolean
}

/**
 * Key names from `.env.example` (in file order) and `.env` (new ones after, sorted), with facts.
 *
 * @example
 * (await envKeyInfo('/srv/shop')).map((k) => k.name) // ['APP_NAME', 'APP_ENV', …]
 */
export async function envKeyInfo(root: string): Promise<EnvKeyInfo[]> {
  const example = parseEnv((await readSmallFile(join(root, '.env.example'), root)) ?? '')
  const local = parseEnv((await readSmallFile(join(root, '.env'), root)) ?? '')
  const names = [...example.keys(), ...[...local.keys()].filter((k) => !example.has(k)).sort()]
  return names.map((name) => {
    const value = local.get(name)
    return {
      name,
      documented: example.has(name),
      hasLocalValue: value !== undefined && value !== '',
      hidden: isSecretKey(name, value),
    }
  })
}

/**
 * The value of one non-secret key (for example `DB_CONNECTION`), from `.env` (unless
 * `exampleOnly`, which deterministic output such as `AGENTS.md` uses), then `.env.example`. Secret
 * keys always give `undefined`.
 *
 * @example
 * await plainEnvValue('/srv/shop', 'DB_CONNECTION') // 'postgres'
 */
export async function plainEnvValue(
  root: string,
  key: string,
  exampleOnly = false,
): Promise<string | undefined> {
  if (isSecretKey(key)) return undefined
  for (const file of exampleOnly ? ['.env.example'] : ['.env', '.env.example']) {
    const value = parseEnv((await readSmallFile(join(root, file), root)) ?? '').get(key)
    if (value !== undefined && value !== '' && !isSecretKey(key, value)) return value
  }
  return undefined
}

/**
 * A regular file of at most {@link MAX_ENV_FILE_BYTES}, as UTF-8; `undefined` otherwise. With
 * `root`, the file's real path must also stay inside the real `root` (its content is shown, so
 * a link out of the app must not be followed).
 */
async function readSmallFile(path: string, root?: string): Promise<string | undefined> {
  try {
    if (root !== undefined && !isInside(await realpath(root), await realpath(path)))
      return undefined
    const info = await stat(path)
    if (!info.isFile() || info.size > MAX_ENV_FILE_BYTES) return undefined
    return await readFile(path, 'utf8')
  } catch {
    return undefined
  }
}
