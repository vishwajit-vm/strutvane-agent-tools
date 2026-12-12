/**
 * The MCP server: lifecycle, version negotiation, tools/list and tools/call, errors, bounds
 * (concurrency, timeout, cancel, shutdown), redaction at the boundary, and fuzzing: whatever
 * arrives on stdin, every line written is one JSON-RPC 2.0 message.
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { RPC_ERROR } from '../src/mcp/jsonrpc.ts'
import {
  LATEST_PROTOCOL_VERSION,
  McpServer,
  type McpServerOptions,
  SUPPORTED_PROTOCOL_VERSIONS,
} from '../src/mcp/server.ts'
import { type ToolDefinition, ToolError } from '../src/mcp/tool.ts'
import { createRedactor } from '../src/redact.ts'
import { memoryLogger, messages, pushable } from './helpers/app.ts'

const textOf = (m: Record<string, unknown> | undefined): string | undefined =>
  ((m?.['result'] ?? {}) as { content?: { text: string }[] }).content?.[0]?.text

const SECRET = ['very', 'secret', 'value', '42'].join('-')

function tools(): ToolDefinition[] {
  return [
    {
      name: 'echo',
      title: 'Echo',
      description: 'Echoes',
      input: {
        properties: {
          text: { type: 'string', description: 't', maxLength: 50 },
          n: { type: 'integer', description: 'n', minimum: 1, maximum: 5 },
          flag: { type: 'boolean', description: 'f' },
          pick: { type: 'string', description: 'p', maxLength: 5, enum: ['a', 'b'] },
          id: { type: 'string', description: 'i', maxLength: 10, minLength: 2, pattern: '[a-z]+' },
        },
        required: ['text'],
      },
      run: async (args) => ({ args, leak: `pw ${SECRET}`, password: 'x' }),
    },
    {
      name: 'fails',
      title: 'Fails',
      description: 'Throws',
      input: { properties: { how: { type: 'string', description: 'h', maxLength: 10 } } },
      run: async (args) => {
        if (args['how'] === 'tool') throw new ToolError('nope', `bad value ${SECRET}`)
        throw new TypeError(`boom ${SECRET}`)
      },
    },
    {
      name: 'slow',
      title: 'Slow',
      description: 'Waits for its signal',
      input: { properties: {} },
      run: (_args, { signal }) =>
        new Promise((resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')))
          setTimeout(() => resolve({ done: true }), 60_000).unref()
        }),
    },
    {
      name: 'stubborn',
      title: 'Stubborn',
      description: 'Ignores its signal',
      input: { properties: {} },
      run: () => new Promise(() => undefined),
    },
  ]
}

function server(options: Partial<McpServerOptions> = {}, bare = false) {
  const written: string[] = []
  const logger = memoryLogger()
  const s = new McpServer({
    name: 'test',
    version: '1.2.3',
    ...(bare ? {} : { title: 'Test server', instructions: 'Use the tools.', logger }),
    tools: tools(),
    redactor: createRedactor({ secrets: [SECRET] }),
    write: (text) => written.push(text),
    ...options,
  })
  const call = (id: number | string, name: string, args?: unknown) =>
    s.handleLine(
      JSON.stringify({
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: args === undefined ? { name } : { name, arguments: args },
      }),
    )
  const init = (version = '2025-11-25') =>
    s.handleLine(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 0,
        method: 'initialize',
        params: {
          protocolVersion: version,
          capabilities: {},
          clientInfo: { name: 'c', version: '1' },
        },
      }),
    )
  return { s, written, logger, call, init, out: () => messages(written) }
}

describe('lifecycle', () => {
  it('negotiates the protocol version and describes itself', async () => {
    const { s, init, out } = server()
    await init('2025-06-18')
    expect(s.protocolVersion).toBe('2025-06-18')
    expect(out()[0]).toEqual({
      jsonrpc: '2.0',
      id: 0,
      result: {
        protocolVersion: '2025-06-18',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'test', version: '1.2.3', title: 'Test server' },
        instructions: 'Use the tools.',
      },
    })
    await init('1999-01-01')
    expect(s.protocolVersion).toBe(LATEST_PROTOCOL_VERSION)
    await s.handleLine('{"jsonrpc":"2.0","id":9,"method":"initialize"}')
    expect(s.protocolVersion).toBe(LATEST_PROTOCOL_VERSION)
    expect(SUPPORTED_PROTOCOL_VERSIONS).toContain('2024-11-05')
  })

  it('answers ping any time, refuses other requests before initialize', async () => {
    const { s, out } = server({}, true)
    await s.handleLine('{"jsonrpc":"2.0","id":1,"method":"ping"}')
    await s.handleLine('{"jsonrpc":"2.0","id":2,"method":"tools/list"}')
    expect(out()).toEqual([
      { jsonrpc: '2.0', id: 1, result: {} },
      {
        jsonrpc: '2.0',
        id: 2,
        error: { code: RPC_ERROR.NOT_INITIALIZED, message: expect.any(String) },
      },
    ])
    await s.handleLine(
      '{"jsonrpc":"2.0","id":3,"method":"initialize","params":{"protocolVersion":"2024-11-05"}}',
    )
    expect(out()[2]).toMatchObject({ result: { serverInfo: { name: 'test', version: '1.2.3' } } })
    expect(JSON.stringify(out()[2])).not.toContain('instructions')
  })

  it('lists read-only tools with their schemas', async () => {
    const { s, init, out } = server()
    await init()
    await s.handleLine('{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{"cursor":"x"}}')
    const list = out()[1]?.['result'] as { tools: Record<string, unknown>[] }
    expect(list.tools.map((t) => t['name'])).toEqual(['echo', 'fails', 'slow', 'stubborn'])
    expect(list.tools[0]).toMatchObject({
      inputSchema: { type: 'object', required: ['text'], additionalProperties: false },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    })
  })

  it('ignores notifications and responses, answers unknown methods', async () => {
    const { s, init, out } = server()
    await init()
    await s.handleLine('{"jsonrpc":"2.0","method":"notifications/initialized"}')
    await s.handleLine(
      '{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":404}}',
    )
    await s.handleLine('{"jsonrpc":"2.0","method":"notifications/cancelled","params":{}}')
    await s.handleLine('{"jsonrpc":"2.0","id":7,"result":{}}')
    await s.handleLine('{"jsonrpc":"2.0","id":8,"method":"resources/list"}')
    await s.handleLine('garbage')
    expect(out().slice(1)).toEqual([
      {
        jsonrpc: '2.0',
        id: 8,
        error: { code: RPC_ERROR.METHOD_NOT_FOUND, message: 'Method not found.' },
      },
      {
        jsonrpc: '2.0',
        id: null,
        error: { code: RPC_ERROR.PARSE_ERROR, message: expect.any(String) },
      },
    ])
  })

  it('refuses duplicate tool names', () => {
    const [echo] = tools()
    expect(() => server({ tools: echo === undefined ? [] : [echo, echo] })).toThrow(/Duplicate/)
  })
})

describe('tools/call', () => {
  it('returns text and structured content, redacted', async () => {
    const { init, call, out } = server()
    await init()
    await call(1, 'echo', { text: 'hi', n: 2, flag: true, pick: 'a', id: 'abc' })
    const result = out()[1]?.['result'] as Record<string, unknown>
    expect(result['isError']).toBe(false)
    expect(result['structuredContent']).toEqual({
      args: { text: 'hi', n: 2, flag: true, pick: 'a', id: 'abc' },
      leak: 'pw [REDACTED]',
      password: '[REDACTED]',
    })
    const text = (result['content'] as { text: string }[])[0]?.text ?? ''
    expect(JSON.parse(text)).toEqual(result['structuredContent'])
    expect(JSON.stringify(out())).not.toContain(SECRET)
  })

  it('leaves structuredContent out for older revisions', async () => {
    const { init, call, out } = server()
    await init('2025-03-26')
    await call(1, 'echo', { text: 'x' })
    expect(out()[1]?.['result']).not.toHaveProperty('structuredContent')
  })

  it('reports bad arguments as a tool error and bad calls as protocol errors', async () => {
    const { s, init, call, out } = server()
    await init()
    await call(1, 'echo', {
      n: 9,
      extra: 1,
      pick: 'z',
      flag: 'yes',
      id: 'A1',
      ['\u0000'.repeat(80)]: 1,
    })
    const bad = out()[1]?.['result'] as { isError: boolean; content: { text: string }[] }
    expect(bad.isError).toBe(true)
    expect(bad.content[0]?.text).toMatch(/text: required/)
    expect(bad.content[0]?.text).toMatch(/n: must be at most 5/)
    expect(bad.content[0]?.text).toMatch(/2 unknown arguments \(allowed: text, n, flag, pick, id\)/)
    expect(bad.content[0]?.text).not.toContain('extra')
    expect(bad.content[0]?.text).toMatch(/pick: must be one of a, b/)
    expect(bad.content[0]?.text).toMatch(/flag: must be true or false/)
    expect(bad.content[0]?.text).toMatch(/id: has an invalid format/)
    await call(2, 'echo', [1])
    await call(3, 'echo', { text: 5, n: 1.5, id: 'a' })
    await call(4, 'nope', {})
    await s.handleLine('{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{}}')
    await call(6, 'echo', { text: 'x', n: 0 })
    const rest = out().slice(2)
    expect(textOf(rest[0])).toMatch(/must be an object/)
    expect(textOf(rest[1])).toMatch(
      /text: must be a string.*n: must be an integer.*id: must be at least 2/,
    )
    expect(rest[2]).toMatchObject({ id: 4, error: { code: RPC_ERROR.INVALID_PARAMS } })
    expect(rest[3]).toMatchObject({ id: 5, error: { code: RPC_ERROR.INVALID_PARAMS } })
    expect(textOf(rest[4])).toMatch(/n: must be at least 1/)
  })

  it('turns failures into error results without leaking', async () => {
    const { init, call, out, logger } = server()
    await init()
    await call(1, 'fails', { how: 'tool' })
    await call(2, 'fails', { how: 'crash' })
    const [toolError, crash] = out()
      .slice(1)
      .map((m) => m['result'] as { isError: boolean; content: { text: string }[] })
    expect(toolError?.content[0]?.text).toBe('bad value [REDACTED]')
    expect(crash?.content[0]?.text).toMatch(/Internal error/)
    expect(JSON.stringify(out())).not.toContain(SECRET)
    expect(logger.entries).toContainEqual({
      level: 'warn',
      msg: 'agent-tools mcp: tool failed',
      fields: { tool: 'fails', error: 'TypeError' },
    })
    expect(JSON.stringify(logger.entries)).not.toContain(SECRET)
  })

  it('logs a thrown non-Error by its type only', async () => {
    const local = server({
      tools: [
        {
          name: 'odd',
          title: 'Odd',
          description: 'd',
          input: { properties: {} },
          run: () => Promise.reject('str'),
        },
      ],
    })
    await local.init()
    await local.call(1, 'odd')
    expect(local.logger.entries.at(-1)?.fields).toEqual({ tool: 'odd', error: 'string' })
  })

  it('times out a slow tool and stops one that ignores its signal', async () => {
    const { init, call, out } = server({ callTimeoutMs: 50 })
    await init()
    await call(1, 'slow')
    await call(2, 'stubborn')
    const results = out()
      .slice(1)
      .map((m) => m['result'] as { isError: boolean; content: { text: string }[] })
    expect(results.every((r) => r.isError && /longer than/.test(r.content[0]?.text ?? ''))).toBe(
      true,
    )
  })

  it('cancels a call without answering it, and bounds calls in flight', async () => {
    const { s, init, call, out } = server({ maxConcurrent: 2 })
    await init()
    const first = call('a', 'slow')
    const second = call('b', 'slow')
    expect(s.inFlight).toBe(2)
    await call('c', 'slow')
    await call('a', 'slow')
    expect(out().slice(1)).toEqual([
      { jsonrpc: '2.0', id: 'c', error: { code: RPC_ERROR.BUSY, message: expect.any(String) } },
      {
        jsonrpc: '2.0',
        id: 'a',
        error: { code: RPC_ERROR.INVALID_REQUEST, message: expect.any(String) },
      },
    ])
    await s.handleLine(
      '{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":"a"}}',
    )
    await first
    expect(out()).toHaveLength(3)
    await s.close()
    await second
    expect(out()[3]).toMatchObject({
      id: 'b',
      result: { isError: true, content: [{ text: expect.stringMatching(/shutting down/) }] },
    })
    await call('d', 'echo', { text: 'late' })
    expect(out()[4]).toMatchObject({ id: 'd', error: { code: RPC_ERROR.BUSY } })
  })

  it('swallows write failures (client gone)', async () => {
    const { s } = server({
      write: () => {
        throw new Error('EPIPE')
      },
    })
    await expect(s.handleLine('{"jsonrpc":"2.0","id":1,"method":"ping"}')).resolves.toBeUndefined()
  })
})

describe('serve', () => {
  it('reads a stream, answers in order of completion, finishes when input ends', async () => {
    const { s, written } = server()
    const input = pushable()
    const done = s.serve(input)
    input.push(
      '{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"2025-11-25"}}\n{"jsonrpc":"2.0","id":1,',
    )
    input.push('"method":"tools/call","params":{"name":"echo","arguments":{"text":"a"}}}\r\n')
    input.push(`${'x'.repeat(1024 * 1024 + 10)}\n`)
    input.push('{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"slow"}}\n')
    input.push('{"jsonrpc":"2.0","id":3,"method":"ping"}')
    input.end()
    await done
    const out = messages(written)
    const byId = (id: unknown) => out.find((m) => m['id'] === id)
    expect(out).toHaveLength(5)
    expect(out[0]?.['id']).toBe(0)
    expect(out.at(-1)?.['id']).toBe(2)
    expect(byId(null)).toMatchObject({ error: { code: RPC_ERROR.PARSE_ERROR } })
    expect(byId(1)).toMatchObject({ result: { isError: false } })
    expect(byId(3)).toMatchObject({ result: {} })
    expect(byId(2)).toMatchObject({ result: { isError: true } })
  })

  it('decodes bytes, including characters split across chunks', async () => {
    const { s, written } = server()
    const bytes = new TextEncoder().encode('{"jsonrpc":"2.0","id":"é","method":"ping"}\n')
    async function* chunks() {
      yield bytes.slice(0, 31)
      yield bytes.slice(31)
    }
    await s.serve(chunks())
    expect(messages(written)).toEqual([{ jsonrpc: '2.0', id: 'é', result: {} }])
  })

  it('writes only JSON-RPC lines whatever arrives (fuzz)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.oneof(
            fc.string({ maxLength: 200 }),
            fc.jsonValue().map((v) => JSON.stringify(v)),
            fc
              .record({
                jsonrpc: fc.constant('2.0'),
                id: fc.oneof(fc.integer(), fc.string({ maxLength: 5 })),
                method: fc.constantFrom('initialize', 'ping', 'tools/list', 'tools/call', 'x'),
                params: fc.oneof(
                  fc.record({
                    name: fc.constantFrom('echo', 'fails', 'nope'),
                    arguments: fc.jsonValue(),
                  }),
                  fc.jsonValue(),
                ),
              })
              .map((m) => JSON.stringify(m)),
          ),
          { maxLength: 15 },
        ),
        async (lines) => {
          const { s, written } = server()
          async function* input() {
            yield `${lines.join('\n')}\n`
          }
          await s.serve(input())
          const text = written.join('')
          for (const line of text.split('\n').filter((l) => l !== '')) {
            const parsed = JSON.parse(line) as Record<string, unknown>
            if (parsed['jsonrpc'] !== '2.0') return false
            if (!('result' in parsed) && !('error' in parsed)) return false
          }
          return !text.includes(SECRET)
        },
      ),
      { numRuns: 200 },
    )
  })
})
