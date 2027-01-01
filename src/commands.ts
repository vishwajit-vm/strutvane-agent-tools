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
import { constants as fsConstants, type Stats } from 'node:fs'
import { lstat, readFile, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { type AnyCommand, CliError, defineCommand, EXIT } from '@strutvane/framework/console'
import { decideServerActivation } from './activation.ts'
import { readAgentsMdInput, renderBlock } from './agents-md/generate.ts'
import { AGENTS_FILE, planAgentsMd } from './agents-md/plan.ts'
import { startAgentServer } from './mcp/start.ts'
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
    // It honours --dry-run, so it says so: framework 0.6.2+ refuses --dry-run for commands
    // that don't declare it (dry_run_unsupported). Older frameworks ignore the field.
    supportsDryRun: true,
    async run(ctx) {
      const root = await realpath(ctx.requireProject().root)
      const path = join(root, AGENTS_FILE)
      const existing = await readOwned(path)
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
      // A new file is created exclusively (`wx`): if something appeared at the path since the
      // check, the write fails instead of following it.
      await writeFile(path, plan.text, {
        encoding: 'utf8',
        flag: writeFlags(plan.action === 'create'),
      })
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
      'Speaks the Model Context Protocol on stdin/stdout for Claude Code, Cursor, VS Code and other MCP clients (configured in .mcp.json by node strut add agent-tools). Tools: app_info, list_routes, list_models, describe_model, migration_status, list_config, read_logs, search_docs, read_doc. All read-only; values from .env are never returned. Runs only with APP_ENV=local, development, testing or test unless --allow-non-local is given.',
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
      // Ctrl+C (the CLI's signal) stops the server: running calls are aborted, their process trees
      // ended, and reading stdin stops.
      const signal = ctx.services.signal
      const endInput = (): void => {
        if (deps.input === undefined) process.stdin.destroy()
      }
      signal.addEventListener('abort', endInput, { once: true })
      try {
        await startAgentServer({
          root,
          appEnv: ctx.appEnv,
          input: deps.input ?? process.stdin,
          write,
          logger: ctx.log,
          timeoutMs,
          signal,
          ...(deps.spawn === undefined ? {} : { spawn: deps.spawn }),
        })
      } catch (error) {
        // Destroying stdin on Ctrl+C may end the read with an error: that is the expected stop.
        if (!signal.aborted) throw error
      } finally {
        signal.removeEventListener('abort', endInput)
      }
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
 * `AGENTS.md`'s text, or `undefined` when there is none. Only a plain file is used: a symbolic
 * link (dangling or not, pointing anywhere) or any other kind of file is refused, because sync
 * writes the result back to it, and a link could aim that write at a hook, a shell profile or
 * another project.
 */
async function readOwned(path: string): Promise<string | undefined> {
  let info: Stats
  try {
    info = await lstat(path)
  } catch (error) {
    if (isCode(error, 'ENOENT')) return undefined
    throw error
  }
  // A hard link (nlink > 1) is a second name for another file: writing would change that file too.
  if (!info.isFile() || info.nlink > 1)
    throw new CliError('agents_md_not_plain', {
      exitCode: EXIT.VALIDATION,
      params: {
        detail: `${AGENTS_FILE} is a link (symbolic or hard) or not a regular file, so it is not written. Replace it with a plain file.`,
      },
    })
  return readFile(path, 'utf8')
}

/**
 * Open flags for writing AGENTS.md: a new file is created exclusively (it fails if anything
 * appeared at the path since the check); an existing one is truncated without following a link
 * swapped in since the check (`O_NOFOLLOW`, where the platform has it).
 */
function writeFlags(create: boolean): number {
  const { O_WRONLY, O_CREAT, O_EXCL, O_TRUNC, O_NOFOLLOW } = fsConstants
  // O_CREAT on the truncating open too: Windows refuses O_TRUNC without it (EINVAL).
  return create ? O_WRONLY | O_CREAT | O_EXCL : O_WRONLY | O_CREAT | O_TRUNC | (O_NOFOLLOW ?? 0)
}

const commands: AnyCommand[] = agentCommands()

export default commands
