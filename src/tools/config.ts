/**
 * `list_config`: the app's settings by **name**: the files in `config/` and the env keys from
 * `.env.example` and `.env`, with whether each is documented, set locally and treated as secret.
 * Never a value: an agent that needs one asks the developer.
 *
 * @module
 */
import { join } from 'node:path'
import type { ToolDefinition } from '../mcp/tool.ts'
import { envKeyInfo } from '../project/env.ts'
import { fileNames } from '../project/facts.ts'
import type { ToolsContext } from './context.ts'

/** Most env keys listed. */
export const MAX_KEYS = 500

/**
 * The `list_config` tool.
 *
 * @example
 * listConfigTool(context).run({}, { signal })
 */
export function listConfigTool(context: ToolsContext): ToolDefinition {
  return {
    name: 'list_config',
    title: 'Config and env key names',
    description:
      'The config files (config/*.ts, each a defineConfig((env) => …)) and every env key NAME from .env.example and .env, with: documented (in .env.example), hasLocalValue (non-empty in .env) and hidden (its value is a secret). Values are never returned. Optional prefix filter (for example DB_).',
    input: {
      properties: {
        prefix: {
          type: 'string',
          description: 'Only keys starting with this (case-insensitive)',
          maxLength: 64,
          pattern: '[A-Za-z0-9_]*',
        },
      },
    },
    async run(args) {
      const prefix = typeof args['prefix'] === 'string' ? args['prefix'].toUpperCase() : ''
      const keys = (await envKeyInfo(context.root)).filter((k) =>
        k.name.toUpperCase().startsWith(prefix),
      )
      return {
        configFiles: await fileNames(join(context.root, 'config'), (n) => n.endsWith('.ts')),
        envKeys: keys.slice(0, MAX_KEYS),
        ...(keys.length > MAX_KEYS ? { truncated: true } : {}),
        note: 'Values are never shown. Read settings in code through config() and the files in config/.',
      }
    },
  }
}
