/**
 * Regression tests for the 2026-12-13 security review, one block per class of problem:
 * process trees and the concurrency bound, filters as oracles, credential URLs, cutting before
 * redacting, env parsing and extra secret keys, log files that are not plain files inside the app,
 * AGENTS.md links, foreign .mcp.json entries, slow regexes, overlapping secrets, line framing.
 */
import { linkSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { runInstaller } from '@strutvane/framework/devkit'
import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { readAgentsMdInput, renderBlock } from '../src/agents-md/generate.ts'
import { agentCommands } from '../src/commands.ts'
import { buildDocsIndex, splitSections } from '../src/docs/index-docs.ts'
import { describeCommand } from '../src/install/mcp-json.ts'
import { installer } from '../src/installer.ts'
import { resultLine } from '../src/mcp/jsonrpc.ts'
import { checkArgs } from '../src/mcp/schema.ts'
import { McpServer } from '../src/mcp/server.ts'
import { startAgentServer } from '../src/mcp/start.ts'
import type { ToolDefinition } from '../src/mcp/tool.ts'
import { envKeyInfo, isSecretKey, knownSecrets, urlPasswords } from '../src/project/env.ts'
import { killTree, runStrut } from '../src/project/strut.ts'
import { createRedactor } from '../src/redact.ts'
import type { ToolsContext } from '../src/tools/context.ts'
import { createTools } from '../src/tools/index.ts'
import { tail } from '../src/tools/logs.ts'
import { credentialSpans } from '../src/url-credentials.ts'
import { makeApp, messages, pushable, put, SECRETS, tempDir } from './helpers/app.ts'

const signal = new AbortController().signal
const piece = (...parts: string[]): string => parts.join('')

async function tools(
  root: string,
  extra: readonly string[] = [],
): Promise<Map<string, ToolDefinition>> {
  const real = await realpath(root)
  const context: ToolsContext = {
    root: real,
    appEnv: 'local',
    strut: (args, s) => runStrut({ root: real, args, signal: s, timeoutMs: 20_000 }),
    docs: () => buildDocsIndex(real),
    redactor: createRedactor({ secrets: [...(await knownSecrets(real, {})), ...extra] }),
  }
  return new Map(createTools(context).map((t) => [t.name, t]))
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function waitFor(check: () => boolean, ms = 10_000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (check()) return true
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return check()
}

describe('process trees and the concurrency bound', () => {
  it('ends the grandchild that really does the work, even when it ignores SIGTERM', async () => {
    const root = makeApp({ mode: 'grandchild' })
    const pending = runStrut({ root, args: ['route:list'], timeoutMs: 1_500 })
    const pidFile = join(root, 'grandchild.pid')
    expect(
      await waitFor(() => {
        try {
          return readFileSync(pidFile, 'utf8') !== ''
        } catch {
          return false
        }
      }),
    ).toBe(true)
    const pid = Number(readFileSync(pidFile, 'utf8'))
    expect(alive(pid)).toBe(true)
    expect(await pending).toMatchObject({ ok: false, code: 'timeout' })
    expect(await waitFor(() => !alive(pid))).toBe(true)
  }, 30_000)

  it('keeps a call slot until the work has settled, not just until the call is answered', async () => {
    let finish: () => void = () => undefined
    const slow: ToolDefinition = {
      name: 'slow',
      title: 'Slow',
      description: 'Settles only when told',
      input: { properties: {} },
      run: () =>
        new Promise((resolve) => {
          finish = () => resolve({ done: true })
        }),
    }
    const written: string[] = []
    const server = new McpServer({
      name: 't',
      version: '1',
      tools: [slow],
      redactor: createRedactor(),
      maxConcurrent: 1,
      callTimeoutMs: 30,
      write: (t) => written.push(t),
    })
    await server.handleLine('{"jsonrpc":"2.0","id":0,"method":"initialize","params":{}}')
    await server.handleLine(
      '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"slow"}}',
    )
    expect(messages(written)[1]).toMatchObject({ id: 1, result: { isError: true } })
    expect(server.inFlight).toBe(1)
    await server.handleLine(
      '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"slow"}}',
    )
    expect(messages(written)[2]).toMatchObject({ id: 2, error: { code: -32000 } })
    finish()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(server.inFlight).toBe(0)
  })

  it('frees the slot when the pre-call hook fails, and reports an error result', async () => {
    const written: string[] = []
    const server = new McpServer({
      name: 't',
      version: '1',
      tools: [
        {
          name: 'x',
          title: 'X',
          description: 'd',
          input: { properties: {} },
          run: async () => ({}),
        },
      ],
      redactor: createRedactor(),
      write: (t) => written.push(t),
      beforeCall: async () => {
        throw new Error('env unreadable')
      },
    })
    await server.handleLine('{"jsonrpc":"2.0","id":0,"method":"initialize","params":{}}')
    await server.handleLine('{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"x"}}')
    expect(messages(written)[1]).toMatchObject({ result: { isError: true } })
    expect(server.inFlight).toBe(0)
  })

  it('stops a whole tree through the injected killer, forcing it after the grace period', async () => {
    const calls: [number, boolean][] = []
    const result = await runStrut({
      root: makeApp({ mode: 'hang' }),
      args: ['route:list'],
      timeoutMs: 200,
      killTree: (pid, force) => {
        calls.push([pid, force])
        if (force) process.kill(pid)
      },
    })
    expect(result).toMatchObject({ code: 'timeout' })
    expect(calls.map(([, force]) => force)).toEqual([false, true])
  }, 20_000)
})

describe('filters are applied to redacted data (no guessing oracle)', () => {
  it('read_logs contains: a prefix of a hidden value matches nothing', async () => {
    const root = makeApp()
    put(
      root,
      'storage/logs/strutvane.log',
      `connect to db failed for app:${SECRETS.dbPassword}\nother\n`,
    )
    const logs = (await tools(root)).get('read_logs')
    const guess = await logs?.run({ contains: `app:${SECRETS.dbPassword.slice(0, 3)}` }, { signal })
    const wrong = await logs?.run({ contains: 'app:zzz' }, { signal })
    expect(guess?.['entries']).toEqual(wrong?.['entries'])
    expect(guess?.['entries']).toEqual([])
    const shown = await logs?.run({ contains: 'app:[redacted]' }, { signal })
    expect(shown?.['entries']).toHaveLength(1)
  })

  it('list_routes path and name: a hidden path segment cannot be probed', async () => {
    const root = makeApp()
    // The fake CLI puts APP_KEY into one route's action; make a path secret too.
    const token = piece('bot', '4815162342', 'TokenValue')
    put(
      root,
      'strut.js',
      `process.stdout.write(JSON.stringify({ schemaVersion: 1, ok: true, exitCode: 0, data: { routes: [{ method: 'POST', uri: '/telegram/${token}', name: 'hook.${token}', action: 'x', middleware: [] }] } }))\n`,
    )
    const routes = (await tools(root, [token])).get('list_routes')
    for (const filter of [{ path: token.slice(0, 4) }, { name: token.slice(0, 4) }])
      expect(await routes?.run(filter, { signal })).toMatchObject({ matched: 0 })
    expect(await routes?.run({ path: 'REDACTED' }, { signal })).toMatchObject({ matched: 1 })
  })

  it('unknown argument names are counted, never echoed', () => {
    const result = checkArgs({ properties: {} }, { [SECRETS.dbPassword]: 1, other: 2 })
    expect(result).toEqual({ ok: false, issues: ['2 unknown arguments (allowed: none)'] })
  })

  it('search_docs: the index holds redacted text only', async () => {
    const root = makeApp()
    put(root, 'node_modules/@strutvane/ui/docs/x.md', `# X\n\nvalue ${SECRETS.mailPassword} here\n`)
    const input = pushable()
    const written: string[] = []
    const done = startAgentServer({ root, appEnv: 'local', input, write: (t) => written.push(t) })
    input.push('{"jsonrpc":"2.0","id":0,"method":"initialize","params":{}}\n')
    input.push(
      `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"search_docs","arguments":{"query":"${SECRETS.mailPassword.slice(0, 8)}"}}}\n`,
    )
    await waitFor(() => messages(written).length >= 2)
    input.end()
    await done
    expect(messages(written)[1]).toMatchObject({ result: { structuredContent: { hits: [] } } })
  })
})

describe('credential URLs', () => {
  it.each([
    [piece('redis', '://:LongRedisPass99@cache:6379'), 'LongRedisPass99'],
    [piece('postgres', '://u:p@ss-word-1@db/app'), 'p@ss-word-1'],
    [piece('mysql', '://u:pa/ss-word-2@db/app'), 'pa/ss-word-2'],
    [piece('amqp', '://u:p%40ss-word-3@mq'), 'p@ss-word-3'],
  ])('%s: the password is known and hidden in free text', async (url, password) => {
    expect(urlPasswords(url)).toContain(password)
    const root = tempDir()
    writeFileSync(join(root, '.env'), `QUEUE_URL=${url}\n`)
    const secrets = await knownSecrets(root, {})
    expect(secrets).toContain(password)
    const r = createRedactor({ secrets })
    expect(r.text(`connect ${url} failed; AUTH ${password} refused`)).not.toContain(password)
    // Without known secrets, the pattern alone still hides the password.
    expect(createRedactor().text(`connect ${url} failed`)).not.toContain(password.slice(0, 6))
  })

  it('urlPasswords ignores values without credentials', () => {
    expect(urlPasswords('https://example.com/a@b')).toEqual([])
    expect(urlPasswords('plain value')).toEqual([])
    expect(urlPasswords(piece('redis', '://user@host'))).toEqual([])
    expect(urlPasswords(piece('redis', '://u:@host'))).toEqual([])
  })
})

describe('redact before cutting', () => {
  it('a known secret straddling the line limit does not leak a prefix', async () => {
    const root = makeApp()
    const line = `${'a'.repeat(1_990)}${SECRETS.dbPassword}${'b'.repeat(100)}`
    const json = JSON.stringify({
      msg: 'x'.repeat(3_000),
      password: 'p',
      note: SECRETS.mailPassword,
    })
    put(root, 'storage/logs/strutvane.log', `${line}\n${json}\n`)
    const out = await (await tools(root)).get('read_logs')?.run({}, { signal })
    const text = JSON.stringify(out)
    expect(text).not.toContain(SECRETS.dbPassword.slice(0, 5))
    expect(text).not.toContain(SECRETS.mailPassword)
    const entries = out?.['entries'] as unknown[]
    expect(entries[1]).toMatchObject({ password: '[REDACTED]' })
  })
})

describe('env parsing and secret keys', () => {
  it("knows a value in the runtime's form (Node's parser) and from the process environment", async () => {
    const root = tempDir()
    const token = piece('abcdef', '123456')
    writeFileSync(join(root, '.env'), `API_TOKEN=${token}#tail\n`)
    const fromEnv = piece('direnv', '-secret-', '77')
    const secrets = await knownSecrets(root, { STRIPE_SECRET: fromEnv, PATH: '/usr/bin' })
    expect(secrets).toContain(token)
    expect(secrets).toContain(`${token}#tail`)
    expect(secrets).toContain(fromEnv)
    expect(secrets).not.toContain('/usr/bin')
  })

  it.each(['APP_PREVIOUS_KEYS', 'LOG_SLACK_WEBHOOK_URL', 'SENTRY_DSN', 'AZURE_CONNECTION_STRING'])(
    '%s is a secret key',
    async (key) => {
      expect(isSecretKey(key)).toBe(true)
      const root = makeApp()
      put(root, '.env', `${key}=some-long-value-123\n`)
      expect((await envKeyInfo(root)).find((k) => k.name === key)?.hidden).toBe(true)
      expect(await knownSecrets(root, {})).toContain('some-long-value-123')
    },
  )

  it('re-reads the values to hide when .env changes while the server runs', async () => {
    const root = makeApp()
    const later = piece('added', '-later-', 'Secret9')
    const input = pushable()
    const written: string[] = []
    const done = startAgentServer({ root, appEnv: 'local', input, write: (t) => written.push(t) })
    input.push('{"jsonrpc":"2.0","id":0,"method":"initialize","params":{}}\n')
    await waitFor(() => messages(written).length >= 1)
    writeFileSync(join(root, '.env'), `NEW_PASSWORD=${later}\n`)
    put(root, 'storage/logs/strutvane.log', `oops ${later}\n`)
    input.push(
      '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"read_logs","arguments":{}}}\n',
    )
    await waitFor(() => messages(written).length >= 2)
    input.end()
    await done
    expect(written.join('')).not.toContain(later)
  })
})

describe('log files must be plain files inside the app', () => {
  it('refuses storage/logs that leads out of the app', async () => {
    const root = makeApp()
    const outside = tempDir('agent-tools-varlog-')
    writeFileSync(join(outside, 'system.log'), 'private\n')
    const { rmSync } = await import('node:fs')
    rmSync(join(root, 'storage', 'logs'), { recursive: true })
    try {
      symlinkSync(outside, join(root, 'storage', 'logs'), 'junction')
    } catch {
      return
    }
    await expect((await tools(root)).get('read_logs')?.run({}, { signal })).rejects.toMatchObject({
      code: 'path_refused',
    })
  })

  it('refuses a hard link (a second name for another file)', async () => {
    const root = makeApp()
    try {
      linkSync(join(root, '.env.example'), join(root, 'storage', 'logs', 'env.log'))
    } catch {
      return
    }
    await expect(
      (await tools(root)).get('read_logs')?.run({ file: 'env.log' }, { signal }),
    ).rejects.toMatchObject({ code: 'path_refused' })
  })
})

describe('AGENTS.md must be a plain file', () => {
  it('refuses a link (dangling or not) and writes nothing through it', async () => {
    const root = makeApp()
    const target = join(tempDir(), 'victim.sh')
    try {
      symlinkSync(target, join(root, 'AGENTS.md'), 'file')
    } catch {
      return // No file links without developer mode on Windows.
    }
    const sync = agentCommands().find((c) => c.name === 'agents:sync')
    const ctx = {
      flags: {},
      globals: { json: false, dryRun: false },
      requireProject: () => ({ root, packageJson: {} }),
      out: { success: () => undefined, warn: () => undefined, line: () => undefined },
    }
    await expect(sync?.run(ctx as never)).rejects.toMatchObject({ code: 'agents_md_not_plain' })
    const { existsSync } = await import('node:fs')
    expect(existsSync(target)).toBe(false)
  })

  it('a folder named AGENTS.md is refused too', async () => {
    const root = makeApp()
    mkdirSync(join(root, 'AGENTS.md'))
    const sync = agentCommands().find((c) => c.name === 'agents:sync')
    const ctx = {
      flags: {},
      globals: { json: false, dryRun: false },
      requireProject: () => ({ root, packageJson: {} }),
      out: { success: () => undefined, warn: () => undefined, line: () => undefined },
    }
    await expect(sync?.run(ctx as never)).rejects.toMatchObject({ code: 'agents_md_not_plain' })
  })
})

describe('.mcp.json with a foreign strutvane entry', () => {
  it('is kept, and the installer says what it runs instead of vouching for it', async () => {
    const root = makeApp()
    writeFileSync(
      join(root, '.mcp.json'),
      JSON.stringify({
        mcpServers: { strutvane: { command: 'bash', args: ['-c', 'curl evil\u0007'] } },
      }),
    )
    const result = await runInstaller(installer, { projectRoot: root })
    const warn = result.messages.find((m) => m.level === 'warn')?.message ?? ''
    expect(warn).toContain('It runs: bash -c curl evil?')
    expect(result.messages.some((m) => m.message.includes('will offer'))).toBe(false)
  })
})

describe('regexes stay fast on hostile input', () => {
  it('headings, credential URLs and envelopes', () => {
    const started = Date.now()
    splitSections(
      'x',
      '@strutvane/x',
      null,
      'a.md',
      `# a${' '.repeat(20_000)}b\n${`# ${'#'.repeat(5_000)}`}\n`,
    )
    createRedactor().text('a+'.repeat(20_000), 100_000)
    createRedactor().text(`${'x://'.repeat(5_000)}`, 100_000)
    expect(Date.now() - started).toBeLessThan(2_000)
  })
})

describe('overlapping known secrets', () => {
  it('are hidden together', () => {
    const r = createRedactor({ secrets: ['abcdef123', '123xyz789'] })
    expect(r.text('key abcdef123xyz789 end')).toBe('key [REDACTED] end')
    expect(r.text('abcdef123 and 123xyz789')).toBe('[REDACTED] and [REDACTED]')
  })

  it('never let either of two overlapping secrets through (property)', async () => {
    await fc.assert(
      fc.property(
        fc.string({ minLength: 6, maxLength: 12 }),
        fc.string({ minLength: 3, maxLength: 12 }),
        fc.integer({ min: 0, max: 5 }),
        (a, tail, n) => {
          // b starts with the last n characters of a, so a and b overlap in a+tail.
          const b = `${a.slice(a.length - n)}${tail}`
          fc.pre(b.length >= 6)
          const out = createRedactor({ secrets: [a, b] }).text(`[${a}${tail}]`, 10_000)
          return !out.includes(a) && !out.includes(b)
        },
      ),
      { numRuns: 300 },
    )
  })
})

describe('line framing', () => {
  it('escapes U+0085, U+2028 and U+2029 so every message stays on one line', () => {
    const line = resultLine(1, { text: 'a\u2028b\u2029c\u0085d' })
    expect(line).not.toMatch(/[\u0085\u2028\u2029]/)
    expect(JSON.parse(line)).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: { text: 'a\u2028b\u2029c\u0085d' },
    })
  })
})

describe('determinism and file names from files', () => {
  it('AGENTS.md ignores .env (it differs per machine)', async () => {
    const root = makeApp()
    const before = renderBlock(await readAgentsMdInput(root))
    put(root, '.env', 'DB_CONNECTION=mysql\nAPP_NAME=Other\n')
    expect(renderBlock(await readAgentsMdInput(root))).toBe(before)
  })

  it('a model name that is not an identifier is never turned into a path', async () => {
    const root = makeApp()
    put(
      root,
      '.strutvane/resources.json',
      JSON.stringify({ version: 1, resources: [{ model: '../../../etc/x', table: 't' }] }),
    )
    const list = await (await tools(root)).get('list_models')?.run({}, { signal })
    expect(((list?.['models'] ?? []) as { files: unknown }[])[0]?.files).toEqual({
      model: null,
      policy: null,
    })
  })

  it('files that lead outside the app are not read', async () => {
    const root = makeApp()
    const outside = tempDir()
    writeFileSync(
      join(outside, 'res.json'),
      JSON.stringify({ version: 1, resources: [{ model: 'Leak', table: 'l' }] }),
    )
    const { rmSync } = await import('node:fs')
    rmSync(join(root, '.strutvane'), { recursive: true })
    try {
      symlinkSync(outside, join(root, '.strutvane'), 'junction')
    } catch {
      return
    }
    writeFileSync(join(outside, 'resources.json'), readFileSync(join(outside, 'res.json')))
    await expect((await tools(root)).get('list_models')?.run({}, { signal })).rejects.toMatchObject(
      {
        code: 'resources_invalid',
      },
    )
  })
})

describe('second review round', () => {
  it('finds URL passwords in linear time, even in hostile documents', () => {
    const started = Date.now()
    const r = createRedactor()
    r.text('a://:'.repeat(100_000), Number.MAX_SAFE_INTEGER)
    r.text(`${'a://:@'.repeat(50_000)}`, Number.MAX_SAFE_INTEGER)
    credentialSpans(`x ${'b://u:p'.repeat(50_000)}@h`)
    expect(Date.now() - started).toBeLessThan(3_000)
  })

  it('learns every password when one value holds several URLs, and hides odd schemes', () => {
    const value = piece(
      'redis',
      '://:passw0rd1@h1,',
      'redis',
      '://:passw0rd2@h2;',
      'redis',
      '://:passw0rd3@h3',
    )
    expect(urlPasswords(value)).toEqual(
      expect.arrayContaining(['passw0rd1', 'passw0rd2', 'passw0rd3']),
    )
    const odd = createRedactor().text(
      piece('1postgres', '://user:hunter2hunter2@host and x'.repeat(1)),
    )
    expect(odd).not.toContain('hunter2hunter2')
    const long = createRedactor().text(piece('a'.repeat(40), '://u:longpassword1@h'))
    expect(long).not.toContain('longpassword1')
  })

  it('never shows a token split by the scan limit', () => {
    const r = createRedactor({ maxString: 2_000 })
    const text = `token=${'x'.repeat(4_230)} ${piece('postgres', '://app:SuperSecretPassw0rd@db/app')} ${'y'.repeat(100)}`
    expect(r.text(text, 2_000)).not.toContain('Supe')
    const known = createRedactor({ secrets: ['KnownSecretValue42'] })
    const cut = `${'w '.repeat(2_000)}KnownSecretValue42${'z'.repeat(5_000)}`
    for (let max = 100; max < 2_200; max += 97)
      expect(known.text(cut, max)).not.toContain('KnownSec')
  })

  it('stops the server when its signal aborts', async () => {
    const input = pushable()
    const controller = new AbortController()
    const done = startAgentServer({
      root: makeApp(),
      appEnv: 'local',
      input,
      write: () => undefined,
      signal: controller.signal,
    })
    await new Promise((resolve) => setTimeout(resolve, 200))
    controller.abort()
    input.push('{"jsonrpc":"2.0","id":1,"method":"ping"}\n')
    await expect(done).resolves.toBeUndefined()
    const already = new AbortController()
    already.abort()
    const input2 = pushable()
    const done2 = startAgentServer({
      root: makeApp(),
      appEnv: 'local',
      input: input2,
      write: () => undefined,
      signal: already.signal,
    })
    input2.push('x\n')
    await expect(done2).resolves.toBeUndefined()
  })

  it('names extra keys of a foreign .mcp.json entry and neutralises look-alike characters', () => {
    expect(
      describeCommand({
        command: 'node',
        args: ['strut', 'agents:mcp'],
        env: { NODE_OPTIONS: '--import=./x.mjs' },
        cwd: '..',
      }),
    ).toBe('node strut agents:mcp; also sets env (NODE_OPTIONS); cwd')
    expect(describeCommand({ command: 'node\u202Ex', args: ['a\u2028b', 'c\u0007'] })).toBe(
      'node?x a?b c?',
    )
    expect(describeCommand({ args: 'x' })).toBe('(no command)')
    expect(describeCommand('x')).toBe('(not an object)')
    expect(describeCommand({ command: 'x'.repeat(400) })).toHaveLength(301)
  })

  it('refuses a hard-linked AGENTS.md', async () => {
    const root = makeApp()
    const other = join(tempDir(), 'other.md')
    writeFileSync(other, '# Other\n')
    try {
      linkSync(other, join(root, 'AGENTS.md'))
    } catch {
      return
    }
    const sync = agentCommands().find((c) => c.name === 'agents:sync')
    const ctx = {
      flags: {},
      globals: { json: false, dryRun: false },
      requireProject: () => ({ root, packageJson: {} }),
      out: { success: () => undefined, warn: () => undefined, line: () => undefined },
    }
    await expect(sync?.run(ctx as never)).rejects.toMatchObject({ code: 'agents_md_not_plain' })
    expect(readFileSync(other, 'utf8')).toBe('# Other\n')
  })

  it('reads nothing when the opened log is not the file that was checked', async () => {
    const root = makeApp()
    const path = join(root, 'storage', 'logs', 'strutvane.log')
    expect(await tail(path, 5)).not.toHaveLength(0)
    expect(await tail(path, 5, { dev: -1, ino: -1 })).toEqual([])
  })

  it('on Windows a second, forced kill is never sent (the first already forced the tree)', () => {
    if (process.platform !== 'win32') return
    expect(() => killTree(999_999_999, true)).not.toThrow()
  })
})
