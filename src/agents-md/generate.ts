/**
 * The text of the generated `AGENTS.md` block, built from the app's own files.
 *
 * **Deterministic:** the same files give the same text, byte for byte. Nothing comes from the
 * clock, the machine or `.env` (which differs per developer): env key names come from the
 * committed `.env.example` only. That is what lets `node strut agents:sync --check` run in CI.
 *
 * **Safe to commit:** names only (packages, folders, files, models, fields, env keys), relative
 * paths, no values. Every name from a file is reduced to a plain set of characters before it is
 * written, so a strange field name in `resources.json` can't close the block's marker comment or
 * inject Markdown.
 *
 * **Bounded:** at most {@link MAX_MODELS} models (and {@link MAX_FIELDS} fields each) and
 * {@link MAX_ENV_KEYS} env keys are listed; the rest are counted.
 *
 * @module
 */
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { parseEnv } from '../project/env.ts'
import { KNOWN_FOLDERS, type ProjectFacts, readFacts } from '../project/facts.ts'
import { type ModelInfo, type ResourcesResult, readResources } from '../project/resources.ts'

/** Most models listed. */
export const MAX_MODELS = 100
/** Most fields listed per model. */
export const MAX_FIELDS = 30
/** Most env keys listed. */
export const MAX_ENV_KEYS = 200

/**
 * Everything the block is built from.
 *
 * @example
 * const input: AgentsMdInput = { facts, resources: { status: 'missing' }, envKeys: ['APP_NAME'] }
 */
export interface AgentsMdInput {
  readonly facts: ProjectFacts
  readonly resources: ResourcesResult
  /** Key names from `.env.example`, in file order. */
  readonly envKeys: readonly string[]
}

/**
 * Read the inputs from the app at `root`.
 *
 * @example
 * const block = renderBlock(await readAgentsMdInput('/srv/shop'))
 */
export async function readAgentsMdInput(root: string): Promise<AgentsMdInput> {
  let example = ''
  try {
    const path = join(root, '.env.example')
    if ((await stat(path)).size <= 256 * 1024) example = await readFile(path, 'utf8')
  } catch {
    // No .env.example: no keys to list.
  }
  return {
    facts: await readFacts(root),
    resources: await readResources(root),
    envKeys: [...parseEnv(example).keys()],
  }
}

/**
 * The block's body (without the markers), Markdown with `\n` line endings.
 *
 * @example
 * renderBlock(input).startsWith('## This app (generated)') // true
 */
export function renderBlock(input: AgentsMdInput): string {
  const { facts } = input
  const lines: string[] = []
  const add = (...more: string[]): void => {
    lines.push(...more)
  }
  add(
    '## This app (generated)',
    '',
    'Written by `@strutvane/agent-tools` from the app’s files. Refresh it with `node strut agents:sync`; edit anything outside the markers freely.',
    '',
    '### Stack',
    '',
    `- A Strutvane ${facts.isApplication ? 'application' : 'project'}${facts.name === null ? '' : ` (${code(facts.name)})`}: TypeScript (strict, ESM only), Node 24 or newer, **npm only** (never pnpm or yarn).`,
  )
  if (facts.packages.length > 0) {
    const list = facts.packages
      .map(
        (p) =>
          `${code(p.name)} ${p.installed === null ? `${safe(p.range)} (not installed)` : safe(p.installed)}${p.dev ? ' (dev)' : ''}`,
      )
      .join(', ')
    add(`- Strutvane packages: ${list}.`)
  }
  if (facts.database !== null) add(`- Database: ${safe(facts.database)}.`)
  add('', '### Commands', '')
  add(
    '- Project commands: `node strut <command>`; `node strut list` shows them all. Inspect the app with `node strut route:list`, `node strut models` and `node strut migrate:status` (each takes `--json`).',
  )
  const scripts = facts.scripts.filter((s) => s.name !== 'strut')
  if (scripts.length > 0)
    add(`- npm scripts: ${scripts.map((s) => `\`npm run ${safe(s.name)}\``).join(', ')}.`)
  const checks = ['test', 'typecheck', 'lint'].filter((name) =>
    scripts.some((s) => s.name === name),
  )
  if (checks.length > 0)
    add(`- Before you finish: ${checks.map((name) => `\`npm run ${name}\``).join(', then ')}.`)
  add('', '### Where things are', '')
  for (const [folder, what] of KNOWN_FOLDERS) {
    if (facts.folders.includes(folder)) add(`- \`${folder}/\`: ${what}.`)
  }
  if (facts.routeFiles.length > 0) add(`- Route files: ${facts.routeFiles.map(code).join(', ')}.`)
  if (facts.configFiles.length > 0)
    add(`- Config files (\`config/\`): ${facts.configFiles.map(code).join(', ')}.`)
  if (facts.policyFiles.length > 0)
    add(`- Policies (\`app/policies/\`): ${facts.policyFiles.map(code).join(', ')}.`)
  if (facts.folders.includes('database/migrations'))
    add(
      `- Migrations: ${facts.migrationCount} file${facts.migrationCount === 1 ? '' : 's'} in \`database/migrations/\`.`,
    )
  add('', '### Models', '')
  add(...modelLines(input.resources))
  add('', '### Environment keys', '')
  if (input.envKeys.length === 0) add('- No `.env.example` keys found.')
  else {
    const shown = input.envKeys.slice(0, MAX_ENV_KEYS).map(code).join(', ')
    const more = input.envKeys.length - MAX_ENV_KEYS
    add(
      `Names only, from \`.env.example\`. Values live in \`.env\`, which is never committed and never shown to you: ${shown}${more > 0 ? `, and ${more} more` : ''}.`,
    )
  }
  const tenant =
    input.resources.status === 'ok' && input.resources.models.some((m) => m.tenant !== null)
  add(
    '',
    '### Rules',
    '',
    '- Columns change only through a **new** migration in `database/migrations/`, then `node strut migrate`. Never edit a migration that has run.',
    '- Authorization is deny by default: a model without a policy in `app/policies/` is closed. Add or extend the policy with every new model or action.',
    ...(tenant
      ? [
          '- Tenant models are isolated by PostgreSQL row-level security and the ORM tenant scope. Never bypass the tenant scope or query across tenants.',
        ]
      : []),
    '- Errors are RFC 9457 problems with a stable lowercase `code`; messages come from message catalogs, not string literals.',
    '- Log through the framework logger, never `console.*`. Never log secrets, tokens, passwords or request bodies.',
    '- Never read, print or commit `.env` values, keys or tokens. A new setting gets a key in `.env.example` with an empty or safe value.',
    '- The read-only MCP server `node strut agents:mcp` (configured in `.mcp.json`) answers routes, models, migration status, config key names, recent log lines and the installed packages’ docs.',
  )
  return `${lines.join('\n')}\n`
}

function modelLines(resources: ResourcesResult): string[] {
  if (resources.status === 'missing')
    return [
      '- No `.strutvane/resources.json` yet: run `node strut migrate`, then `node strut agents:sync`.',
    ]
  if (resources.status === 'invalid')
    return [`- \`.strutvane/resources.json\` could not be used: ${safe(resources.reason)}.`]
  if (resources.models.length === 0)
    return ['- No models yet. Add a migration that creates a table, then `node strut migrate`.']
  const lines = ['From `.strutvane/resources.json` (written by `node strut migrate`).', '']
  for (const model of resources.models.slice(0, MAX_MODELS)) lines.push(modelLine(model))
  const more = resources.models.length - MAX_MODELS
  if (more > 0) lines.push(`- …and ${more} more (call the MCP tool \`list_models\`).`)
  return lines
}

function modelLine(model: ModelInfo): string {
  const traits = [
    `table ${code(model.table)}`,
    ...(model.tenant === null ? [] : ['tenant']),
    ...(model.softDeletes ? ['soft deletes'] : []),
  ]
  const fields = model.fields
    .slice(0, MAX_FIELDS)
    .map(
      (f) =>
        `${code(f.name)} ${safe(f.kind)}${f.references === null ? '' : ` → ${code(f.references)}`}`,
    )
  const moreFields = model.fields.length - MAX_FIELDS
  if (moreFields > 0) fields.push(`…${moreFields} more`)
  const relations = model.relations.map((r) => `${code(r.name)} (${safe(r.kind)} ${code(r.model)})`)
  return `- ${code(model.name)} (${traits.join(', ')}): ${fields.length > 0 ? fields.join(', ') : 'no fields'}${relations.length > 0 ? `; relations ${relations.join(', ')}` : ''}.`
}

/**
 * A name reduced to plain characters (letters, digits, `_ . : @ / + ^ ~ -`), at most 100 of
 * them; anything else becomes `?`.
 *
 * @example
 * safe('weird`name-->') // 'weird?name--?'
 */
export function safe(text: string): string {
  const clean = text.replace(/[^A-Za-z0-9_.:@/+^~-]/g, '?')
  return clean.length > 100 ? `${clean.slice(0, 100)}…` : clean
}

/** {@link safe}, in backticks. */
function code(text: string): string {
  return `\`${safe(text)}\``
}
