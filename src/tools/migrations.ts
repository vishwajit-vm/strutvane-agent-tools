/**
 * `migration_status`: which migrations ran, which are pending and which drifted, from
 * `node strut migrate:status --json` in a child process (it connects to the database).
 *
 * Both shapes the framework's command returns are read: an application's (`ran`, `pending`,
 * `drift` with `migration`) and an older `strutvane.config.ts` project's (`applied`, `pending`,
 * `drift` with `name`).
 *
 * @module
 */
import type { ToolDefinition } from '../mcp/tool.ts'
import { ToolError } from '../mcp/tool.ts'
import { isRecord } from '../project/resources.ts'
import { strutData, type ToolsContext } from './context.ts'

/** Most migrations listed per group. */
export const MAX_MIGRATIONS = 1_000

/**
 * The `migration_status` tool.
 *
 * @example
 * migrationStatusTool(context).run({}, { signal })
 */
export function migrationStatusTool(context: ToolsContext): ToolDefinition {
  return {
    name: 'migration_status',
    title: 'Migration status',
    description:
      'Which migrations have run (with their batch), which are pending and which have drifted (a ran migration whose file changed, or one that is gone), like `node strut migrate:status`. Connects to the database in a child process. Read-only: to apply migrations, run `node strut migrate` yourself.',
    input: { properties: {} },
    async run(_args, { signal }) {
      const { data } = await strutData(context, ['migrate:status'], signal)
      if (!isRecord(data))
        throw new ToolError('unexpected_output', 'node strut migrate:status --json gave no status.')
      const ranSource = Array.isArray(data['ran'])
        ? data['ran']
        : Array.isArray(data['applied'])
          ? data['applied']
          : []
      const ran = ranSource
        .map((entry) =>
          isRecord(entry)
            ? {
                name: nameOf(entry),
                batch: typeof entry['batch'] === 'number' ? entry['batch'] : null,
              }
            : undefined,
        )
        .filter(
          (entry): entry is { name: string; batch: number | null } =>
            entry !== undefined && entry.name !== '',
        )
      const pending = (Array.isArray(data['pending']) ? data['pending'] : []).filter(
        (name): name is string => typeof name === 'string',
      )
      const drift = (Array.isArray(data['drift']) ? data['drift'] : [])
        .map((entry) =>
          isRecord(entry)
            ? { name: nameOf(entry), kind: typeof entry['kind'] === 'string' ? entry['kind'] : '' }
            : undefined,
        )
        .filter(
          (entry): entry is { name: string; kind: string } =>
            entry !== undefined && entry.name !== '',
        )
      return {
        ran: ran.slice(0, MAX_MIGRATIONS),
        pending: pending.slice(0, MAX_MIGRATIONS),
        drift: drift.slice(0, MAX_MIGRATIONS),
        summary: `${ran.length} ran, ${pending.length} pending, ${drift.length} drifted`,
      }
    },
  }
}

function nameOf(entry: Record<string, unknown>): string {
  const name = entry['migration'] ?? entry['name']
  return typeof name === 'string' ? name : ''
}
