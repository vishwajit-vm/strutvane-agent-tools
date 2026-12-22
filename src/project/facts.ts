/**
 * Facts about the app, read from its files: what `AGENTS.md` and the `app_info` tool describe.
 *
 * Only structure is read, never data: `package.json` (name, scripts, the `@strutvane/*`
 * dependencies), the installed versions of those packages, which of the conventional folders
 * exist, the file names in `config/`, `app/policies/` and `database/migrations/`, and the database
 * driver **name** (`DB_CONNECTION`, only when it is one of the known drivers). Everything is
 * sorted, and nothing depends on the clock or the machine, so the same files always give the same
 * facts (`agents:sync --check` relies on it).
 *
 * @module
 */
import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { isInside } from '../paths.ts'
import { plainEnvValue } from './env.ts'
import { isRecord } from './resources.ts'

/** The conventional folders of a Strutvane app, and what each holds. */
export const KNOWN_FOLDERS: readonly (readonly [path: string, what: string])[] = [
  ['app/models', 'models'],
  ['app/policies', 'policies (`<model>.policy.ts`, deny by default)'],
  ['app/http/controllers', 'controllers'],
  ['app/http/middleware', 'middleware'],
  ['app/http/requests', 'form requests (validation)'],
  ['app/providers', 'service providers'],
  ['app/jobs', 'queued jobs'],
  ['app/mail', 'mailers'],
  ['app/notifications', 'notifications'],
  ['bootstrap', '`app.ts` (the application) and `providers.ts`'],
  ['config', 'settings (`defineConfig((env) => …)`, listed in `config/index.ts`)'],
  ['database/migrations', 'migrations (the only place columns are defined)'],
  ['database/factories', 'model factories'],
  ['database/seeders', 'seeders'],
  ['routes', 'routes (`web.ts`, `api.ts`)'],
  ['resources/ui', 'the admin UI (React)'],
  ['storage/logs', 'log files'],
  ['tests', 'tests'],
]

/** Database drivers whose name may be shown. Anything else is reported as `other`. */
export const KNOWN_DRIVERS: readonly string[] = [
  'sqlite',
  'postgres',
  'pgsql',
  'postgresql',
  'pglite',
  'mysql',
  'mariadb',
]

/** Most entries listed per folder (the rest are counted). */
export const MAX_LISTED = 200

/** Biggest `package.json` read. */
const MAX_PACKAGE_JSON_BYTES = 1024 * 1024

/**
 * One installed Strutvane package.
 *
 * @example
 * const pkg: PackageFact = { name: '@strutvane/framework', range: '^0.4.0', installed: '0.4.2', dev: false }
 */
export interface PackageFact {
  readonly name: string
  /** The range in `package.json`. */
  readonly range: string
  /** The version in `node_modules`, or `null` when not installed. */
  readonly installed: string | null
  readonly dev: boolean
}

/**
 * The facts (see the module docs).
 *
 * @example
 * const facts = await readFacts('/srv/shop')
 * facts.packages.map((p) => p.name) // ['@strutvane/agent-tools', '@strutvane/framework', …]
 */
export interface ProjectFacts {
  /** `package.json` `name`, or `null`. */
  readonly name: string | null
  readonly packages: readonly PackageFact[]
  /** `package.json` scripts: name and command. */
  readonly scripts: readonly { readonly name: string; readonly command: string }[]
  /** The {@link KNOWN_FOLDERS} that exist. */
  readonly folders: readonly string[]
  /** `config/*.ts` file names. */
  readonly configFiles: readonly string[]
  /** `app/policies/*.ts` file names. */
  readonly policyFiles: readonly string[]
  /** `routes/*.ts` file names. */
  readonly routeFiles: readonly string[]
  /** How many migration files `database/migrations` holds. */
  readonly migrationCount: number
  /** The database driver name (`sqlite`, `postgres`, …), `other`, or `null` when unset. */
  readonly database: string | null
  /** `strut.js` exists (the project CLI entry). */
  readonly hasStrut: boolean
  /** `bootstrap/app.ts` exists (a v2 application). */
  readonly isApplication: boolean
}

/**
 * Read the facts of the app at `root`.
 *
 * @example
 * await readFacts('/srv/shop')
 */
export async function readFacts(
  root: string,
  options: { readonly localEnv?: boolean } = {},
): Promise<ProjectFacts> {
  const pkg = await readPackageJson(root)
  const folders: string[] = []
  for (const [folder] of KNOWN_FOLDERS) if (await isDir(join(root, folder))) folders.push(folder)
  // `.env` differs per machine: deterministic output (AGENTS.md) reads .env.example only.
  const driver = await plainEnvValue(root, 'DB_CONNECTION', options.localEnv !== true)
  return {
    name: pkg !== undefined && typeof pkg['name'] === 'string' ? pkg['name'].slice(0, 214) : null,
    packages: await packageFacts(root, pkg),
    scripts: scriptFacts(pkg),
    folders,
    configFiles: await fileNames(join(root, 'config'), (n) => n.endsWith('.ts')),
    policyFiles: await fileNames(join(root, 'app', 'policies'), (n) => n.endsWith('.ts')),
    routeFiles: await fileNames(join(root, 'routes'), (n) => n.endsWith('.ts')),
    migrationCount: (
      await fileNames(
        join(root, 'database', 'migrations'),
        (n) => /\.(?:ts|sql)$/.test(n),
        Infinity,
      )
    ).length,
    database:
      driver === undefined
        ? null
        : KNOWN_DRIVERS.includes(driver.toLowerCase())
          ? driver.toLowerCase()
          : 'other',
    hasStrut: await isFile(join(root, 'strut.js')),
    isApplication: await isFile(join(root, 'bootstrap', 'app.ts')),
  }
}

/** Parsed `package.json`, or `undefined` when missing, too big or not an object. */
export async function readPackageJson(root: string): Promise<Record<string, unknown> | undefined> {
  const text = await readSmall(join(root, 'package.json'), MAX_PACKAGE_JSON_BYTES, root)
  if (text === undefined) return undefined
  try {
    const parsed: unknown = JSON.parse(text)
    return isRecord(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

/** A scoped Strutvane package name: no path tricks can hide in it. */
const STRUTVANE_PACKAGE = /^@strutvane\/[a-z0-9][a-z0-9._-]{0,100}$/

/**
 * The installed version of a package, from `node_modules/<name>/package.json`; `null` when it is
 * not installed or the name is not a plain package name.
 *
 * @example
 * await installedVersion('/srv/shop', '@strutvane/framework') // '0.4.2'
 */
export async function installedVersion(root: string, name: string): Promise<string | null> {
  if (!STRUTVANE_PACKAGE.test(name)) return null
  const text = await readSmall(
    join(root, 'node_modules', ...name.split('/'), 'package.json'),
    MAX_PACKAGE_JSON_BYTES,
  )
  if (text === undefined) return null
  try {
    const parsed: unknown = JSON.parse(text)
    return isRecord(parsed) && typeof parsed['version'] === 'string'
      ? parsed['version'].slice(0, 64)
      : null
  } catch {
    return null
  }
}

async function packageFacts(
  root: string,
  pkg: Record<string, unknown> | undefined,
): Promise<PackageFact[]> {
  if (pkg === undefined) return []
  const out: PackageFact[] = []
  for (const [field, dev] of [
    ['dependencies', false],
    ['devDependencies', true],
  ] as const) {
    const deps = pkg[field]
    if (!isRecord(deps)) continue
    for (const [name, range] of Object.entries(deps)) {
      if (!STRUTVANE_PACKAGE.test(name) || typeof range !== 'string') continue
      if (out.some((p) => p.name === name)) continue
      out.push({
        name,
        range: range.slice(0, 64),
        installed: await installedVersion(root, name),
        dev,
      })
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'en'))
}

function scriptFacts(
  pkg: Record<string, unknown> | undefined,
): { readonly name: string; readonly command: string }[] {
  const scripts = pkg?.['scripts']
  if (!isRecord(scripts)) return []
  return Object.entries(scripts)
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
    .map(([name, command]) => ({ name: name.slice(0, 64), command: command.slice(0, 200) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'en'))
    .slice(0, 50)
}

/** Sorted names of regular files in `dir` that pass `keep` (at most `max`). */
export async function fileNames(
  dir: string,
  keep: (name: string) => boolean,
  max: number = MAX_LISTED,
): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    return entries
      .filter((e) => e.isFile() && keep(e.name))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b, 'en'))
      .slice(0, max)
  } catch {
    return []
  }
}

async function isDir(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

/**
 * A regular file of at most `max` bytes, as UTF-8; `undefined` otherwise. With `root`, the file's
 * real path must also stay inside the real `root` (a link out of the app is not followed).
 */
export async function readSmall(
  path: string,
  max: number,
  root?: string,
): Promise<string | undefined> {
  try {
    if (root !== undefined && !isInside(await realpath(root), await realpath(path)))
      return undefined
    const info = await stat(path)
    if (!info.isFile() || info.size > max) return undefined
    return await readFile(path, 'utf8')
  } catch {
    return undefined
  }
}
