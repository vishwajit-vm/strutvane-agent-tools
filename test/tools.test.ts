/**
 * The tools against a fixture app, and the whole server end to end over in-memory stdio:
 * every tool answers, and **no planted secret ever appears in any output** (attack-style), even
 * when the app's own CLI, its logs or its docs print them.
 */
import { appendFileSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildDocsIndex } from '../src/docs/index-docs.ts'
import { INSTRUCTIONS, packageVersion, startAgentServer } from '../src/mcp/start.ts'
import type { ToolDefinition } from '../src/mcp/tool.ts'
import { knownSecrets } from '../src/project/env.ts'
import { runStrut } from '../src/project/strut.ts'
import { createRedactor } from '../src/redact.ts'
import type { ToolsContext } from '../src/tools/context.ts'
import { createTools } from '../src/tools/index.ts'
import { tail } from '../src/tools/logs.ts'
import {
  DB_URL,
  makeApp,
  memoryLogger,
  messages,
  pushable,
  put,
  SECRET_VALUES,
  SECRETS,
} from './helpers/app.ts'

async function contextFor(root: string): Promise<ToolsContext> {
  const real = await realpath(root)
  return {
    root: real,
    appEnv: 'local',
    strut: (args, signal) => runStrut({ root: real, args, signal, timeoutMs: 20_000 }),
    docs: () => buildDocsIndex(real),
    redactor: createRedactor({ secrets: await knownSecrets(real) }),
  }
}

async function tool(root: string, name: string): Promise<ToolDefinition> {
  const found = createTools(await contextFor(root)).find((t) => t.name === name)
  if (found === undefined) throw new Error(`no tool ${name}`)
  return found
}

const signal = new AbortController().signal

describe('app_info / list_config', () => {
  it('describes the app by structure', async () => {
    const root = makeApp()
    const info = await (await tool(root, 'app_info')).run({}, { signal })
    expect(info).toMatchObject({
      name: 'shop',
      appEnv: 'local',
      application: true,
      database: 'postgres',
      migrationFiles: 2,
      cli: expect.stringContaining('node strut'),
    })
    expect(info['folders']).toContainEqual({ path: 'app/models', holds: 'models' })
    const bare = makeApp({ strut: false })
    const context = { ...(await contextFor(bare)), appEnv: undefined }
    const appInfo = createTools(context)[0]
    expect(await appInfo?.run({}, { signal })).toMatchObject({
      appEnv: null,
      cli: expect.stringContaining('missing'),
    })
  })

  it('lists config files and env key names, never values', async () => {
    const root = makeApp()
    const config = await tool(root, 'list_config')
    const all = await config.run({}, { signal })
    expect(all['configFiles']).toEqual(['app.ts', 'database.ts', 'index.ts'])
    expect(JSON.stringify(all)).not.toMatch(new RegExp(SECRET_VALUES.map(escapeRegExp).join('|')))
    const db = await config.run({ prefix: 'db_' }, { signal })
    expect((db['envKeys'] as { name: string }[]).map((k) => k.name)).toEqual([
      'DB_CONNECTION',
      'DB_HOST',
      'DB_PASSWORD',
      'DB_URL',
    ])
  })
})

describe('list_routes / migration_status (child process)', () => {
  it('lists and filters routes', async () => {
    const routes = await tool(makeApp(), 'list_routes')
    const all = await routes.run({}, { signal })
    expect(all).toMatchObject({ total: 3, matched: 3, requestHooks: ['auth.serve'] })
    expect(await routes.run({ method: 'POST' }, { signal })).toMatchObject({
      matched: 1,
      routes: [{ name: 'customers.store' }],
    })
    expect(await routes.run({ path: 'debug', name: 'x' }, { signal })).toMatchObject({ matched: 0 })
    expect(await routes.run({ name: 'index' }, { signal })).toMatchObject({ matched: 1 })
  })

  it('normalises migration status', async () => {
    const status = await (await tool(makeApp(), 'migration_status')).run({}, { signal })
    expect(status).toEqual({
      ran: [{ name: '0001_01_01_000000_create_users_table', batch: 1 }],
      pending: ['2026_12_01_000000_create_customers_table'],
      drift: [{ name: '2026_11_01_000000_old', kind: 'modified' }],
      summary: '1 ran, 1 pending, 1 drifted',
    })
  })

  it('reports a failing CLI as a tool error that says what failed', async () => {
    const root = makeApp({ mode: 'error' })
    await expect((await tool(root, 'migration_status')).run({}, { signal })).rejects.toMatchObject({
      code: 'command_failed',
      message: expect.stringMatching(
        /node strut migrate:status failed \(database_unreachable\).*Check DB_HOST/,
      ),
    })
    await expect(
      (await tool(makeApp({ strut: false }), 'list_routes')).run({}, { signal }),
    ).rejects.toMatchObject({
      code: 'strut_missing',
    })
  })

  it('refuses output of the wrong shape', async () => {
    const root = makeApp()
    put(
      root,
      'strut.js',
      "process.stdout.write(JSON.stringify({ schemaVersion: 1, ok: true, exitCode: 0, data: 'nope' }))\n",
    )
    await expect((await tool(root, 'list_routes')).run({}, { signal })).rejects.toMatchObject({
      code: 'unexpected_output',
    })
    await expect((await tool(root, 'migration_status')).run({}, { signal })).rejects.toMatchObject({
      code: 'unexpected_output',
    })
    put(
      root,
      'strut.js',
      "process.stdout.write(JSON.stringify({ schemaVersion: 1, ok: true, exitCode: 0, data: { routes: [], applied: [{ name: 'a' }, {}] } }))\n",
    )
    expect(await (await tool(root, 'list_routes')).run({}, { signal })).toMatchObject({
      total: 0,
      requestHooks: [],
    })
    expect(await (await tool(root, 'migration_status')).run({}, { signal })).toMatchObject({
      ran: [{ name: 'a', batch: null }],
      pending: [],
      drift: [],
    })
  })
})

describe('list_models / describe_model', () => {
  it('lists and describes models with their files', async () => {
    const root = makeApp()
    const list = await (await tool(root, 'list_models')).run({}, { signal })
    expect(list).toMatchObject({ count: 2 })
    expect((list['models'] as unknown[])[0]).toEqual({
      name: 'Customer',
      table: 'customers',
      tenant: false,
      softDeletes: false,
      fields: ['id', 'email', 'password'],
      relations: ['orders (hasMany orders)'],
      files: { model: 'app/models/customer.ts', policy: 'app/policies/customer.policy.ts' },
    })
    const describe = await tool(root, 'describe_model')
    expect(await describe.run({ model: 'orders' }, { signal })).toMatchObject({
      name: 'Order',
      tenant: 'tenant_id',
      files: { model: null, policy: null },
    })
    expect(await describe.run({ model: 'customer' }, { signal })).toMatchObject({
      name: 'Customer',
    })
    await expect(describe.run({ model: 'Invoice' }, { signal })).rejects.toMatchObject({
      code: 'model_not_found',
    })
  })

  it('says how to fix a missing or broken resources file', async () => {
    await expect(
      (await tool(makeApp({ resources: false }), 'list_models')).run({}, { signal }),
    ).rejects.toMatchObject({
      code: 'resources_missing',
      message: expect.stringContaining('node strut migrate'),
    })
    const root = makeApp()
    put(root, '.strutvane/resources.json', '{')
    await expect((await tool(root, 'list_models')).run({}, { signal })).rejects.toMatchObject({
      code: 'resources_invalid',
    })
  })
})

describe('read_logs', () => {
  it('reads the newest log, as objects and text, filtered', async () => {
    const root = makeApp()
    put(root, 'storage/logs/old.log', 'old line\n')
    const logs = await tool(root, 'read_logs')
    const out = await logs.run({ file: 'strutvane.log', lines: 3 }, { signal })
    expect(out['files']).toEqual(['old.log', 'strutvane.log'])
    expect(out['entries']).toHaveLength(3)
    expect((out['entries'] as unknown[]).at(-1)).toBe('last line')
    const errors = await logs.run({ file: 'strutvane.log', contains: 'LOGIN' }, { signal })
    expect(errors['entries']).toEqual([expect.objectContaining({ msg: 'login failed' })])
    await expect(logs.run({ file: 'nope.log' }, { signal })).rejects.toMatchObject({
      code: 'log_not_found',
    })
  })

  it('handles no logs folder and an empty one', async () => {
    const root = makeApp()
    const logs = await tool(root, 'read_logs')
    const empty = makeApp()
    writeFileSync(join(empty, 'storage', 'logs', 'strutvane.log'), '')
    expect((await (await tool(empty, 'read_logs')).run({}, { signal }))['entries']).toEqual([])
    const none = await (await tool(makeApp(), 'read_logs')).run({}, { signal })
    expect(none['entries']).not.toHaveLength(0)
    const bare = makeApp()
    const { rmSync } = await import('node:fs')
    rmSync(join(bare, 'storage'), { recursive: true })
    expect(await (await tool(bare, 'read_logs')).run({}, { signal })).toMatchObject({
      files: [],
      file: null,
    })
    expect(logs).toBeDefined()
  })

  it('refuses a log that is a link out of storage/logs (attack)', async () => {
    const root = makeApp()
    const outside = makeApp()
    try {
      symlinkSync(join(outside, '.env'), join(root, 'storage', 'logs', 'evil.log'), 'file')
    } catch {
      return // Windows without developer mode can't create file links: nothing to test.
    }
    await expect(
      (await tool(root, 'read_logs')).run({ file: 'evil.log' }, { signal }),
    ).rejects.toMatchObject({
      code: 'path_refused',
    })
  })

  it('tails big files from the end, bounded, keeping multi-byte characters whole', async () => {
    const root = makeApp()
    const path = join(root, 'storage', 'logs', 'big.log')
    writeFileSync(path, '')
    for (let i = 0; i < 3_000; i++) appendFileSync(path, `line ${i} é ${'x'.repeat(500)}\n`)
    appendFileSync(path, `${'y'.repeat(5_000)}\n`)
    const lines = await tail(path, 5)
    expect(lines).toHaveLength(5)
    expect(lines.at(-1)).toBe('y'.repeat(5_000))
    expect(lines[0]).toMatch(/^line 2996 é /)
    const many = await tail(path, 200_000)
    expect(many.length).toBeLessThan(3_000)
    expect(many[0]).toMatch(/^line \d+ é x/)
  })
})

describe('search_docs / read_doc', () => {
  it('finds sections in installed packages only, and reads them by id', async () => {
    const root = makeApp()
    const search = await tool(root, 'search_docs')
    const result = await search.run({ query: 'policy deny by default', limit: 3 }, { signal })
    const hits = result['hits'] as { id: string; package: string }[]
    expect(hits[0]?.id).toBe('framework/README.md#policies')
    expect(result['packages']).toEqual([
      { name: '@strutvane/framework', version: '0.4.2' },
      { name: '@strutvane/ui', version: '0.4.1' },
    ])
    const all = await search.run({ query: 'impostor indexed' }, { signal })
    expect(all['hits']).toEqual([])
    expect(all['note']).toMatch(/No section matches/)
    const queues = await search.run({ query: 'dispatch jobs' }, { signal })
    expect((queues['hits'] as { id: string }[])[0]?.id).toBe('framework/docs/queues.md#queues')
    expect(await search.run({ query: 'the and' }, { signal })).toMatchObject({ hits: [] })
    const read = await tool(root, 'read_doc')
    expect(await read.run({ id: 'framework/README.md#migrations' }, { signal })).toMatchObject({
      title: 'Migrations',
      version: '0.4.2',
      page: 1,
      pages: 1,
      text: expect.stringContaining('node strut migrate'),
    })
    await expect(read.run({ id: '../../.env' }, { signal })).rejects.toMatchObject({
      code: 'doc_not_found',
    })
    await expect(
      read.run({ id: 'framework/README.md#migrations', page: 2 }, { signal }),
    ).rejects.toMatchObject({
      code: 'page_out_of_range',
    })
  })

  it('pages long sections and says when there are no docs', async () => {
    const root = makeApp()
    put(root, 'node_modules/@strutvane/ui/docs/long.md', `# Long\n\n${'word '.repeat(6_000)}\n`)
    const read = await tool(root, 'read_doc')
    const second = await read.run({ id: 'ui/docs/long.md#long', page: 2 }, { signal })
    expect(second).toMatchObject({ page: 2, pages: 3 })
    const empty = makeApp()
    const { rmSync } = await import('node:fs')
    rmSync(join(empty, 'node_modules'), { recursive: true })
    expect(
      await (await tool(empty, 'search_docs')).run({ query: 'policy' }, { signal }),
    ).toMatchObject({
      note: expect.stringContaining('npm install'),
    })
  })
})

describe('the server end to end (attack-style: no secret in any output)', () => {
  it('answers every tool over stdio and never prints a planted secret', async () => {
    const root = makeApp()
    // The docs mention a secret value too (a pasted example): it must not come out either.
    put(
      root,
      'node_modules/@strutvane/ui/docs/leak.md',
      `# Leak\n\nExample: DB_PASSWORD=${SECRETS.dbPassword} and ${SECRETS.stripeKey}\n`,
    )
    const input = pushable()
    const written: string[] = []
    const logger = memoryLogger()
    const done = startAgentServer({
      root,
      appEnv: 'local',
      input,
      write: (t) => written.push(t),
      logger,
      timeoutMs: 20_000,
    })
    const send = (id: number, method: string, params: Record<string, unknown> = {}) =>
      input.push(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    send(0, 'initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 't', version: '1' },
    })
    send(1, 'tools/list')
    const calls: [string, Record<string, unknown>][] = [
      ['app_info', {}],
      ['list_routes', {}],
      ['list_models', {}],
      ['describe_model', { model: 'Customer' }],
      ['migration_status', {}],
      ['list_config', {}],
      ['read_logs', { lines: 200 }],
      ['search_docs', { query: 'password leak example', limit: 25 }],
      ['read_doc', { id: 'ui/docs/leak.md#leak' }],
      ['read_doc', { id: 'framework/README.md#database' }],
    ]
    // One call at a time (the server allows 4 in flight), each waited for.
    for (const [i, [name, args]] of calls.entries()) {
      send(10 + i, 'tools/call', { name, arguments: args })
      for (let tries = 0; tries < 400 && messages(written).length < 3 + i; tries++)
        await new Promise((resolve) => setTimeout(resolve, 25))
    }
    input.end()
    await done
    const out = messages(written)
    expect(out).toHaveLength(2 + calls.length)
    expect(out[0]).toMatchObject({
      result: {
        serverInfo: { name: 'strutvane', version: packageVersion() },
        instructions: INSTRUCTIONS,
      },
    })
    expect(((out[1]?.['result'] ?? {}) as { tools?: unknown[] }).tools?.length).toBe(9)
    for (const message of out.slice(2))
      expect(message).toMatchObject({ result: { isError: false } })
    const text = written.join('')
    for (const secret of [...SECRET_VALUES, DB_URL]) expect(text).not.toContain(secret)
    expect(text).not.toContain(JSON.stringify(SECRETS.dbPassword).slice(1, -1))
    expect(text).toContain('[REDACTED]')
    expect(JSON.stringify(logger.entries)).not.toMatch(
      new RegExp(SECRET_VALUES.map(escapeRegExp).join('|')),
    )
    expect(logger.entries.some((e) => e.msg === 'agent-tools mcp: serving')).toBe(true)
  }, 60_000)

  it('redacts an error result that quotes a secret (failing CLI)', async () => {
    const root = makeApp({ mode: 'error' })
    const input = pushable()
    const written: string[] = []
    const done = startAgentServer({ root, appEnv: 'local', input, write: (t) => written.push(t) })
    input.push(
      '{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}\n',
    )
    input.push(
      '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"migration_status"}}\n',
    )
    for (let tries = 0; tries < 400 && messages(written).length < 2; tries++)
      await new Promise((resolve) => setTimeout(resolve, 50))
    input.end()
    await done
    const result = messages(written)[1]?.['result'] as {
      isError: boolean
      content: { text: string }[]
    }
    expect(result.isError).toBe(true)
    expect(result.content[0]?.text).toContain('database_unreachable')
    for (const secret of [...SECRET_VALUES, DB_URL]) expect(written.join('')).not.toContain(secret)
  }, 30_000)
})

describe('docs index containment', () => {
  it('skips files that link out of their package and oversize files', async () => {
    const root = makeApp()
    const outside = makeApp()
    put(outside, 'secret.md', '# Secret\n\nprivate notes\n')
    mkdirSync(join(root, 'node_modules', '@strutvane', 'framework', 'docs', 'deep'), {
      recursive: true,
    })
    let linked = false
    try {
      symlinkSync(
        join(outside, 'secret.md'),
        join(root, 'node_modules', '@strutvane', 'framework', 'docs', 'leak.md'),
        'file',
      )
      linked = true
    } catch {
      // No file links without developer mode on Windows.
    }
    try {
      symlinkSync(
        outside,
        join(root, 'node_modules', '@strutvane', 'framework', 'docs', 'deep', 'dir'),
        'junction',
      )
    } catch {
      // Ignore: covered when links are allowed.
    }
    put(root, 'node_modules/@strutvane/framework/docs/huge.md', `# Huge\n${'z'.repeat(600 * 1024)}`)
    put(root, 'node_modules/@strutvane/framework/docs/.hidden/x.md', '# Hidden\n')
    const index = await buildDocsIndex(root)
    expect(index.sections.some((s) => s.text.includes('private notes'))).toBe(false)
    expect(index.sections.some((s) => s.title === 'Huge' || s.title === 'Hidden')).toBe(false)
    expect(index.skipped).toBeGreaterThanOrEqual(linked ? 2 : 1)
  })
})

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
