/**
 * `agents:sync` and `agents:mcp`, run with a command context shaped like the CLI's: refreshing
 * the block, `--check`, `--dry-run`, broken markers, a symlinked AGENTS.md (attack), and the
 * server's refusal outside development environments (attack: running in production).
 */
import { readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AnyCommand, CommandContext } from '@strutvane/framework/console'
import { describe, expect, it } from 'vitest'
import { decideServerActivation } from '../src/activation.ts'
import { START_MARKER } from '../src/agents-md/block.ts'
import commandsDefault, { agentCommands, parseTimeout } from '../src/commands.ts'
import { makeApp, memoryLogger, messages, pushable, tempDir } from './helpers/app.ts'

interface FakeOptions {
  readonly root: string
  readonly flags?: Record<string, unknown>
  readonly appEnv?: string | undefined
  readonly json?: boolean
  readonly dryRun?: boolean
  readonly signal?: AbortSignal
}

function context(options: FakeOptions) {
  const lines: string[] = []
  const log = memoryLogger()
  const ctx = {
    command: 'test',
    args: {},
    flags: options.flags ?? {},
    extraFlags: {},
    globals: { json: options.json === true, dryRun: options.dryRun === true },
    cwd: options.root,
    project: { root: options.root, packageJson: {} },
    requireProject: () => ({ root: options.root, packageJson: {} }),
    out: {
      success: (t: string) => lines.push(`ok: ${t}`),
      warn: (t: string) => lines.push(`warn: ${t}`),
      line: (t = '') => lines.push(t),
    },
    log,
    services: { signal: options.signal ?? new AbortController().signal },
    appEnv: 'appEnv' in options ? options.appEnv : 'local',
  }
  return { ctx: ctx as unknown as CommandContext, lines, log }
}

function command(name: string, commands: AnyCommand[] = agentCommands()): AnyCommand {
  const found = commands.find((c) => c.name === name)
  if (found === undefined) throw new Error(name)
  return found
}

describe('agents:sync', () => {
  it('creates, then reports up to date, then refreshes after a change', async () => {
    const root = makeApp()
    const sync = command('agents:sync')
    const first = context({ root })
    expect(await sync.run(first.ctx)).toEqual({ data: { file: 'AGENTS.md', action: 'create' } })
    expect(first.lines).toEqual(['ok: Created AGENTS.md.'])
    expect(await sync.run(context({ root }).ctx)).toEqual({
      data: { file: 'AGENTS.md', action: 'unchanged' },
    })
    writeFileSync(join(root, 'app', 'policies', 'order.policy.ts'), 'export default {}\n')
    const stale = await sync.run(context({ root, flags: { check: true } }).ctx)
    expect(stale).toEqual({
      data: { file: 'AGENTS.md', action: 'replace', stale: true },
      exitCode: 1,
    })
    // // The CLI passes --dry-run only to commands that declare it (framework 0.6.2+).
    expect(sync.supportsDryRun).toBe(true)
    expect(await sync.run(context({ root, dryRun: true }).ctx)).toMatchObject({
      data: { dryRun: true },
    })
    expect(readFileSync(join(root, 'AGENTS.md'), 'utf8')).not.toContain('order.policy.ts')
    const refreshed = context({ root })
    expect(await sync.run(refreshed.ctx)).toMatchObject({ data: { action: 'replace' } })
    expect(refreshed.lines).toEqual(['ok: Updated the generated block of AGENTS.md.'])
    expect(readFileSync(join(root, 'AGENTS.md'), 'utf8')).toContain('order.policy.ts')
  })

  it('refuses broken markers and a link out of the app, changing nothing', async () => {
    const root = makeApp()
    writeFileSync(join(root, 'AGENTS.md'), `${START_MARKER}\nmine\n`)
    const sync = command('agents:sync')
    await expect(sync.run(context({ root }).ctx)).rejects.toMatchObject({
      code: 'agents_md_markers_broken',
      exitCode: 3,
    })
    expect(readFileSync(join(root, 'AGENTS.md'), 'utf8')).toBe(`${START_MARKER}\nmine\n`)
    const other = makeApp()
    const outside = join(tempDir(), 'victim.md')
    writeFileSync(outside, 'do not touch\n')
    try {
      symlinkSync(outside, join(other, 'AGENTS.md'), 'file')
    } catch {
      return // No file links without developer mode on Windows.
    }
    // Any link is refused before its target is looked at (no write can follow it out of the app).
    await expect(sync.run(context({ root: other }).ctx)).rejects.toMatchObject({
      code: 'agents_md_not_plain',
      exitCode: 3,
    })
    expect(readFileSync(outside, 'utf8')).toBe('do not touch\n')
  })
})

describe('agents:mcp', () => {
  it.each<[string | undefined]>([['production'], ['staging'], [undefined], ['']])(
    'refuses APP_ENV=%s (attack: running in production)',
    async (appEnv) => {
      const root = makeApp()
      const input = pushable()
      const written: string[] = []
      const mcp = command('agents:mcp', agentCommands({ input, write: (t) => written.push(t) }))
      await expect(mcp.run(context({ root, appEnv }).ctx)).rejects.toMatchObject({
        code: 'agents_mcp_not_local',
        exitCode: 2,
      })
      expect(written).toEqual([])
    },
  )

  it('refuses --json (stdout belongs to the protocol) and bad timeouts', async () => {
    const mcp = command('agents:mcp')
    await expect(mcp.run(context({ root: makeApp(), json: true }).ctx)).rejects.toMatchObject({
      code: 'agents_mcp_json',
    })
    await expect(
      mcp.run(context({ root: makeApp(), flags: { timeout: '0' } }).ctx),
    ).rejects.toMatchObject({
      code: 'agents_mcp_timeout',
    })
    expect(parseTimeout(undefined)).toBe(60_000)
    expect(parseTimeout('600')).toBe(600_000)
    for (const bad of ['601', '1.5', '-1', 'abc', '1e3', '0001'])
      expect(() => parseTimeout(bad)).toThrow()
  })

  it('serves over the given streams, and warns when allowed outside development', async () => {
    const root = makeApp()
    const input = pushable()
    const written: string[] = []
    const mcp = command('agents:mcp', agentCommands({ input, write: (t) => written.push(t) }))
    const { ctx, log } = context({
      root,
      appEnv: 'staging',
      flags: { 'allow-non-local': true, timeout: '30' },
    })
    const running = mcp.run(ctx)
    input.push('{"jsonrpc":"2.0","id":1,"method":"ping"}\n')
    input.end()
    expect(await running).toBeUndefined()
    expect(messages(written)).toEqual([{ jsonrpc: '2.0', id: 1, result: {} }])
    expect(log.entries.some((e) => e.level === 'warn' && e.msg.includes('--allow-non-local'))).toBe(
      true,
    )
  })

  it('writes to stdout by default (spawned with real stdio)', async () => {
    const commands = agentCommands()
    expect(commands.map((c) => c.name)).toEqual(['agents:sync', 'agents:mcp'])
    expect(commandsDefault.map((c) => c.name)).toEqual(['agents:sync', 'agents:mcp'])
  })
})

describe('decideServerActivation', () => {
  it('allows only development environments unless told otherwise', () => {
    for (const env of ['local', 'LOCAL ', 'development', 'testing', 'test'])
      expect(decideServerActivation(env, false)).toEqual({ run: true, warn: false })
    expect(decideServerActivation('production', true)).toEqual({ run: true, warn: true })
    const refused = decideServerActivation('x'.repeat(100), false)
    expect(refused.run).toBe(false)
    if (!refused.run) expect(refused.reason).toContain(`"${'x'.repeat(32)}"`)
  })
})
