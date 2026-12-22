/**
 * `list_routes`: the app's routes, from `node strut route:list --json` in a child process.
 *
 * The filters are applied here, to the redacted result: nothing the agent sends is passed to the
 * child, and nothing hidden can be probed through a filter.
 *
 * @module
 */
import type { ToolDefinition } from '../mcp/tool.ts'
import { ToolError } from '../mcp/tool.ts'
import { isRecord } from '../project/resources.ts'
import { strutData, type ToolsContext } from './context.ts'

/** Most routes returned. */
export const MAX_ROUTES = 500

/**
 * One route.
 *
 * @example
 * const row: RouteRow = { method: 'GET|HEAD', uri: '/api/posts', name: 'posts.index', action: 'PostController@index', middleware: ['auth'] }
 */
export interface RouteRow {
  readonly method: string
  readonly uri: string
  readonly name: string | null
  readonly action: string
  readonly middleware: readonly string[]
}

/**
 * The `list_routes` tool.
 *
 * @example
 * listRoutesTool(context).run({ path: 'posts' }, { signal })
 */
export function listRoutesTool(context: ToolsContext): ToolDefinition {
  return {
    name: 'list_routes',
    title: 'Routes',
    description:
      'Every route of the app (method, URI, name, controller action, middleware), like `node strut route:list`. Boots the app in a child process (a few seconds). Optional filters: path (URI contains), name (contains), method. Paths a package answers from a request hook (for example /api/auth/*) are not routes; requestHooks names those handlers.',
    input: {
      properties: {
        path: { type: 'string', description: 'Only URIs containing this text', maxLength: 200 },
        name: {
          type: 'string',
          description: 'Only route names containing this text',
          maxLength: 200,
        },
        method: {
          type: 'string',
          description: 'Only this HTTP method',
          maxLength: 7,
          enum: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
        },
      },
    },
    async run(args, { signal }) {
      const { data } = await strutData(context, ['route:list'], signal)
      if (!isRecord(data) || !Array.isArray(data['routes']))
        throw new ToolError('unexpected_output', 'node strut route:list --json gave no route list.')
      const path = typeof args['path'] === 'string' ? args['path'] : undefined
      const name = typeof args['name'] === 'string' ? args['name'] : undefined
      const method = typeof args['method'] === 'string' ? args['method'] : undefined
      const rows = data['routes']
        .map(toRow)
        .filter((row): row is RouteRow => row !== undefined)
        // Redacted before filtering: a filter on raw text would let a caller test guesses against
        // a hidden value (a token in a webhook path, say) one character at a time.
        .map((row) => context.redactor.value(row) as RouteRow)
        .filter(
          (row) =>
            (path === undefined || row.uri.includes(path)) &&
            (name === undefined || (row.name ?? '').includes(name)) &&
            (method === undefined || row.method.split('|').includes(method)),
        )
      const hooks = Array.isArray(data['requestHooks'])
        ? data['requestHooks'].filter((h): h is string => typeof h === 'string').slice(0, 50)
        : []
      return {
        total: typeof data['total'] === 'number' ? data['total'] : rows.length,
        matched: rows.length,
        routes: rows.slice(0, MAX_ROUTES),
        ...(rows.length > MAX_ROUTES ? { truncated: true } : {}),
        requestHooks: hooks,
      }
    },
  }
}

function toRow(entry: unknown): RouteRow | undefined {
  if (!isRecord(entry)) return undefined
  const method = entry['method']
  const uri = entry['uri']
  if (typeof method !== 'string' || typeof uri !== 'string') return undefined
  const middleware = Array.isArray(entry['middleware'])
    ? entry['middleware'].filter((m): m is string => typeof m === 'string').slice(0, 50)
    : []
  return {
    method,
    uri,
    name: typeof entry['name'] === 'string' ? entry['name'] : null,
    action: typeof entry['action'] === 'string' ? entry['action'] : '',
    middleware,
  }
}
