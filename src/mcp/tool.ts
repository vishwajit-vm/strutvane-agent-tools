/**
 * The shape of one MCP tool, as the server runs it.
 *
 * Tools are read-only by contract: the server announces each with `readOnlyHint: true`,
 * `destructiveHint: false`, `idempotentHint: true` and `openWorldHint: false`, and there is no
 * way to declare anything else in 0.1 (RFC §4.2).
 *
 * @module
 */
import type { InputSpec, ToolArgs } from './schema.ts'

/**
 * What a tool's `run` receives besides its checked arguments.
 *
 * @example
 * async run(args, { signal }) { return { routes: await listRoutes(signal) } }
 */
export interface ToolCallContext {
  /** Aborted when the client cancels the call, it times out, or the server stops. */
  readonly signal: AbortSignal
}

/**
 * A tool failure meant for the agent: its message is shown as the tool result (`isError: true`)
 * and must say how to fix the problem. Any other thrown value becomes a generic "internal error"
 * result, and only its class name is logged.
 *
 * @example
 * throw new ToolError('model_not_found', 'No model named "Invoce". Call list_models to see the names.')
 */
export class ToolError extends Error {
  /** A stable, lowercase `snake_case` code. */
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'ToolError'
    this.code = code
  }
}

/**
 * One tool.
 *
 * @example
 * const ping: ToolDefinition = { name: 'ping_app', title: 'Ping', description: 'Says pong', input: { properties: {} }, run: async () => ({ pong: true }) }
 */
export interface ToolDefinition {
  /** `snake_case`, unique in the server. */
  readonly name: string
  readonly title: string
  /** What the tool answers and when to use it (shown to the model). */
  readonly description: string
  readonly input: InputSpec
  /** The tool's answer: always a plain JSON object (it becomes `structuredContent`). */
  run(args: ToolArgs, context: ToolCallContext): Promise<Record<string, unknown>>
}
