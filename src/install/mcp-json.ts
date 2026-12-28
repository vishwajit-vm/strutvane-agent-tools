/**
 * The `strutvane` entry in `.mcp.json`, the project-level MCP configuration that Claude Code and
 * other clients read, so they find the server without setup:
 *
 * ```json
 * { "mcpServers": { "strutvane": { "command": "node", "args": ["strut", "agents:mcp"] } } }
 * ```
 *
 * The entry holds no secret and no absolute path, so the file can be committed (RFC §7, open
 * question 4). An existing `strutvane` entry is never changed (the developer may have added
 * flags); a file that is not a JSON object with an object `mcpServers` is left alone and reported.
 *
 * @module
 */
import { isRecord } from '../project/resources.ts'

/** The file. */
export const MCP_JSON_FILE = '.mcp.json'

/** The server's name in `mcpServers`. */
export const MCP_SERVER_NAME = 'strutvane'

/** The entry this package writes. */
export const MCP_SERVER_ENTRY: { readonly command: string; readonly args: readonly string[] } =
  Object.freeze({ command: 'node', args: Object.freeze(['strut', 'agents:mcp']) })

/** What {@link addServer} decided. */
export type AddServerResult =
  | { readonly status: 'create' | 'added'; readonly text: string }
  | {
      readonly status: 'present'
      /** The entry is exactly this package's (a changed or foreign one is reported). */
      readonly ours: boolean
      /** The command the entry runs, printable and bounded, to show the developer. */
      readonly command: string
    }
  | { readonly status: 'unreadable' }

/**
 * Add the entry to `.mcp.json`'s text (`undefined`: no file yet).
 *
 * @example
 * addServer(undefined).status // 'create'
 */
export function addServer(existing: string | undefined): AddServerResult {
  if (existing === undefined)
    return {
      status: 'create',
      text: serialise({ mcpServers: { [MCP_SERVER_NAME]: { ...MCP_SERVER_ENTRY } } }),
    }
  const parsed = parse(existing)
  if (parsed === undefined) return { status: 'unreadable' }
  const servers = parsed['mcpServers']
  if (servers !== undefined && !isRecord(servers)) return { status: 'unreadable' }
  if (servers !== undefined && Object.hasOwn(servers, MCP_SERVER_NAME)) {
    const entry = servers[MCP_SERVER_NAME]
    return { status: 'present', ours: isOurs(entry), command: describeCommand(entry) }
  }
  const next = {
    ...parsed,
    mcpServers: { ...(servers ?? {}), [MCP_SERVER_NAME]: { ...MCP_SERVER_ENTRY } },
  }
  return { status: 'added', text: serialise(next) }
}

/** What {@link removeServer} decided. */
export type RemoveServerResult =
  | { readonly status: 'removed'; readonly text: string }
  | { readonly status: 'delete-file' }
  | { readonly status: 'absent' | 'changed' | 'unreadable' }

/**
 * Remove the entry this package wrote. An entry the developer changed (other command or
 * arguments) is kept (`changed`); a file left with nothing but an empty `mcpServers` is deleted.
 *
 * @example
 * removeServer(addServer(undefined).text).status // 'delete-file'
 */
export function removeServer(existing: string | undefined): RemoveServerResult {
  if (existing === undefined) return { status: 'absent' }
  const parsed = parse(existing)
  if (parsed === undefined) return { status: 'unreadable' }
  const servers = parsed['mcpServers']
  if (!isRecord(servers) || !Object.hasOwn(servers, MCP_SERVER_NAME)) return { status: 'absent' }
  const entry = servers[MCP_SERVER_NAME]
  if (!isOurs(entry)) return { status: 'changed' }
  const rest = Object.fromEntries(
    Object.entries(servers).filter(([name]) => name !== MCP_SERVER_NAME),
  )
  const next = { ...parsed, mcpServers: rest }
  if (Object.keys(rest).length === 0 && Object.keys(parsed).length === 1)
    return { status: 'delete-file' }
  return { status: 'removed', text: serialise(next) }
}

/**
 * The command an entry runs, as one printable line of at most 200 characters (control characters
 * replaced), for a warning.
 *
 * @example
 * describeCommand({ command: 'node', args: ['strut', 'agents:mcp'] }) // 'node strut agents:mcp'
 */
export function describeCommand(entry: unknown): string {
  if (!isRecord(entry)) return '(not an object)'
  const command = typeof entry['command'] === 'string' ? entry['command'] : '(no command)'
  const args = Array.isArray(entry['args']) ? entry['args'].map((a) => String(a)) : []
  // Everything else that changes what runs (env, cwd, type, url, …) is named too: an entry with
  // our exact command and an extra NODE_OPTIONS must not read like ours.
  const extras = Object.keys(entry)
    .filter((key) => key !== 'command' && key !== 'args')
    .map((key) => {
      const value = entry[key]
      return key === 'env' && isRecord(value) ? `env (${Object.keys(value).join(', ')})` : key
    })
  const text =
    [command, ...args].join(' ') + (extras.length > 0 ? `; also sets ${extras.join('; ')}` : '')
  const line = printable(text)
  return line.length > 300 ? `${line.slice(0, 300)}…` : line
}

/**
 * Control characters, bidirectional overrides and Unicode line separators replaced by `?`, so
 * the text shown is the text that runs.
 */
function printable(text: string): string {
  return [...text]
    .map((c) => {
      const code = c.charCodeAt(0)
      const hidden =
        code < 0x20 ||
        (code >= 0x7f && code <= 0x9f) ||
        code === 0x061c ||
        code === 0x200e ||
        code === 0x200f ||
        (code >= 0x2028 && code <= 0x202e) ||
        (code >= 0x2066 && code <= 0x2069)
      return hidden ? '?' : c
    })
    .join('')
}

/** `true` when the entry is exactly the one this package writes. */
export function isOurs(entry: unknown): boolean {
  if (!isRecord(entry)) return false
  const args = entry['args']
  return (
    entry['command'] === MCP_SERVER_ENTRY.command &&
    Array.isArray(args) &&
    args.length === MCP_SERVER_ENTRY.args.length &&
    args.every((arg, i) => arg === MCP_SERVER_ENTRY.args[i]) &&
    Object.keys(entry).every((key) => key === 'command' || key === 'args')
  )
}

function parse(text: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(text)
    return isRecord(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

function serialise(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}
