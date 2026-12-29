/**
 * The strict JSON-RPC reader and the line splitter, with fuzzing: any input gives a known result
 * kind and never throws; splitting a stream at any points gives the same lines.
 */
import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  errorLine,
  LineSplitter,
  MAX_LINE_CHARS,
  parseMessage,
  RPC_ERROR,
  resultLine,
} from '../src/mcp/jsonrpc.ts'

describe('parseMessage', () => {
  it('reads requests and notifications', () => {
    expect(parseMessage('{"jsonrpc":"2.0","id":1,"method":"ping"}')).toEqual({
      kind: 'request',
      id: 1,
      method: 'ping',
      params: {},
    })
    expect(parseMessage('{"jsonrpc":"2.0","id":"a","method":"x","params":{"k":1}}')).toEqual({
      kind: 'request',
      id: 'a',
      method: 'x',
      params: { k: 1 },
    })
    expect(parseMessage('{"jsonrpc":"2.0","method":"notifications/initialized"}')).toMatchObject({
      kind: 'notification',
    })
    expect(parseMessage('{"jsonrpc":"2.0","id":3,"result":{}}')).toEqual({ kind: 'response' })
    expect(parseMessage('{"jsonrpc":"2.0","id":3,"error":{"code":1}}')).toEqual({
      kind: 'response',
    })
  })

  it.each([
    ['not json', null, RPC_ERROR.PARSE_ERROR],
    ['[{"jsonrpc":"2.0","id":1,"method":"ping"}]', null, RPC_ERROR.INVALID_REQUEST],
    ['42', null, RPC_ERROR.INVALID_REQUEST],
    ['null', null, RPC_ERROR.INVALID_REQUEST],
    ['{"id":1,"method":"ping"}', 1, RPC_ERROR.INVALID_REQUEST],
    ['{"jsonrpc":"1.0","id":1,"method":"ping"}', 1, RPC_ERROR.INVALID_REQUEST],
    ['{"jsonrpc":"2.0","id":1}', 1, RPC_ERROR.INVALID_REQUEST],
    ['{"jsonrpc":"2.0","id":1,"method":5}', 1, RPC_ERROR.INVALID_REQUEST],
    ['{"jsonrpc":"2.0","id":1,"method":""}', 1, RPC_ERROR.INVALID_REQUEST],
    [`{"jsonrpc":"2.0","id":1,"method":"${'m'.repeat(300)}"}`, 1, RPC_ERROR.INVALID_REQUEST],
    ['{"jsonrpc":"2.0","id":null,"method":"ping"}', null, RPC_ERROR.INVALID_REQUEST],
    ['{"jsonrpc":"2.0","id":1.5,"method":"ping"}', null, RPC_ERROR.INVALID_REQUEST],
    ['{"jsonrpc":"2.0","id":{},"method":"ping"}', null, RPC_ERROR.INVALID_REQUEST],
    [
      `{"jsonrpc":"2.0","id":"${'i'.repeat(300)}","method":"ping"}`,
      null,
      RPC_ERROR.INVALID_REQUEST,
    ],
    ['{"jsonrpc":"2.0","id":9007199254740993,"method":"ping"}', null, RPC_ERROR.INVALID_REQUEST],
    ['{"jsonrpc":"2.0","id":2,"method":"x","params":[1]}', 2, RPC_ERROR.INVALID_PARAMS],
    ['{"jsonrpc":"2.0","id":2,"method":"x","params":"s"}', 2, RPC_ERROR.INVALID_PARAMS],
    ['{"jsonrpc":"2.0","id":2,"method":"x","params":null}', 2, RPC_ERROR.INVALID_PARAMS],
  ])('refuses %s', (line, id, code) => {
    expect(parseMessage(line)).toMatchObject({ kind: 'invalid', id, code })
  })

  it('treats "__proto__" as plain data', () => {
    const parsed = parseMessage(
      '{"jsonrpc":"2.0","id":1,"method":"x","params":{"__proto__":{"polluted":true}}}',
    )
    expect(parsed.kind).toBe('request')
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined()
  })

  it('never throws, whatever the line (fuzz)', async () => {
    const kinds = new Set(['request', 'notification', 'response', 'invalid'])
    await fc.assert(
      fc.property(
        fc.oneof(
          fc.string(),
          fc.json(),
          fc.jsonValue().map((v) => JSON.stringify(v)),
        ),
        (line) => kinds.has(parseMessage(line).kind),
      ),
      { numRuns: 2_000 },
    )
    await fc.assert(
      fc.property(
        fc.record(
          {
            jsonrpc: fc.oneof(fc.constant('2.0'), fc.jsonValue()),
            id: fc.jsonValue(),
            method: fc.oneof(fc.string(), fc.jsonValue()),
            params: fc.jsonValue(),
          },
          { requiredKeys: [] },
        ),
        (message) => kinds.has(parseMessage(JSON.stringify(message)).kind),
      ),
      { numRuns: 2_000 },
    )
  })

  it('survives deep nesting', () => {
    const deep = `{"jsonrpc":"2.0","id":1,"method":"x","params":{"a":${'['.repeat(100_000)}${']'.repeat(100_000)}}}`
    expect(['request', 'invalid']).toContain(parseMessage(deep).kind)
  })
})

describe('serialisers', () => {
  it('write one line each', () => {
    expect(resultLine(1, { a: 'x\ny' })).toBe('{"jsonrpc":"2.0","id":1,"result":{"a":"x\\ny"}}')
    expect(errorLine(null, -1, 'm')).toBe(
      '{"jsonrpc":"2.0","id":null,"error":{"code":-1,"message":"m"}}',
    )
  })
})

describe('LineSplitter', () => {
  it('splits, skips blank lines and strips \\r', () => {
    const s = new LineSplitter()
    expect(s.push('a\r\n\n  \nb')).toEqual([{ kind: 'line', text: 'a' }])
    expect(s.push('c\nd')).toEqual([{ kind: 'line', text: 'bc' }])
    expect(s.end()).toEqual([{ kind: 'line', text: 'd' }])
    expect(s.end()).toEqual([])
  })

  it('drops an oversize line once and resynchronises at its newline', () => {
    const s = new LineSplitter(10)
    expect(s.push('x'.repeat(8))).toEqual([])
    expect(s.push('y'.repeat(8))).toEqual([{ kind: 'oversize' }])
    expect(s.push('z'.repeat(1000))).toEqual([])
    expect(s.push('zz\nok\n')).toEqual([{ kind: 'line', text: 'ok' }])
    expect(s.push(`${'w'.repeat(20)}\nfine\n`)).toEqual([
      { kind: 'oversize' },
      { kind: 'line', text: 'fine' },
    ])
    expect(s.push('q'.repeat(20))).toEqual([{ kind: 'oversize' }])
    expect(s.end()).toEqual([])
    expect(MAX_LINE_CHARS).toBe(1024 * 1024)
  })

  it('gives the same lines however the stream is chunked (fuzz)', async () => {
    await fc.assert(
      fc.property(
        fc.array(
          fc.string({ maxLength: 30 }).map((t) => t.replace(/[\r\n]/g, '')),
          { maxLength: 20 },
        ),
        fc.array(fc.nat(), { maxLength: 10 }),
        (lines, cuts) => {
          const text = lines.map((l) => `${l}\n`).join('')
          const points = [...new Set(cuts.map((c) => c % (text.length + 1)))].sort((a, b) => a - b)
          const splitter = new LineSplitter()
          const out: string[] = []
          let last = 0
          for (const point of [...points, text.length]) {
            for (const line of splitter.push(text.slice(last, point)))
              if (line.kind === 'line') out.push(line.text)
            last = point
          }
          for (const line of splitter.end()) if (line.kind === 'line') out.push(line.text)
          return JSON.stringify(out) === JSON.stringify(lines.filter((l) => l.trim() !== ''))
        },
      ),
      { numRuns: 500 },
    )
  })
})
