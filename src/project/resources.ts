/**
 * The app's models, read from `.strutvane/resources.json`.
 *
 * `node strut migrate` writes that file from the migrations (it is the framework's published
 * description of the app's tables: fields, relations, tenancy, soft deletes). Reading it needs no
 * database, no `.env` and no boot, so it works on a fresh clone. The framework does not export the
 * file's types or its reader (RFC §9), so this module validates the file itself and keeps only the
 * fields it knows, defensively: an unknown shape gives a clear `invalid` result, never a crash, and
 * nothing from the file is passed on unchecked.
 *
 * @module
 */
import { readFile, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { isInside } from '../paths.ts'

/** Where the framework writes the description of the app's resources. */
export const RESOURCES_FILE = '.strutvane/resources.json'

/** Biggest resources file read (a few hundred models fit easily). */
export const MAX_RESOURCES_BYTES: number = 8 * 1024 * 1024

/**
 * One field of a model.
 *
 * @example
 * const field: FieldInfo = { name: 'email', kind: 'string', nullable: false, required: true, unique: true, fillable: true, hidden: false, references: null }
 */
export interface FieldInfo {
  readonly name: string
  /** The column kind (`string`, `integer`, `uuid`, `timestamp`, `enum`, …). */
  readonly kind: string
  readonly nullable: boolean
  readonly required: boolean
  readonly unique: boolean
  readonly fillable: boolean
  /** Never sent by the API (password hashes and the like). The column still exists. */
  readonly hidden: boolean
  /** The table a foreign key points at, or `null`. */
  readonly references: string | null
  readonly maxLength?: number
  /** Allowed values of an enum column. */
  readonly options?: readonly string[]
}

/**
 * One relation of a model.
 *
 * @example
 * const relation: RelationInfo = { name: 'orders', kind: 'hasMany', model: 'orders', foreignKey: 'customer_id' }
 */
export interface RelationInfo {
  readonly name: string
  readonly kind: string
  /** The related resource (its table or route name, as `resources.json` writes it). */
  readonly model: string
  readonly foreignKey: string | null
}

/**
 * One model.
 *
 * @example
 * const model: ModelInfo = { name: 'Customer', table: 'customers', route: 'customers', primaryKey: 'id', softDeletes: false, timestamps: true, tenant: null, fields: [], relations: [] }
 */
export interface ModelInfo {
  readonly name: string
  readonly table: string
  readonly route: string | null
  readonly primaryKey: string | null
  readonly softDeletes: boolean
  readonly timestamps: boolean
  /** The tenant column, when rows belong to a tenant (row-level security applies). */
  readonly tenant: string | null
  readonly fields: readonly FieldInfo[]
  readonly relations: readonly RelationInfo[]
}

/** What reading `resources.json` gave. */
export type ResourcesResult =
  | {
      readonly status: 'ok'
      readonly models: readonly ModelInfo[]
      readonly internal: readonly string[]
    }
  | { readonly status: 'missing' }
  | { readonly status: 'invalid'; readonly reason: string }

/**
 * Read and validate `.strutvane/resources.json` in `root`.
 *
 * @example
 * const result = await readResources('/srv/shop')
 * if (result.status === 'ok') result.models.map((m) => m.name) // ['Customer', 'Order']
 */
export async function readResources(root: string): Promise<ResourcesResult> {
  const path = join(root, RESOURCES_FILE)
  let text: string
  try {
    const info = await stat(path)
    if (!info.isFile()) return { status: 'invalid', reason: `${RESOURCES_FILE} is not a file` }
    if (!isInside(await realpath(root), await realpath(path)))
      return { status: 'invalid', reason: `${RESOURCES_FILE} leads outside the app` }
    if (info.size > MAX_RESOURCES_BYTES)
      return { status: 'invalid', reason: `${RESOURCES_FILE} is larger than 8 MiB` }
    text = await readFile(path, 'utf8')
  } catch (error) {
    if (isCode(error, 'ENOENT') || isCode(error, 'ENOTDIR')) return { status: 'missing' }
    return { status: 'invalid', reason: `${RESOURCES_FILE} could not be read` }
  }
  return parseResources(text)
}

/**
 * Validate the text of a resources file (see {@link readResources}).
 *
 * @example
 * parseResources('{"version":1,"resources":[],"internal":["users"]}') // { status: 'ok', models: [], internal: ['users'] }
 */
export function parseResources(text: string): ResourcesResult {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return { status: 'invalid', reason: `${RESOURCES_FILE} is not valid JSON` }
  }
  if (!isRecord(data) || data['version'] !== 1 || !Array.isArray(data['resources']))
    return {
      status: 'invalid',
      reason: `${RESOURCES_FILE} has an unknown shape (expected version 1 with a resources list)`,
    }
  const models: ModelInfo[] = []
  for (const entry of data['resources']) {
    const model = toModel(entry)
    if (model !== undefined) models.push(model)
  }
  models.sort((a, b) => a.name.localeCompare(b.name, 'en'))
  const internal = Array.isArray(data['internal'])
    ? data['internal'].filter((name): name is string => typeof name === 'string').sort()
    : []
  return { status: 'ok', models, internal }
}

function toModel(entry: unknown): ModelInfo | undefined {
  if (!isRecord(entry)) return undefined
  const name = str(entry['model'])
  const table = str(entry['table'])
  if (name === undefined || table === undefined) return undefined
  const fields = Array.isArray(entry['fields'])
    ? entry['fields'].map(toField).filter((f): f is FieldInfo => f !== undefined)
    : []
  const relations = Array.isArray(entry['relations'])
    ? entry['relations'].map(toRelation).filter((r): r is RelationInfo => r !== undefined)
    : []
  return {
    name,
    table,
    route: str(entry['route']) ?? null,
    primaryKey: str(entry['primaryKey']) ?? null,
    softDeletes: entry['softDeletes'] === true,
    timestamps: entry['timestamps'] === true,
    tenant: str(entry['tenant']) ?? null,
    fields,
    relations,
  }
}

function toField(entry: unknown): FieldInfo | undefined {
  if (!isRecord(entry)) return undefined
  const name = str(entry['name'])
  if (name === undefined) return undefined
  const maxLength = entry['maxLength']
  const options = Array.isArray(entry['options'])
    ? entry['options'].filter((o): o is string => typeof o === 'string')
    : undefined
  return {
    name,
    kind: str(entry['kind']) ?? 'unknown',
    nullable: entry['nullable'] === true,
    required: entry['required'] === true,
    unique: entry['unique'] === true,
    fillable: entry['fillable'] === true,
    hidden: entry['hidden'] === true,
    references: str(entry['references']) ?? null,
    ...(typeof maxLength === 'number' && Number.isInteger(maxLength) ? { maxLength } : {}),
    ...(options !== undefined && options.length > 0 ? { options } : {}),
  }
}

function toRelation(entry: unknown): RelationInfo | undefined {
  if (!isRecord(entry)) return undefined
  const name = str(entry['name'])
  const kind = str(entry['kind'])
  const model = str(entry['resource'])
  if (name === undefined || kind === undefined || model === undefined) return undefined
  return { name, kind, model, foreignKey: str(entry['foreignKey']) ?? null }
}

/** A non-empty string of at most 256 characters, else `undefined`. */
function str(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' && value.length <= 256 ? value : undefined
}

/** A plain object (not an array, not null). */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** `true` when `error` is a Node system error with this `code`. */
export function isCode(error: unknown, code: string): boolean {
  return isRecord(error) && error['code'] === code
}

/**
 * The file name the framework uses for a model (`InvoiceLine` → `invoice-line`).
 *
 * @example
 * kebabCase('InvoiceLine') // 'invoice-line'
 */
export function kebabCase(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2')
    .replace(/[_\s]+/g, '-')
    .toLowerCase()
}
