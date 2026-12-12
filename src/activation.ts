/**
 * Where the MCP server may run (RFC §4.3): only in development environments, unless the developer
 * passes `--allow-non-local` on purpose.
 *
 * The set is the one the CLI's production guard uses for destructive commands. An unset `APP_ENV`
 * is refused: the runtime treats it as production, and a server that reads logs and config names
 * should never start on a production box by accident.
 *
 * @module
 */

/** `APP_ENV` values the server runs in without `--allow-non-local`. */
export const LOCAL_ENVIRONMENTS: readonly string[] = ['local', 'development', 'testing', 'test']

/** The decision. */
export type ServerActivation =
  | { readonly run: true; readonly warn: boolean }
  | { readonly run: false; readonly reason: string }

/**
 * Decide whether the server may start.
 *
 * @example
 * decideServerActivation('local', false)      // { run: true, warn: false }
 * decideServerActivation('production', false) // { run: false, reason: '…' }
 * decideServerActivation('staging', true)     // { run: true, warn: true }
 */
export function decideServerActivation(
  appEnv: string | undefined,
  allowNonLocal: boolean,
): ServerActivation {
  const env = appEnv?.trim().toLowerCase()
  if (env !== undefined && env !== '' && LOCAL_ENVIRONMENTS.includes(env))
    return { run: true, warn: false }
  if (allowNonLocal) return { run: true, warn: true }
  return {
    run: false,
    reason: `The agent MCP server runs only with APP_ENV=${LOCAL_ENVIRONMENTS.join(', ')}; APP_ENV is ${env === undefined || env === '' ? 'not set (counts as production)' : `"${env.slice(0, 32)}"`}. Set APP_ENV=local in .env on your computer, or pass --allow-non-local if you really mean to run it here.`,
  }
}
