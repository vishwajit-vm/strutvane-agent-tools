/**
 * `node strut agents:sync` and `node strut agents:mcp` (package.json `strutvane.commands`).
 *
 * - **`agents:sync`** refreshes the generated block of `AGENTS.md` from the app's files (RFC §3).
 *   `--check` writes nothing and exits 1 when the block is missing or stale (for CI); the global
 *   `--dry-run` also writes nothing. Broken markers exit 3 and change nothing.
 * - **`agents:mcp`** runs the read-only MCP server on stdin/stdout (RFC §4). It refuses to start
 *   unless `APP_ENV` is a development value or `--allow-non-local` is given, and refuses `--json`
 *   (stdout belongs to the protocol). It prints nothing but protocol messages on stdout:
 *   diagnostics go through the CLI's logger (stderr).
 *
 * Writing raw protocol to `process.stdout` is the one place this package does so; it is not a
 * console call, and the framework's `Output` can't be used because its text mode adds nothing
 * the protocol allows.
 *
 * @module
 */
import { readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { type AnyCommand, CliError, defineCommand, EXIT } from '@strutvane/framework/console'
import { decideServerActivation } from './activation.ts'
import { readAgentsMdInput, renderBlock } from './agents-md/generate.ts'
import { AGENTS_FILE, planAgentsMd } from './agents-md/plan.ts'
import { startAgentServer } from './mcp/start.ts'
import { isInside } from './paths.ts'
import { isCode } from './project/resources.ts'
import type { Spawn } from './project/strut.ts'

/**
 * What the commands use from the outside world (tests pass in-memory streams).
 *
 * @example
 * agentCommands({ input: fakeStdin, write: (t) => out.push(t) })
 */
export interface AgentCommandDeps {
  readonly input?: AsyncIterable<string | Uint8Array>
  readonly write?: (text: string) => void
  readonly spawn?: Spawn
}

/**
 * The commands.
 *
 * @example
 * export default agentCommands()
 */
export function agentCommands(deps: AgentCommandDeps = {}): AnyCommand[] {
  const sync = defineCommand({
    name: 'agents:sync',
    description: "Refresh the generated block of AGENTS.md from the app's files",
    details:
      'Rewrites only the text between the strutvane:agent-tools markers (adding the block, or the file, when missing). Everything else in AGENTS.md is yours. --check writes nothing and exits 1 when the block is stale.',
    flags: {
      check: {
        type: 'boolean',
        description: 'Write nothing; exit 1 when AGENTS.md is missing the block or it is stale',
      },
    },
    examples: ['node strut agents:sync', 'node strut agents:sync --check'],
    async run(ctx) {
      const root = await realpath(ctx.requireProject().root)
      const path = join(root, AGENTS_FILE)
      const existing = await readOwned(root, path)
      const plan = planAgentsMd(existing, renderBlock(await readAgentsMdInput(root)), 'sync')
      if (plan.action === 'broken')
        throw new CliError('agents_md_markers_broken', {
          exitCode: EXIT.VALIDATION,
          params: {
            detail: `${AGENTS_FILE} was not changed: its strutvane:agent-tools markers are broken (${plan.reason}). Delete both marker lines and the text between them, then run node strut agents:sync again.`,
          },
        })
      if (!('text' in plan)) {
        ctx.out.success(`${AGENTS_FILE} is up to date.`)
        return { data: { file: AGENTS_FILE, action: 'unchanged' } }
      }
      if (ctx.flags.check === true) {
        ctx.out.warn(`${AGENTS_FILE} is out of date: run node strut agents:sync.`)
        return {
          data: { file: AGENTS_FILE, action: plan.action, stale: true },
          exitCode: EXIT.FAILURE,
        }
      }
      if (ctx.globals.dryRun) {
        ctx.out.line(`Would ${plan.action === 'create' ? 'create' : 'update'} ${AGENTS_FILE}.`)
        return { data: { file: AGENTS_FILE, action: plan.action, dryRun: true } }
      }
      await writeFile(path, plan.text, 'utf8')
      ctx.out.success(
        plan.action === 'create'
          ? `Created ${AGENTS_FILE}.`
          : `Updated the generated block of ${AGENTS_FILE}.`,
      )
      return { data: { file: AGENTS_FILE, action: plan.action } }
    },
  })

  const mcp = defineCommand({
    name: 'agents:mcp',
    description: 'Run the local, read-only MCP server for coding agents (stdio)',
    details:
      'Speaks the Model Context Protocol on stdin/stdout for Claude Code, Cursor, VS Code and other MCP clients (configured in .mcp.json by install:agent-tools). Tools: app_info, list_routes, list_models, describe_model, migration_status, list_config, read_logs, search_docs, read_doc. All read-only; values from .env are never returned. Runs only with APP_ENV=local, development, testing or test unless --allow-non-local is given.',
    flags: {
      'allow-non-local': {
        type: 'boolean',
        description: 'Run even when APP_ENV is not a development environment (not recommended)',
      },
      timeout: {
        type: 'string',
        valueName: '<seconds>',
        description: 'Longest a tool may take (1–600, default 60)',
      },
    },
    examples: ['node strut agents:mcp'],
    async run(ctx) {
      if (ctx.globals.json)
        throw new CliError('agents_mcp_json', {
          exitCode: EXIT.USAGE,
          params: { detail: 'agents:mcp speaks MCP on stdout, so --json is not available.' },
        })
      const activation = decideServerActivation(ctx.appEnv, ctx.flags['allow-non-local'] === true)
      if (!activation.run)
        throw new CliError('agents_mcp_not_local', {
          exitCode: EXIT.USAGE,
          params: { detail: activation.reason },
        })
      if (activation.warn)
        ctx.log.warn(
          'agent-tools mcp: running outside a development environment (--allow-non-local)',
          {
            appEnv: (ctx.appEnv ?? '').slice(0, 32),
          },
        )
      const timeoutMs = parseTimeout(ctx.flags.timeout)
      const root = ctx.requireProject().root
      const write =
        deps.write ??
        ((text: string): void => {
          process.stdout.write(text)
        })
      if (deps.write === undefined) process.stdout.on('error', () => undefined)
      await startAgentServer({
        root,
        appEnv: ctx.appEnv,
        input: deps.input ?? process.stdin,
        write,
        logger: ctx.log,
        timeoutMs,
        ...(deps.spawn === undefined ? {} : { spawn: deps.spawn }),
      })
      return undefined
    },
  })

  return [sync, mcp]
}

/** `--timeout` in seconds (1–600) as milliseconds; a bad value is a usage error. */
export function parseTimeout(value: string | undefined): number {
  if (value === undefined) return 60_000
  const seconds = /^\d{1,3}$/.test(value) ? Number(value) : Number.NaN
  if (!(seconds >= 1 && seconds <= 600))
    throw new CliError('agents_mcp_timeout', {
      exitCode: EXIT.USAGE,
      params: { detail: '--timeout must be a whole number of seconds from 1 to 600.' },
    })
  return seconds * 1000
}

/**
 * `AGENTS.md`'s text, or `undefined` when there is none. A file whose real path leaves the app
 * (a symlink to somewhere else) is refused: sync would otherwise write through it.
 */
async function readOwned(root: string, path: string): Promise<string | undefined> {
  let real: string
  try {
    real = await realpath(path)
  } catch (error) {
    if (isCode(error, 'ENOENT')) return undefined
    throw error
  }
  if (!isInside(root, real) || !(await stat(real)).isFile())
    throw new CliError('agents_md_outside', {
      exitCode: EXIT.VALIDATION,
      params: {
        detail: `${AGENTS_FILE} is a link to a file outside the app, so it is not written. Replace it with a plain file.`,
      },
    })
  return readFile(real, 'utf8')
}

const commands: AnyCommand[] = agentCommands()

export default commands
