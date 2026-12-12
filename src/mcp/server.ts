/**
 * A small Model Context Protocol server: the stdio transport and the server side of the
 * initialize-based lifecycle (`initialize`, `notifications/initialized`, `ping`, `tools/list`,
 * `tools/call`, `notifications/cancelled`). Hand-rolled on purpose; RFC §4.1 says why.
 *
 * **Every tool result passes through the redactor here**, at the one place where data leaves the
 * process, whatever the tool did itself. Error results too. Nothing but single-line JSON-RPC
 * messages is ever written to the output; diagnostics go to the framework logger (stderr), with
 * names and codes only (never arguments, results or error messages, which can hold app data).
 *
 * **Bounds:** at most `maxConcurrent` calls run at once (more are refused with `-32000`, so a
 * flood can't spawn a hundred child processes), each with a timeout; a cancelled or timed-out
 * call's signal is aborted, so its child process is killed; when the input ends every call still
 * running is aborted and the server waits for them to settle.
 *
 * @module
 */
import type { Logger } from '@strutvane/framework/contracts'
import type { Redactor } from '../redact.ts'
import {
  errorLine,
  type Incoming,
  LineSplitter,
  parseMessage,
  type RequestId,
  RPC_ERROR,
  resultLine,
} from './jsonrpc.ts'
import { checkArgs, toJsonSchema } from './schema.ts'
import { type ToolDefinition, ToolError } from './tool.ts'

/** Protocol revisions this server speaks, newest first (RFC §4.1). */
export const SUPPORTED_PROTOCOL_VERSIONS = [
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
] as const

/** The revision offered when the client asks for one this server doesn't speak. */
export const LATEST_PROTOCOL_VERSION: string = SUPPORTED_PROTOCOL_VERSIONS[0]

/** Revisions that know `structuredContent` (added in 2025-06-18). */
const STRUCTURED = new Set<string>(['2025-11-25', '2025-06-18'])

/**
 * Options for {@link McpServer}.
 *
 * @example
 * new McpServer({ name: 'strutvane', version: '0.1.0', tools, redactor, write: (line) => process.stdout.write(line) })
 */
export interface McpServerOptions {
  readonly name: string
  readonly version: string
  readonly title?: string
  /** Told to the client at `initialize`: how to use the tools. */
  readonly instructions?: string
  readonly tools: readonly ToolDefinition[]
  /** Applied to every tool result and error message before it is written. */
  readonly redactor: Redactor
  /** Diagnostics (stderr). Names and codes only. */
  readonly logger?: Logger
  /** Calls running at once. Default 4. */
  readonly maxConcurrent?: number
  /** Time one call may take, in milliseconds. Default 60,000. */
  readonly callTimeoutMs?: number
  /** Writes one message; the server adds the newline. Must not throw (errors are swallowed). */
  readonly write: (text: string) => void
  /**
   * Runs before every tool call (for example to re-read which values to hide when the env files
   * changed). A failure fails that call, never the server.
   */
  readonly beforeCall?: () => Promise<void>
}

interface Running {
  readonly controller: AbortController
  cancelled: boolean
}

/**
 * The server (see the module docs).
 *
 * @example
 * const server = new McpServer({ name: 'strutvane', version, tools, redactor, write })
 * await server.serve(process.stdin)
 */
export class McpServer {
  readonly #options: McpServerOptions
  readonly #tools: ReadonlyMap<string, ToolDefinition>
  readonly #running = new Map<RequestId, Running>()
  readonly #settled = new Set<Promise<void>>()
  readonly #maxConcurrent: number
  /**
   * Calls whose work has not settled yet. A slot is freed when the tool's promise settles, not when
   * the call is answered: a timed-out or cancelled call keeps its slot until its child process has
   * really exited, so cancelling in a loop can't pile up work behind the bound.
   */
  #slots = 0
  readonly #timeoutMs: number
  #protocolVersion: string | undefined
  #closed = false

  constructor(options: McpServerOptions) {
    this.#options = options
    const tools = new Map<string, ToolDefinition>()
    for (const tool of options.tools) {
      if (tools.has(tool.name)) throw new Error(`Duplicate tool name: ${tool.name}`)
      tools.set(tool.name, tool)
    }
    this.#tools = tools
    this.#maxConcurrent = positive(options.maxConcurrent, 4)
    this.#timeoutMs = positive(options.callTimeoutMs, 60_000)
  }

  /** The negotiated protocol revision, once `initialize` was answered. */
  get protocolVersion(): string | undefined {
    return this.#protocolVersion
  }

  /** Calls running now. */
  get inFlight(): number {
    return this.#slots
  }

  /**
   * Read messages from `input` until it ends, answering each; then abort what is still running
   * and wait for it to settle.
   *
   * @example
   * await server.serve(process.stdin)
   */
  async serve(input: AsyncIterable<string | Uint8Array>): Promise<void> {
    const splitter = new LineSplitter()
    const decoder = new TextDecoder('utf-8')
    try {
      for await (const chunk of input) {
        if (this.#closed) break
        const text = typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true })
        for (const line of splitter.push(text)) this.#onLine(line)
      }
      for (const line of splitter.push(decoder.decode())) this.#onLine(line)
      for (const line of splitter.end()) this.#onLine(line)
    } finally {
      await this.close()
    }
  }

  /** Abort every running call and wait for them to settle. Idempotent. */
  async close(): Promise<void> {
    this.#closed = true
    for (const running of this.#running.values()) running.controller.abort()
    await Promise.allSettled([...this.#settled])
  }

  /**
   * Handle one line (exposed for tests and custom transports). Returns once the answer, if any,
   * is written (tool calls included).
   *
   * @example
   * await server.handleLine('{"jsonrpc":"2.0","id":1,"method":"ping"}')
   */
  async handleLine(text: string): Promise<void> {
    await this.#dispatch(parseMessage(text))
  }

  #onLine(line: { readonly kind: 'line'; readonly text: string } | { readonly kind: 'oversize' }) {
    if (line.kind === 'oversize') {
      this.#options.logger?.warn('agent-tools mcp: oversize message dropped')
      this.#send(errorLine(null, RPC_ERROR.PARSE_ERROR, 'Parse error: the message is too large.'))
      return
    }
    const pending = this.#dispatch(parseMessage(line.text))
    this.#settled.add(pending)
    void pending.finally(() => this.#settled.delete(pending))
  }

  async #dispatch(message: Incoming): Promise<void> {
    switch (message.kind) {
      case 'response':
        return
      case 'invalid':
        this.#send(errorLine(message.id, message.code, message.message))
        return
      case 'notification':
        this.#notification(message.method, message.params)
        return
      case 'request':
        await this.#request(message.id, message.method, message.params)
        return
    }
  }

  #notification(method: string, params: Readonly<Record<string, unknown>>): void {
    if (method === 'notifications/cancelled') {
      const id = params['requestId']
      if (typeof id !== 'string' && typeof id !== 'number') return
      const running = this.#running.get(id)
      if (running === undefined) return
      running.cancelled = true
      running.controller.abort()
    }
    // notifications/initialized and anything else: nothing to do.
  }

  async #request(
    id: RequestId,
    method: string,
    params: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    if (method === 'ping') {
      this.#send(resultLine(id, {}))
      return
    }
    if (method === 'initialize') {
      this.#send(resultLine(id, this.#initialize(params)))
      return
    }
    if (this.#protocolVersion === undefined) {
      this.#send(
        errorLine(id, RPC_ERROR.NOT_INITIALIZED, 'Server not initialized: send initialize first.'),
      )
      return
    }
    if (method === 'tools/list') {
      this.#send(resultLine(id, { tools: [...this.#tools.values()].map(describeTool) }))
      return
    }
    if (method === 'tools/call') {
      await this.#call(id, params)
      return
    }
    this.#send(errorLine(id, RPC_ERROR.METHOD_NOT_FOUND, 'Method not found.'))
  }

  #initialize(params: Readonly<Record<string, unknown>>): Record<string, unknown> {
    const asked = params['protocolVersion']
    const version =
      typeof asked === 'string' &&
      (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(asked)
        ? asked
        : LATEST_PROTOCOL_VERSION
    this.#protocolVersion = version
    return {
      protocolVersion: version,
      capabilities: { tools: { listChanged: false } },
      serverInfo: {
        name: this.#options.name,
        version: this.#options.version,
        ...(this.#options.title === undefined ? {} : { title: this.#options.title }),
      },
      ...(this.#options.instructions === undefined
        ? {}
        : { instructions: this.#options.instructions }),
    }
  }

  async #call(id: RequestId, params: Readonly<Record<string, unknown>>): Promise<void> {
    const name = params['name']
    if (typeof name !== 'string' || !Object.hasOwn(params, 'name')) {
      this.#send(errorLine(id, RPC_ERROR.INVALID_PARAMS, 'Invalid params: name is required.'))
      return
    }
    const tool = this.#tools.get(name)
    if (tool === undefined) {
      this.#send(
        errorLine(id, RPC_ERROR.INVALID_PARAMS, 'Unknown tool. Call tools/list for the names.'),
      )
      return
    }
    if (this.#running.has(id)) {
      this.#send(
        errorLine(id, RPC_ERROR.INVALID_REQUEST, 'Invalid request: this id is already in use.'),
      )
      return
    }
    if (this.#slots >= this.#maxConcurrent || this.#closed) {
      this.#send(errorLine(id, RPC_ERROR.BUSY, 'Too many calls in flight; retry shortly.'))
      return
    }
    const checked = checkArgs(tool.input, params['arguments'])
    if (!checked.ok) {
      this.#send(
        resultLine(id, this.#errorResult(`Invalid arguments: ${checked.issues.join('; ')}`)),
      )
      return
    }
    const controller = new AbortController()
    const running: Running = { controller, cancelled: false }
    this.#running.set(id, running)
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, this.#timeoutMs)
    timer.unref?.()
    const started = Date.now()
    this.#slots++
    let workStarted = false
    let release: (() => void) | undefined = () => {
      this.#slots--
      release = undefined
    }
    try {
      await this.#options.beforeCall?.()
      const work = tool.run(checked.args, { signal: controller.signal })
      workStarted = true
      const free = (): void => release?.()
      work.then(free, free)
      const output = await raceAbort(work, controller.signal)
      if (running.cancelled) return
      const safe = this.#options.redactor.value(output)
      this.#send(
        resultLine(id, {
          content: [{ type: 'text', text: JSON.stringify(safe, null, 2) }],
          ...(STRUCTURED.has(this.#protocolVersion ?? '') ? { structuredContent: safe } : {}),
          isError: false,
        }),
      )
      this.#options.logger?.debug('agent-tools mcp: tool call', {
        tool: name,
        ms: Date.now() - started,
      })
    } catch (error) {
      if (running.cancelled) return
      let message: string
      if (timedOut)
        message = `The call took longer than ${Math.round(this.#timeoutMs / 1000)} s and was stopped.`
      else if (this.#closed) message = 'The server is shutting down.'
      else if (error instanceof ToolError) message = error.message
      else {
        message = 'Internal error in the tool. The server log (stderr) names it.'
        this.#options.logger?.warn('agent-tools mcp: tool failed', {
          tool: name,
          error: error instanceof Error ? error.name : typeof error,
        })
      }
      this.#send(resultLine(id, this.#errorResult(message)))
    } finally {
      clearTimeout(timer)
      this.#running.delete(id)
      // beforeCall failed before the work started: nothing else will free the slot.
      if (!workStarted) release?.()
    }
  }

  #errorResult(message: string): Record<string, unknown> {
    return {
      content: [{ type: 'text', text: this.#options.redactor.text(message, 4_000) }],
      isError: true,
    }
  }

  #send(text: string): void {
    try {
      this.#options.write(`${text}\n`)
    } catch {
      // The client went away (EPIPE): nothing left to tell it.
    }
  }
}

/** The `tools/list` entry of one tool. */
function describeTool(tool: ToolDefinition): Record<string, unknown> {
  return {
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: toJsonSchema(tool.input),
    annotations: {
      title: tool.title,
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  }
}

/** Settle with `work`, or reject as soon as `signal` aborts (a tool that ignores its signal). */
function raceAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error('aborted'))
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new Error('aborted'))
    signal.addEventListener('abort', onAbort, { once: true })
    work.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

function positive(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isInteger(value) && value > 0 ? value : fallback
}
