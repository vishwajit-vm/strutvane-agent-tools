/**
 * JSON-RPC 2.0 over newline-delimited stdio, the way MCP's stdio transport uses it: one message
 * per line, UTF-8, no embedded newlines.
 *
 * Everything here is strict and bounded because its input comes from another program:
 *
 * - {@link LineSplitter} turns stdin chunks into lines and never holds more than
 *   {@link MAX_LINE_CHARS} of one line: a longer line is reported once as oversize and skipped
 *   up to the next newline, so a client that never sends a newline can't grow memory.
 * - {@link parseMessage} accepts exactly one JSON-RPC 2.0 object per line: `jsonrpc: "2.0"`, a
 *   string `method`, an `id` that is a string or a safe integer (MCP forbids `null`), `params`
 *   an object when present. Batches (arrays) were removed from MCP in revision 2025-06-18 and are
 *   refused. Responses from the client are recognised and ignored (this server sends no
 *   requests). Only own properties are read; nothing parsed is ever merged into another object.
 *
 * @module
 */

/** Longest line accepted, in characters (1 MiB of ASCII). */
export const MAX_LINE_CHARS: number = 1024 * 1024

/** JSON-RPC and MCP error codes this server uses. */
export const RPC_ERROR: Readonly<{
  PARSE_ERROR: -32700
  INVALID_REQUEST: -32600
  METHOD_NOT_FOUND: -32601
  INVALID_PARAMS: -32602
  INTERNAL_ERROR: -32603
  BUSY: -32000
  NOT_INITIALIZED: -32002
}> = Object.freeze({
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  /** Too many calls in flight. */
  BUSY: -32000,
  /** A request other than `initialize` or `ping` before `initialize`. */
  NOT_INITIALIZED: -32002,
})

/** A request id: a string or a safe integer. */
export type RequestId = string | number

/** One parsed line. */
export type Incoming =
  | {
      readonly kind: 'request'
      readonly id: RequestId
      readonly method: string
      readonly params: Readonly<Record<string, unknown>>
    }
  | {
      readonly kind: 'notification'
      readonly method: string
      readonly params: Readonly<Record<string, unknown>>
    }
  | { readonly kind: 'response' }
  | {
      readonly kind: 'invalid'
      /** The request's id when it could be read, else `null`. */
      readonly id: RequestId | null
      readonly code: number
      readonly message: string
    }

/**
 * Parse one line (see the module docs).
 *
 * @example
 * parseMessage('{"jsonrpc":"2.0","id":1,"method":"ping"}') // { kind: 'request', id: 1, method: 'ping', params: {} }
 */
export function parseMessage(line: string): Incoming {
  let data: unknown
  try {
    data = JSON.parse(line)
  } catch {
    return invalid(null, RPC_ERROR.PARSE_ERROR, 'Parse error: the line is not valid JSON.')
  }
  if (Array.isArray(data))
    return invalid(null, RPC_ERROR.INVALID_REQUEST, 'Invalid request: batches are not supported.')
  if (typeof data !== 'object' || data === null)
    return invalid(null, RPC_ERROR.INVALID_REQUEST, 'Invalid request: expected a JSON object.')
  const message = data as Record<string, unknown>
  const hasId = Object.hasOwn(message, 'id')
  const rawId = hasId ? message['id'] : undefined
  const id = validId(rawId) ? rawId : null
  if (message['jsonrpc'] !== '2.0')
    return invalid(id, RPC_ERROR.INVALID_REQUEST, 'Invalid request: jsonrpc must be "2.0".')
  if (!Object.hasOwn(message, 'method')) {
    // A response to a request we never sent: nothing to do (and nothing to answer).
    if (hasId && (Object.hasOwn(message, 'result') || Object.hasOwn(message, 'error')))
      return { kind: 'response' }
    return invalid(id, RPC_ERROR.INVALID_REQUEST, 'Invalid request: method is missing.')
  }
  const method = message['method']
  if (typeof method !== 'string' || method === '' || method.length > 256)
    return invalid(id, RPC_ERROR.INVALID_REQUEST, 'Invalid request: method must be a string.')
  if (hasId && !validId(rawId))
    return invalid(
      null,
      RPC_ERROR.INVALID_REQUEST,
      'Invalid request: id must be a string or an integer.',
    )
  let params: Readonly<Record<string, unknown>> = {}
  if (Object.hasOwn(message, 'params')) {
    const raw = message['params']
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
      return invalid(id, RPC_ERROR.INVALID_PARAMS, 'Invalid params: params must be an object.')
    params = raw as Record<string, unknown>
  }
  return hasId && id !== null
    ? { kind: 'request', id, method, params }
    : { kind: 'notification', method, params }
}

function validId(id: unknown): id is RequestId {
  return (
    (typeof id === 'string' && id.length <= 256) ||
    (typeof id === 'number' && Number.isSafeInteger(id))
  )
}

function invalid(id: RequestId | null, code: number, message: string): Incoming {
  return { kind: 'invalid', id, code, message }
}

/**
 * Serialise a success response as one line (no trailing newline).
 *
 * @example
 * resultLine(1, {}) // '{"jsonrpc":"2.0","id":1,"result":{}}'
 */
export function resultLine(id: RequestId, result: unknown): string {
  return oneLine(JSON.stringify({ jsonrpc: '2.0', id, result }))
}

/**
 * Serialise an error response as one line (no trailing newline).
 *
 * @example
 * errorLine(null, -32700, 'Parse error') // '{"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}}'
 */
export function errorLine(id: RequestId | null, code: number, message: string): string {
  return oneLine(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }))
}

/**
 * JSON with the characters some line splitters treat as line breaks (U+0085, U+2028, U+2029)
 * escaped, so a client that splits lines that way still sees one message per line. JSON.stringify
 * already escapes CR and LF.
 */
function oneLine(json: string): string {
  return json.replace(
    /[\u0085\u2028\u2029]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )
}

/** What the splitter found in a chunk. */
export type Line = { readonly kind: 'line'; readonly text: string } | { readonly kind: 'oversize' }

/**
 * Turns a stream of text chunks into lines, bounded (see the module docs). `\r\n` and `\n` both
 * end a line; blank lines are skipped.
 *
 * @example
 * const splitter = new LineSplitter()
 * splitter.push('{"a":1}\n{"b"') // [{ kind: 'line', text: '{"a":1}' }]
 * splitter.push(':2}\n')         // [{ kind: 'line', text: '{"b":2}' }]
 */
export class LineSplitter {
  readonly #max: number
  #buffer = ''
  /** Skipping the rest of an oversize line, up to its newline. */
  #skipping = false

  constructor(maxChars: number = MAX_LINE_CHARS) {
    this.#max = maxChars
  }

  /** Feed one chunk; returns the complete lines (and oversize reports) it finished. */
  push(chunk: string): Line[] {
    const out: Line[] = []
    let start = 0
    for (let nl = chunk.indexOf('\n', start); nl !== -1; nl = chunk.indexOf('\n', start)) {
      const piece = chunk.slice(start, nl)
      start = nl + 1
      if (this.#skipping) {
        this.#skipping = false
        this.#buffer = ''
        continue
      }
      if (this.#buffer.length + piece.length > this.#max) {
        this.#buffer = ''
        out.push({ kind: 'oversize' })
        continue
      }
      const text = (this.#buffer + piece).replace(/\r$/, '')
      this.#buffer = ''
      if (text.trim() !== '') out.push({ kind: 'line', text })
    }
    const rest = chunk.slice(start)
    if (this.#skipping) return out
    if (this.#buffer.length + rest.length > this.#max) {
      this.#buffer = ''
      this.#skipping = true
      out.push({ kind: 'oversize' })
      return out
    }
    this.#buffer += rest
    return out
  }

  /** The unfinished last line when the input ends (a client may omit the final newline). */
  end(): Line[] {
    const text = this.#buffer.replace(/\r$/, '')
    this.#buffer = ''
    if (this.#skipping) {
      this.#skipping = false
      return []
    }
    return text.trim() === '' ? [] : [{ kind: 'line', text }]
  }
}
