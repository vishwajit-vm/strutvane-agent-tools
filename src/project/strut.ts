/**
 * Run one of the app's own `node strut` commands in a child process and read its `--json`
 * envelope.
 *
 * Used by `list_routes` (`route:list`) and `migration_status` (`migrate:status`): both need a
 * booted app or a database connection, and the framework keeps the code behind them internal
 * (RFC §9). The CLI's `--json` envelope (`schemaVersion`, `ok`, `data`, `error`) is a public,
 * versioned contract, and a child process keeps app code, database pools and a hung boot out of
 * the MCP server's process.
 *
 * **Failure handling (named up front):**
 *
 * | Scenario | Result |
 * |---|---|
 * | no `strut.js` in the app root | `strut_missing`, nothing spawned |
 * | the child can't start | `spawn_failed` |
 * | no answer within the timeout, or the call was cancelled | the child is killed; `timeout` / `cancelled` |
 * | more than {@link MAX_OUTPUT_BYTES} on stdout | the child is killed; `output_too_large` |
 * | stdout holds no envelope (a crash before the CLI started) | `no_envelope` |
 * | the envelope reports an error | `command_failed` with the CLI's `code` and its message |
 *
 * **Safety:** `spawn` with an argument array (no shell); fixed arguments only (filters are applied
 * by the caller to the result, never passed on); stderr is read and discarded (a failing boot can
 * print anything there), only its size is reported. The envelope's message is returned as it is:
 * the MCP server redacts every tool result on the way out.
 *
 * @module
 */
import { spawn as nodeSpawn, spawnSync } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { isRecord } from './resources.ts'

/** Most bytes read from the child's stdout. */
export const MAX_OUTPUT_BYTES: number = 4 * 1024 * 1024

/** Default time a command may take, in milliseconds (a cold boot with a database can be slow). */
export const DEFAULT_TIMEOUT_MS = 60_000

/** The project CLI's entry file, in the app root. */
export const STRUT_FILE = 'strut.js'

/** Why a command gave no data. */
export type StrutFailureCode =
  | 'strut_missing'
  | 'spawn_failed'
  | 'timeout'
  | 'cancelled'
  | 'output_too_large'
  | 'no_envelope'
  | 'command_failed'

/** What one command run gave. */
export type StrutResult =
  | { readonly ok: true; readonly data: unknown; readonly exitCode: number }
  | {
      readonly ok: false
      readonly code: StrutFailureCode
      readonly message: string
      /** The CLI's own error code, for `command_failed`. */
      readonly cliCode?: string
      readonly hint?: string
    }

/** The parts of `child_process.spawn` the runner uses (tests pass a fake). */
export type Spawn = typeof nodeSpawn

/**
 * Options for {@link runStrut}.
 *
 * @example
 * const options: RunStrutOptions = { root: '/srv/shop', args: ['route:list'], timeoutMs: 30_000 }
 */
export interface RunStrutOptions {
  /** The app root (the folder with `strut.js`). */
  readonly root: string
  /** The command and its fixed arguments; `--json` and `--no-interactive` are added. */
  readonly args: readonly string[]
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
  /** The Node executable. Default `process.execPath`. */
  readonly execPath?: string
  /** Environment for the child. Default: this process's, plus `NO_COLOR=1`. */
  readonly env?: NodeJS.ProcessEnv
  readonly spawn?: Spawn
  /** Called with the number of stderr bytes the child wrote (for a debug log). */
  readonly onStderr?: (bytes: number) => void
  /** Ends the child's whole process tree (tests pass a fake). Default {@link killTree}. */
  readonly killTree?: (pid: number, force: boolean) => void
}

/**
 * Children still running. When this process exits (Ctrl+C twice, a signal, the client closing),
 * their trees are ended synchronously: on POSIX they run in their own process groups and would
 * not get the terminal's signal, and the escalation timers die with this process.
 */
const live = new Set<number>()
let exitHook = false

function remember(pid: number): void {
  live.add(pid)
  if (exitHook) return
  exitHook = true
  process.once('exit', () => {
    for (const child of live) {
      try {
        if (process.platform === 'win32')
          spawnSync(
            join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'taskkill.exe'),
            ['/PID', String(child), '/T', '/F'],
            { stdio: 'ignore', windowsHide: true, timeout: 5_000 },
          )
        else process.kill(-child, 'SIGKILL')
      } catch {
        // Already gone.
      }
    }
  })
}

/** How long a stopped child gets to exit after the polite signal, before it is forced. */
export const KILL_GRACE_MS = 2_000

/**
 * End a child **and everything it started**. `strut.js` runs the framework CLI as a grandchild (and
 * in Docker mode, `docker compose exec`), so signalling the direct child alone would leave the
 * process that boots the app, holds the database pools and owns the stdout pipe running.
 *
 * - POSIX: the child is spawned in its own process group (`detached`), and the group is signalled:
 *   `SIGTERM`, then `SIGKILL` when `force`.
 * - Windows: `taskkill /T /F` (the tree, forced, at the first call: see below), run by absolute
 *   path (never looked up in the app folder) and without a shell.
 *
 * Errors (the process already gone) are ignored. On POSIX a forced second call is safe: a process
 * group id is not reused while any member of the group is alive.
 *
 * @example
 * killTree(child.pid, false)
 */
export function killTree(pid: number, force: boolean): void {
  if (process.platform === 'win32') {
    // The first call already forced the whole tree; a second one could hit a process id Windows
    // has since given to an unrelated process.
    if (force) return
    const taskkill = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'taskkill.exe')
    // Always /F: a console process has no polite stop on Windows, and a polite attempt that ends
    // only the parent would orphan its children, which /T can then no longer find.
    const args = ['/PID', String(pid), '/T', '/F']
    try {
      nodeSpawn(taskkill, args, { stdio: 'ignore', shell: false, windowsHide: true }).on(
        'error',
        () => undefined,
      )
    } catch {
      // Nothing more to do: the call still settles (see runStrut).
    }
    return
  }
  try {
    process.kill(-pid, force ? 'SIGKILL' : 'SIGTERM')
  } catch {
    // Already gone.
  }
}

/**
 * Run `node strut.js <args> --json --no-interactive` in the app root (see the module docs).
 *
 * @example
 * const result = await runStrut({ root: '/srv/shop', args: ['route:list'] })
 * if (result.ok) result.data // { routes: [...], total, requestHooks }
 */
export async function runStrut(options: RunStrutOptions): Promise<StrutResult> {
  const entry = join(options.root, STRUT_FILE)
  try {
    if (!(await stat(entry)).isFile()) return missing()
  } catch {
    return missing()
  }
  if (options.signal?.aborted === true) return failure('cancelled', 'The call was cancelled.')
  const spawn = options.spawn ?? nodeSpawn
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  return new Promise<StrutResult>((resolve) => {
    let settled = false
    const chunks: Buffer[] = []
    let size = 0
    let stderrBytes = 0
    let outcome: StrutResult | undefined
    let child: ReturnType<Spawn>
    try {
      child = spawn(
        options.execPath ?? process.execPath,
        [STRUT_FILE, ...options.args, '--json', '--no-interactive'],
        {
          cwd: options.root,
          env: options.env ?? { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
          stdio: ['ignore', 'pipe', 'pipe'],
          shell: false,
          windowsHide: true,
          // Its own process group on POSIX, so the whole tree can be ended (killTree).
          detached: process.platform !== 'win32',
        },
      )
    } catch {
      resolve(failure('spawn_failed', 'The project CLI could not be started.'))
      return
    }
    if (child.pid !== undefined) remember(child.pid)
    const finish = (result: StrutResult): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      if (stderrBytes > 0) options.onStderr?.(stderrBytes)
      resolve(result)
    }
    // Stop the whole tree and remember why; the answer is given when it has exited. The caller
    // keeps its concurrency slot until then, so stopped work can't pile up behind the bound.
    const kill = options.killTree ?? killTree
    const stop = (result: StrutResult): void => {
      if (outcome !== undefined) return
      outcome = result
      const pid = child.pid
      if (pid === undefined) {
        finish(result)
        return
      }
      kill(pid, false)
      // Windows: the first kill already forced the tree, and a later one at exit could hit a reused
      // process id. POSIX: keep it until it closes (a group id is not reused while it has members).
      if (process.platform === 'win32') live.delete(pid)
      setTimeout(() => {
        if (settled) return
        kill(pid, true)
        // A tree that survives even that (or keeps the pipe open) must not hold the call forever.
        setTimeout(() => finish(result), KILL_GRACE_MS).unref()
      }, KILL_GRACE_MS).unref()
    }
    const onAbort = (): void => stop(failure('cancelled', 'The call was cancelled.'))
    const timer = setTimeout(
      () =>
        stop(
          failure(
            'timeout',
            `node strut ${options.args[0] ?? ''} did not finish within ${Math.round(timeoutMs / 1000)} s.`,
          ),
        ),
      timeoutMs,
    )
    timer.unref()
    options.signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout?.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_OUTPUT_BYTES) {
        stop(failure('output_too_large', 'The command printed more than 4 MiB.'))
        return
      }
      chunks.push(chunk)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderrBytes += chunk.length
    })
    child.on('error', () => {
      finish(outcome ?? failure('spawn_failed', 'The project CLI could not be started.'))
    })
    child.on('close', (code) => {
      if (child.pid !== undefined) live.delete(child.pid)
      if (outcome !== undefined) {
        finish(outcome)
        return
      }
      finish(readEnvelope(Buffer.concat(chunks).toString('utf8'), code ?? 1))
    })
  })
}

/**
 * Find the CLI's JSON envelope in a command's stdout and turn it into a result. The envelope is
 * the last JSON document that starts with `{ "schemaVersion"`: an app whose log channel writes to
 * stdout may print lines before it, and they are ignored.
 *
 * @example
 * readEnvelope('{"schemaVersion":1,"ok":true,"data":{"x":1},"exitCode":0}', 0) // { ok: true, data: { x: 1 }, exitCode: 0 }
 */
export function readEnvelope(stdout: string, exitCode: number): StrutResult {
  // Only the last few candidates: parsing from every match to the end would be quadratic.
  const starts = [...stdout.matchAll(/\{\s*"schemaVersion"\s*:/g)].map((m) => m.index).slice(-3)
  for (let i = starts.length - 1; i >= 0; i--) {
    const start = starts[i] ?? 0
    let parsed: unknown
    try {
      parsed = JSON.parse(stdout.slice(start).trim())
    } catch {
      continue
    }
    if (!isRecord(parsed)) continue
    const error = parsed['error']
    if (isRecord(error)) {
      const cliCode = typeof error['code'] === 'string' ? error['code'] : 'unknown'
      const message =
        typeof error['message'] === 'string' ? error['message'] : 'The command failed.'
      const hint = typeof error['hint'] === 'string' ? error['hint'] : undefined
      return {
        ok: false,
        code: 'command_failed',
        message,
        cliCode,
        ...(hint === undefined ? {} : { hint }),
      }
    }
    const code = typeof parsed['exitCode'] === 'number' ? parsed['exitCode'] : exitCode
    return { ok: true, data: parsed['data'] ?? null, exitCode: code }
  }
  return failure(
    'no_envelope',
    `The command exited with code ${exitCode} without a JSON result. Run it yourself to see why.`,
  )
}

function missing(): StrutResult {
  return failure(
    'strut_missing',
    `No ${STRUT_FILE} in the app root, so the project CLI can't be run.`,
    'Run the server from the app root (the folder with strut.js and bootstrap/app.ts).',
  )
}

function failure(code: StrutFailureCode, message: string, hint?: string): StrutResult {
  return { ok: false, code, message, ...(hint === undefined ? {} : { hint }) }
}
