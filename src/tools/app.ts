/**
 * `app_info`: what the app is, from its files. No boot, no database.
 *
 * @module
 */
import type { ToolDefinition } from '../mcp/tool.ts'
import { KNOWN_FOLDERS, readFacts } from '../project/facts.ts'
import type { ToolsContext } from './context.ts'

/**
 * The `app_info` tool.
 *
 * @example
 * appInfoTool(context).run({}, { signal })
 */
export function appInfoTool(context: ToolsContext): ToolDefinition {
  return {
    name: 'app_info',
    title: 'App overview',
    description:
      'Overview of this Strutvane app: name, APP_ENV, Node version, installed @strutvane/* packages with versions, database driver, which conventional folders exist (models, policies, migrations, routes, config…), config and route files, and npm scripts. Call this first.',
    input: { properties: {} },
    async run() {
      const facts = await readFacts(context.root, { localEnv: true })
      const what = new Map(KNOWN_FOLDERS)
      return {
        name: facts.name,
        appEnv: context.appEnv ?? null,
        node: process.versions.node,
        application: facts.isApplication,
        database: facts.database,
        packages: facts.packages,
        folders: facts.folders.map((path) => ({ path, holds: what.get(path) ?? '' })),
        configFiles: facts.configFiles,
        routeFiles: facts.routeFiles,
        policyFiles: facts.policyFiles,
        migrationFiles: facts.migrationCount,
        scripts: facts.scripts,
        cli: facts.hasStrut
          ? 'node strut <command> (node strut list shows them all)'
          : 'strut.js is missing in the app root',
      }
    },
  }
}
