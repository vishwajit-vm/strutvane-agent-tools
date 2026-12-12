/**
 * What every tool gets: the app root and the ways to ask the app things. Injected, so tests run
 * each tool against a fixture app with a fake `strut.js` and no real boot.
 *
 * @module
 */
import type { DocsIndex } from '../docs/index-docs.ts'
import { ToolError } from '../mcp/tool.ts'
import type { StrutResult } from '../project/strut.ts'
import type { Redactor } from '../redact.ts'

/**
 * The tools' context.
 *
 * @example
 * const context: ToolsContext = { root, appEnv: 'local', strut: (args, signal) => runStrut({ root, args, signal }), docs: () => buildDocsIndex(root), redactor }
 */
export interface ToolsContext {
  /** The app root, a real absolute path. */
  readonly root: string
  /** `APP_ENV` as the CLI resolved it (`undefined`: unset). */
  readonly appEnv: string | undefined
  /** Run `node strut <args> --json` in the app (see `src/project/strut.ts`). */
  readonly strut: (args: readonly string[], signal: AbortSignal) => Promise<StrutResult>
  /** The offline docs index (built on first use, then cached). */
  readonly docs: () => Promise<DocsIndex>
  /**
   * The server's redactor. Tools that filter (`contains`, `path`, `name`) or cut text apply it
   * **first**, so a filter can't be used to test guesses against hidden values, and a cut can't
   * split a secret before it is recognised.
   */
  readonly redactor: Redactor
}

/**
 * The data of a successful `node strut` run, or a {@link ToolError} that says what went wrong and
 * how to fix it.
 *
 * @example
 * const data = await strutData(context, ['route:list'], signal)
 */
export async function strutData(
  context: ToolsContext,
  args: readonly string[],
  signal: AbortSignal,
): Promise<{ readonly data: unknown; readonly exitCode: number }> {
  const result = await context.strut(args, signal)
  if (result.ok) return { data: result.data, exitCode: result.exitCode }
  const where = result.cliCode === undefined ? '' : ` (${result.cliCode})`
  const hint = result.hint === undefined ? '' : ` ${result.hint}`
  throw new ToolError(
    result.code,
    `node strut ${args.join(' ')} failed${where}: ${result.message}${hint}`,
  )
}
