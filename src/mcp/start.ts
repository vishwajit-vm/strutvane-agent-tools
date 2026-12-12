/**
 * Wire the MCP server for one app: learn which values to hide from its env files, build the tools'
 * context (child-process runner, lazy docs index), and serve until the input ends.
 *
 * `agents:mcp` calls this with the process's stdin and stdout; tests call it with in-memory
 * streams and a fixture app.
 *
 * @module
 */
import { readFileSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import type { Logger } from '@strutvane/framework/contracts'
import { buildDocsIndex, type DocsIndex } from '../docs/index-docs.ts'
import { knownSecrets } from '../project/env.ts'
import { DEFAULT_TIMEOUT_MS, runStrut, type Spawn } from '../project/strut.ts'
import { createRedactor } from '../redact.ts'
import type { ToolsContext } from '../tools/context.ts'
import { createTools } from '../tools/index.ts'
import { McpServer } from './server.ts'

/** The server's name in `initialize` (and in `.mcp.json`). */
export const SERVER_NAME = 'strutvane'

/** What the client is told at `initialize`. */
export const INSTRUCTIONS =
  'Read-only tools for this Strutvane app. Start with app_info. Use list_routes, list_models / describe_model and migration_status instead of guessing the app’s structure, list_config for setting names (values are never shown), read_logs for recent errors, and search_docs / read_doc for the installed packages’ docs. To change anything (migrate, generate files), run node strut commands yourself.'

/**
 * Options for {@link startAgentServer}.
 *
 * @example
 * await startAgentServer({ root: process.cwd(), appEnv: 'local', input: process.stdin, write: (t) => process.stdout.write(t) })
 */
export interface StartOptions {
  readonly root: string
  readonly appEnv: string | undefined
  readonly input: AsyncIterable<string | Uint8Array>
  readonly write: (text: string) => void
  readonly logger?: Logger
  /** Time one tool call may take, in milliseconds. Default 60,000. */
  readonly timeoutMs?: number
  /** For tests: the spawn used for `node strut` child processes. */
  readonly spawn?: Spawn
}

/**
 * Serve the app at `root` until `input` ends.
 *
 * @example
 * await startAgentServer({ root, appEnv: 'local', input: process.stdin, write })
 */
export async function startAgentServer(options: StartOptions): Promise<void> {
  const root = await realpath(options.root)
  const secrets = await knownSecrets(root)
  const redactor = createRedactor({
    secrets,
    maxString: 16_000,
    maxItems: 1_000,
    maxDepth: 12,
    maxChars: 600_000,
  })
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  let docs: Promise<DocsIndex> | undefined
  const context: ToolsContext = {
    root,
    appEnv: options.appEnv,
    strut: (args, signal) =>
      runStrut({
        root,
        args,
        signal,
        timeoutMs,
        ...(options.spawn === undefined ? {} : { spawn: options.spawn }),
        onStderr: (bytes) =>
          options.logger?.debug('agent-tools mcp: child stderr discarded', { bytes }),
      }),
    docs: () => {
      docs ??= buildDocsIndex(root)
      return docs
    },
  }
  const server = new McpServer({
    name: SERVER_NAME,
    title: 'Strutvane app (read-only)',
    version: packageVersion(),
    instructions: INSTRUCTIONS,
    tools: createTools(context),
    redactor,
    ...(options.logger === undefined ? {} : { logger: options.logger }),
    // A little longer than the child's own timeout, so the child's answer wins the race.
    callTimeoutMs: timeoutMs + 5_000,
    write: options.write,
  })
  options.logger?.info('agent-tools mcp: serving', { tools: 9, knownSecrets: secrets.length })
  await server.serve(options.input)
}

/** This package's version (for `serverInfo`), or `0.0.0` when package.json can't be read. */
export function packageVersion(): string {
  // `dist/<chunk>.mjs` once built, `src/mcp/start.ts` in tests.
  for (const candidate of ['../package.json', '../../package.json']) {
    try {
      const pkg: unknown = JSON.parse(readFileSync(new URL(candidate, import.meta.url), 'utf8'))
      if (
        typeof pkg === 'object' &&
        pkg !== null &&
        'name' in pkg &&
        pkg.name === '@strutvane/agent-tools' &&
        'version' in pkg &&
        typeof pkg.version === 'string'
      )
        return pkg.version
    } catch {
      // Try the next candidate.
    }
  }
  return '0.0.0'
}
