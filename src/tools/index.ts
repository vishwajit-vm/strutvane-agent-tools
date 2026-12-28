/**
 * The server's tools, all read-only (RFC §4.2).
 *
 * @module
 */
import type { ToolDefinition } from '../mcp/tool.ts'
import { appInfoTool } from './app.ts'
import { listConfigTool } from './config.ts'
import type { ToolsContext } from './context.ts'
import { readDocTool, searchDocsTool } from './docs.ts'
import { readLogsTool } from './logs.ts'
import { migrationStatusTool } from './migrations.ts'
import { describeModelTool, listModelsTool } from './models.ts'
import { listRoutesTool } from './routes.ts'

/**
 * Every tool, in the order `tools/list` shows them.
 *
 * @example
 * createTools(context).map((t) => t.name) // ['app_info', 'list_routes', …]
 */
export function createTools(context: ToolsContext): ToolDefinition[] {
  return [
    appInfoTool(context),
    listRoutesTool(context),
    listModelsTool(context),
    describeModelTool(context),
    migrationStatusTool(context),
    listConfigTool(context),
    readLogsTool(context),
    searchDocsTool(context),
    readDocTool(context),
  ]
}
